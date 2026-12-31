/** In-memory store for tests and explicitly disposable development mode.
 *
 * SQLitePlatformStore wraps these domain rules with durable persistence.
 */

import { randomUUID } from "node:crypto";
import {
  AccessDeniedError,
  AgentMessage,
  AgentSession,
  ConflictError,
  InvalidTransitionError,
  NotFoundError,
  PlatformError,
  Room,
  RoomRole,
  SessionStatus,
  ValidationError,
  Workspace,
  WorkspaceRole,
} from "./models.js";

import { LOCAL_MEMBER_ID, MAX_MEMBER_PAGE, type LocalMembershipPage,
  type LocalMembershipQuery, type LocalMembershipScope, type LocalMembershipRole } from "./membership-contract.js";
import { GLOBAL_REPOSITORY_LIMIT, ROOM_REPOSITORY_LIMIT, parseRoomRepositoryInput, roomRepositoryLinkId,
  validateRoomRepositoryRecords, type RoomRepositoryLink, type RoomRepositoryAddResult, type RoomRepositoryRemoveResult } from "./room-repository-contract.js";

import { ROOM_REFERENCE_LIMIT, GLOBAL_REFERENCE_LIMIT } from "./room-reference-shape.js";
import { parseRoomReferenceInput, roomReferenceId, validateRoomReferenceRecords, type RoomReferenceLink,
  type RoomReferenceAddResult, type RoomReferenceRemoveResult } from "./room-reference-contract.js";

import { GLOBAL_ROOM_TASK_LIMIT, ROOM_TASK_LIMIT, parseRoomTaskCreate, parseRoomTaskUpdate, roomTaskId,
  roomTaskRoomId, validateRoomTaskRecords, type RoomTask, type RoomTaskList } from "./room-task-contract.js";

import { parseSessionLabelUpdate, projectSessionLabel, sessionLabelScope, nextSessionLabelTime, type SessionLabel } from "./session-label-contract.js";

interface SessionLabelEdit { readonly previous: AgentSession; readonly session: AgentSession; readonly changed: boolean }

import { GLOBAL_ROOM_NOTE_LIMIT, ROOM_NOTE_PER_ACTOR_LIMIT, ROOM_NOTE_PER_ROOM_LIMIT,
  parseRoomNoteUpdate, roomNoteRoomId, roomNoteActorId, roomNoteKey, projectRoomNote, validateRoomNoteRecords,
  type RoomNote, type RoomNoteRecord } from "./room-note-contract.js";

interface RoomNoteEdit { readonly roomId: string; readonly actorId: string; readonly previous?: RoomNoteRecord;
  readonly record?: RoomNoteRecord; readonly changed: boolean }

interface RoomTaskEdit { readonly previous: RoomTask; readonly task: RoomTask; readonly changed: boolean }

export interface RoomCreationInput {
  workspaceId: string;
  actorUserId: string;
  name: string;
  options?: { templateId?: string | null; roomId?: string };
}

export interface CreatedAgentSessionMove {
  sourceSession: AgentSession;
  session: AgentSession;
}

export interface RoomOverviewPageRead {
  readonly rooms: ReadonlyArray<{
    readonly room: Room;
    readonly selfRole: RoomRole;
    readonly sessions: ReadonlyArray<AgentSession>;
    readonly taskCount: number;
    readonly completedTaskCount: number;
  }>;
  readonly nextOffset: number | null;
}

/** Internal removal receipt; session IDs are used for scoped runtime cleanup. */
export interface RoomMemberRemoval {
  roomId: string;
  memberUserId: string;
  removed: boolean;
  affectedSessionIds: string[];
  revokedAt: string;
  /** Actual membership deletion only, not a runtime cleanup claim. */
  auditEvent: {
    eventId: string;
    roomId: string;
    actorUserId: string;
    eventType: "room.member_removed";
    details: { member_user_id: string };
    createdAt: string;
  } | null;
}

export interface TemplateInstantiationRetry {
  workspaceId: string;
  actorUserId: string;
  idempotencyKey: string;
  selectionFingerprint: string;
  roomIds: string[];
  workspaceRole: WorkspaceRole;
  invalidated: boolean;
  expiresAt: number;
}

export interface TemplateInstantiationInput {
  workspaceId: string;
  actorUserId: string;
  templateVersionId: string;
  selectedRooms: readonly { key: string; name: string }[];
  idempotencyKey?: string;
}

export const TEMPLATE_RETRY_TTL_MS = 30 * 60_000;
export const TEMPLATE_RETRY_CAPACITY = 1024;
const TEMPLATE_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function templateRetryScope(workspaceId: string, actorUserId: string, idempotencyKey: string): string {
  return JSON.stringify([actorUserId, workspaceId, idempotencyKey]);
}

export interface RoomProfile {
  readonly roomId: string;
  readonly description: string;
  readonly revision: number;
}

export interface PlatformStoreSnapshot {
  roomProfiles?: RoomProfile[];
  roomRepositories?: RoomRepositoryLink[];
  roomReferences?: RoomReferenceLink[];
  roomTasks?: RoomTask[];
  /** Private local persistence/rollback only; never project across actors. */
  roomNotes?: RoomNoteRecord[];
  workspaces: Workspace[];
  workspaceMembers: Array<{ workspaceId: string; userId: string; role: WorkspaceRole }>;
  rooms: Room[];
  roomMembers: Array<{ roomId: string; userId: string; role: RoomRole }>;
  sessions: AgentSession[];
  messages: AgentMessage[];
  templateInstantiationRetries: TemplateInstantiationRetry[];
}

const PROVIDER_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const ROOM_OPERATORS = new Set([RoomRole.OWNER, RoomRole.EDITOR]);
const ACTIVE_SESSION_STATES = new Set<SessionStatus>([
  SessionStatus.READY,
  SessionStatus.BUSY,
]);

const ALLOWED_TRANSITIONS: Record<SessionStatus, ReadonlySet<SessionStatus>> = {
  [SessionStatus.CREATED]: new Set([SessionStatus.CONNECTING, SessionStatus.STOPPED]),
  [SessionStatus.CONNECTING]: new Set([
    SessionStatus.READY,
    SessionStatus.FAILED,
    SessionStatus.STOPPED,
  ]),
  [SessionStatus.READY]: new Set([
    SessionStatus.BUSY,
    SessionStatus.FAILED,
    SessionStatus.STOPPED,
  ]),
  [SessionStatus.BUSY]: new Set([
    SessionStatus.READY,
    SessionStatus.FAILED,
    SessionStatus.STOPPED,
  ]),
  [SessionStatus.FAILED]: new Set([SessionStatus.CONNECTING, SessionStatus.STOPPED]),
  [SessionStatus.STOPPED]: new Set(),
};

export function requiredText(name: string, value: unknown, maxLength: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError(`${name} must not be empty`);
  }
  const result = value.trim();
  if (result.length > maxLength) {
    throw new ValidationError(`${name} must be at most ${maxLength} characters`);
  }
  return result;
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Preserve the public history's locale-sensitive ordering. */
function compareMessageOrder(a: AgentMessage, b: AgentMessage): number {
  return a.createdAt.localeCompare(b.createdAt) || a.messageId.localeCompare(b.messageId);
}

export class InMemoryPlatformStore {
  private readonly workspaces = new Map<string, Workspace>();
  private readonly workspaceMembers = new Map<string, Map<string, WorkspaceRole>>();
  private readonly rooms = new Map<string, Room>();
  private readonly roomProfiles = new Map<string, RoomProfile>();
  private readonly roomRepositories = new Map<string, RoomRepositoryLink>();
  private readonly roomReferences = new Map<string, RoomReferenceLink>();
  private readonly roomTasks = new Map<string, RoomTask>();
  private readonly roomNotes = new Map<string, RoomNoteRecord>();
  private readonly roomMembers = new Map<string, Map<string, RoomRole>>();
  private readonly sessions = new Map<string, AgentSession>();
  private readonly messages: AgentMessage[] = [];
  private readonly templateInstantiationRetries = new Map<string, TemplateInstantiationRetry>();
  // Internal process-local authority epochs; no private grant/session metadata
  // exported. Snapshot restore (including failed persistence rollback) must
  // invalidate in-flight fences rather than resurrect an old authorization.
  private authorityGeneration = randomUUID();
  private readonly roomRoleEpochs = new Map<string, string>();
  private readonly sessionActivityEpochs = new Map<string, string>();
  private readonly messagingConsentEpochs = new Map<string, string>();
  // Failed explicit withdrawals are process-local fail-closed until the owner
  // successfully retries the transaction. Keys are existing session IDs only.
  private readonly pendingMessagingWithdrawals = new Set<string>();
  private readonly removalObservers = new Set<(removal: RoomMemberRemoval) => void>();

  /** Trusted local subsystems synchronize revocation only after removal commits. */
  observeRoomMemberRemoval(observer: (removal: RoomMemberRemoval) => void): void {
    this.removalObservers.add(observer);
  }

  captureActionAuthorityRevision(roomId: string, userId: string, sessionId?: string): string {
    return JSON.stringify([this.authorityGeneration,
      this.roomRoleEpochs.get(JSON.stringify([roomId,userId])) ?? null,
      sessionId === undefined ? null : this.sessionActivityEpochs.get(sessionId) ?? null]);
  }


  /** Internal continuity token. Never include it in a handoff or public API. */
  captureHandoffAuthorityRevision(senderSessionId: string, recipientSessionId: string): string | null {
    const sender = this.sessions.get(senderSessionId);
    const recipient = this.sessions.get(recipientSessionId);
    if (!sender || !recipient || sender.roomId !== recipient.roomId) return null;
    return JSON.stringify([sender, recipient].map(session => [
      this.captureActionAuthorityRevision(session.roomId, session.ownerUserId, session.sessionId),
      this.messagingConsentEpochs.get(session.sessionId) ?? null,
    ]));
  }

  exportSnapshot(): PlatformStoreSnapshot {
    return {
      workspaces: Array.from(this.workspaces.values()).map((item) => ({ ...item })),
      workspaceMembers: Array.from(this.workspaceMembers.entries()).flatMap(
        ([workspaceId, members]) =>
          Array.from(members.entries()).map(([userId, role]) => ({
            workspaceId,
            userId,
            role,
          }))
      ),
      roomProfiles: Array.from(this.roomProfiles.values(), item => ({ ...item })),
      roomRepositories: Array.from(this.roomRepositories.values(), item => ({ ...item })),
      roomReferences: Array.from(this.roomReferences.values(), item => ({ ...item })),
      roomTasks: Array.from(this.roomTasks.values(), item => ({ ...item })),
      roomNotes: Array.from(this.roomNotes.values(), item => ({ ...item })),
      rooms: Array.from(this.rooms.values()).map((item) => ({ ...item })),
      roomMembers: Array.from(this.roomMembers.entries()).flatMap(
        ([roomId, members]) =>
          Array.from(members.entries()).map(([userId, role]) => ({
            roomId,
            userId,
            role,
          }))
      ),
      sessions: Array.from(this.sessions.values()).map((item) => ({ ...item })),
      messages: this.messages.map((item) => ({ ...item })),
      templateInstantiationRetries: Array.from(this.templateInstantiationRetries.values(), (entry) => ({ ...entry, roomIds: [...entry.roomIds] })),
    };
  }

  restoreSnapshot(snapshot: PlatformStoreSnapshot): void {
    const roomIds=new Set(snapshot.rooms.map(room=>room.roomId));
    const repositories = validateRoomRepositoryRecords(snapshot.roomRepositories === undefined ? [] : snapshot.roomRepositories, roomIds);
    const references = validateRoomReferenceRecords(snapshot.roomReferences === undefined ? [] : snapshot.roomReferences, roomIds);
    const tasks = validateRoomTaskRecords(snapshot.roomTasks === undefined ? [] : snapshot.roomTasks, roomIds);
    const notes = validateRoomNoteRecords(snapshot.roomNotes === undefined ? [] : snapshot.roomNotes, roomIds);
    this.authorityGeneration = randomUUID();
    this.roomRoleEpochs.clear();
    this.sessionActivityEpochs.clear();
    this.messagingConsentEpochs.clear();
    this.workspaces.clear();
    this.workspaceMembers.clear();
    this.rooms.clear();
    this.roomProfiles.clear();
    this.roomRepositories.clear();
    this.roomReferences.clear();
    this.roomTasks.clear();
    this.roomNotes.clear();
    this.roomMembers.clear();
    this.sessions.clear();
    this.messages.splice(0, this.messages.length);
    this.templateInstantiationRetries.clear();

    for (const item of snapshot.workspaces) {
      this.workspaces.set(item.workspaceId, { ...item });
    }
    for (const item of snapshot.workspaceMembers) {
      const members = this.workspaceMembers.get(item.workspaceId) ?? new Map();
      members.set(item.userId, item.role);
      this.workspaceMembers.set(item.workspaceId, members);
    }
    for (const item of snapshot.rooms) {
      this.rooms.set(item.roomId, { ...item });
    }
    for (const profile of snapshot.roomProfiles ?? []) {
      this.roomProfiles.set(profile.roomId, { ...profile });
    }
    for (const link of repositories) this.roomRepositories.set(link.linkId, link);
    for (const link of references) this.roomReferences.set(link.linkId, link);
    for (const task of tasks) this.roomTasks.set(task.taskId, task);
    for (const note of notes) this.roomNotes.set(roomNoteKey(note.roomId,note.actorId),note);
    for (const item of snapshot.roomMembers) {
      const members = this.roomMembers.get(item.roomId) ?? new Map();
      members.set(item.userId, item.role);
      this.roomMembers.set(item.roomId, members);
    }
    for (const item of snapshot.sessions) {
      this.sessions.set(item.sessionId, { ...item });
    }
    this.messages.push(...snapshot.messages.map((item) => ({ ...item })));
    for (const entry of snapshot.templateInstantiationRetries) {
      this.templateInstantiationRetries.set(templateRetryScope(entry.workspaceId, entry.actorUserId, entry.idempotencyKey),
        { ...entry, roomIds: [...entry.roomIds] });
    }
  }

  createWorkspace(
    name: string,
    ownerUserId: string,
    options?: { workspaceId?: string }
  ): Workspace {
    const cleanName = requiredText("name", name, 120);
    const cleanOwner = requiredText("owner_user_id", ownerUserId, 128);
    const workspaceId = requiredText(
      "workspace_id",
      options?.workspaceId ?? newId("ws"),
      128
    );
    if (this.workspaces.has(workspaceId)) {
      throw new ConflictError(`workspace '${workspaceId}' already exists`);
    }
    const workspace: Workspace = {
      workspaceId,
      name: cleanName,
      ownerUserId: cleanOwner,
      createdAt: nowIso(),
    };
    this.workspaces.set(workspaceId, workspace);
    this.workspaceMembers.set(
      workspaceId,
      new Map([[cleanOwner, WorkspaceRole.OWNER]])
    );
    return workspace;
  }

  listWorkspacesForUser(requestedBy: string): Workspace[] {
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    const result: Workspace[] = [];
    for (const ws of this.workspaces.values()) {
      const members = this.workspaceMembers.get(ws.workspaceId);
      if (members?.has(cleanUser)) {
        result.push(ws);
      }
    }
    return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  listLocalMemberships(scope: LocalMembershipScope, requestedBy: string, query: LocalMembershipQuery = {}): LocalMembershipPage {
    const id = requiredText("membership scope", scope.id, 128);
    const actor = requiredText("requested_by", requestedBy, 128);
    let members: ReadonlyMap<string, LocalMembershipRole>;
    if (scope.kind === "workspace") {
      this.requireWorkspaceRole(id, actor, new Set([WorkspaceRole.OWNER]));
      members = this.workspaceMembers.get(id)!;
    } else if (scope.kind === "room") {
      this.requireRoomRole(id, actor, new Set([RoomRole.OWNER]));
      members = this.roomMembers.get(id)!;
    } else {
      throw new ValidationError("Unsupported membership scope");
    }
    const { limit = MAX_MEMBER_PAGE, offset = 0, actorId } = query;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_MEMBER_PAGE ||
        !Number.isSafeInteger(offset) || offset < 0 ||
        (actorId !== undefined && (typeof actorId !== "string" || !LOCAL_MEMBER_ID.test(actorId) || offset !== 0))) {
      throw new ValidationError("Invalid local membership query");
    }
    const page: LocalMembershipPage = { scope: { kind: scope.kind, id }, members: [], nextOffset: null };
    if (actorId !== undefined) {
      const role = members.get(actorId);
      if (role) page.members.push({ actorId, role });
      return page;
    }
    let visited = 0;
    for (const [memberId, role] of members) {
      if (!LOCAL_MEMBER_ID.test(memberId) || visited++ < offset) continue;
      if (page.members.length === limit) {
        page.nextOffset = offset + limit;
        break;
      }
      page.members.push({ actorId: memberId, role });
    }
    return page;
  }

  addWorkspaceMember(
    workspaceId: string,
    actorUserId: string,
    memberUserId: string,
    role: WorkspaceRole
  ): void {
    const cleanWs = requiredText("workspace_id", workspaceId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const cleanMember = requiredText("member_user_id", memberUserId, 128);
    if (
      role !== WorkspaceRole.EDITOR &&
      role !== WorkspaceRole.VIEWER
    ) {
      throw new ValidationError("new workspace members must have editor or viewer role");
    }
    this.requireWorkspaceRole(cleanWs, cleanActor, new Set([WorkspaceRole.OWNER]));
    const ws = this.workspaces.get(cleanWs)!;
    if (cleanMember === ws.ownerUserId) {
      throw new ValidationError("workspace owner role cannot be changed");
    }
    const members = this.workspaceMembers.get(cleanWs)!;
    if (members.get(cleanMember) !== role) {
      // A revoked/regranted workspace role must not revive an earlier receipt.
      for (const retry of this.templateInstantiationRetries.values()) {
        if (retry.workspaceId === cleanWs && retry.actorUserId === cleanMember) retry.invalidated = true;
      }
    }
    members.set(cleanMember, role);
  }

  createRoom(
    workspaceId: string,
    actorUserId: string,
    name: string,
    options?: { templateId?: string | null; roomId?: string }
  ): Room {
    return this.createRoomRecord(workspaceId, actorUserId, name, options);
  }

  private createRoomRecord(
    workspaceId: string, actorUserId: string, name: string,
    options?: { templateId?: string | null; roomId?: string }
  ): Room {
    const cleanWs = requiredText("workspace_id", workspaceId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const cleanName = requiredText("name", name, 120);
    const templateId =
      options?.templateId !== undefined && options?.templateId !== null
        ? requiredText("template_id", options.templateId, 128)
        : null;
    const roomId = requiredText("room_id", options?.roomId ?? newId("room"), 128);

    this.requireWorkspaceRole(
      cleanWs,
      cleanActor,
      new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR])
    );
    if (this.rooms.has(roomId)) {
      throw new ConflictError(`room '${roomId}' already exists`);
    }
    const room: Room = {
      roomId,
      workspaceId: cleanWs,
      name: cleanName,
      ownerUserId: cleanActor,
      templateId,
      createdAt: nowIso(),
    };
    this.rooms.set(roomId, room);
    this.roomMembers.set(roomId, new Map([[cleanActor, RoomRole.OWNER]]));
    return room;
  }

  createRooms(inputs: RoomCreationInput[]): Room[] {
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 20) {
      throw new ValidationError("room batch must contain between 1 and 20 rooms");
    }
    const before = this.exportSnapshot();
    try {
      return inputs.map((input) =>
        this.createRoom(input.workspaceId, input.actorUserId, input.name, input.options)
      );
    } catch (error) {
      this.restoreSnapshot(before);
      throw error;
    }
  }

  /**
   * One synchronous domain operation. Durable stores must commit the returned
   * rooms and retry receipt in the same transaction (including role invalidation).
   * No grants, resources, processes or agent sessions are created.
   */
  instantiateTemplate(input: TemplateInstantiationInput): { rooms: Room[]; replayed: boolean } {
    const workspaceId = requiredText("workspace_id", input.workspaceId, 128);
    const actorUserId = requiredText("actor_user_id", input.actorUserId, 128);
    const templateVersionId = requiredText("template_id", input.templateVersionId, 128);
    const { idempotencyKey, selectedRooms } = input;
    const workspaceRole = this.requireWorkspaceRole(workspaceId, actorUserId, new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR]));
    if (!/^[a-z][a-z0-9-]*@[1-9][0-9]*$/.test(templateVersionId) ||
        !Array.isArray(selectedRooms) || selectedRooms.length < 1 || selectedRooms.length > 20 ||
        selectedRooms.some(room => !room || typeof room.key !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(room.key)) ||
        new Set(selectedRooms.map(room => room.key)).size !== selectedRooms.length ||
        (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !TEMPLATE_KEY.test(idempotencyKey)))) {
      throw new ValidationError("Invalid room template instantiation.");
    }
    const selectionFingerprint = JSON.stringify([templateVersionId, selectedRooms.map(room => room.key)]);
    const scope = idempotencyKey === undefined ? undefined : templateRetryScope(workspaceId, actorUserId, idempotencyKey);
    const now = Date.now();
    const entry = scope === undefined ? undefined : this.templateInstantiationRetries.get(scope);
    const prior = entry && entry.expiresAt > now ? entry : undefined;
    if (prior) {
      if (prior.selectionFingerprint !== selectionFingerprint) {
        throw new ConflictError("This idempotencyKey was already used for a different room template version or room selection.");
      }
      if (prior.invalidated || prior.workspaceRole !== workspaceRole || prior.expiresAt > now + TEMPLATE_RETRY_TTL_MS ||
          prior.roomIds.length !== selectedRooms.length || new Set(prior.roomIds).size !== prior.roomIds.length) {
        throw new ConflictError("The original room template batch is unavailable.");
      }
      const rooms = prior.roomIds.map((roomId, index) => {
        this.requireRoomRole(roomId, actorUserId, new Set([RoomRole.OWNER]));
        const room = this.getRoom(roomId, actorUserId);
        if (room.workspaceId !== workspaceId || room.ownerUserId !== actorUserId || room.templateId !== templateVersionId ||
            room.name !== selectedRooms[index].name) {
          throw new ConflictError("The original room template batch is unavailable.");
        }
        return room;
      });
      return { rooms, replayed: true };
    }
    if (scope !== undefined && [...this.templateInstantiationRetries.values()].filter(retry => retry.expiresAt > now).length >= TEMPLATE_RETRY_CAPACITY) {
      throw new PlatformError("Room template retry capacity is full.", 429);
    }
    const before = this.exportSnapshot();
    try {
      const rooms = selectedRooms.map((room) => this.createRoomRecord(workspaceId, actorUserId, room.name, { templateId: templateVersionId }));
      if (scope !== undefined && idempotencyKey !== undefined) {
        for (const [key, retry] of this.templateInstantiationRetries) {
          if (retry.expiresAt <= now) this.templateInstantiationRetries.delete(key);
        }
        this.templateInstantiationRetries.set(scope, {
          workspaceId, actorUserId, idempotencyKey, selectionFingerprint,
          roomIds: rooms.map(room => room.roomId), workspaceRole, invalidated: false, expiresAt: now + TEMPLATE_RETRY_TTL_MS,
        });
      }
      return { rooms, replayed: false };
    } catch (error) {
      // As with createRooms, a partial failed in-memory batch must never survive.
      this.restoreSnapshot(before);
      throw error;
    }
  }

  addRoomMember(
    roomId: string,
    actorUserId: string,
    memberUserId: string,
    role: RoomRole
  ): void {
    const cleanRoom = requiredText("room_id", roomId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const cleanMember = requiredText("member_user_id", memberUserId, 128);
    if (role !== RoomRole.EDITOR && role !== RoomRole.VIEWER) {
      throw new ValidationError("new room members must have editor or viewer role");
    }
    this.requireRoomRole(cleanRoom, cleanActor, new Set([RoomRole.OWNER]));
    const room = this.rooms.get(cleanRoom)!;
    if (cleanMember === room.ownerUserId) {
      throw new ValidationError("room owner role cannot be changed");
    }
    const wsMembers = this.workspaceMembers.get(room.workspaceId);
    if (!wsMembers?.has(cleanMember)) {
      throw new AccessDeniedError("room members must first belong to the workspace");
    }
    const members = this.roomMembers.get(cleanRoom)!;
    if (members.get(cleanMember) !== role) {
      this.roomRoleEpochs.set(JSON.stringify([cleanRoom,cleanMember]),randomUUID());
    }
    members.set(cleanMember, role);
    // Downgrade withdraws all existing sharing consent. Promotion never silently
    // resurrects it. The HTTP runtime separately stops affected live processes.
    if (role === RoomRole.VIEWER) for (const [id, session] of this.sessions) {
      if (session.roomId === cleanRoom && session.ownerUserId === cleanMember && session.messagingEnabled) {
        this.sessions.set(id, { ...session, messagingEnabled: false, updatedAt: nowIso() });
      }
    }
  }

  removeRoomMember(roomId: string, actorUserId: string, memberUserId: string): RoomMemberRemoval {
    return this.applyRoomMemberRemoval(this.prepareRoomMemberRemoval(roomId, actorUserId, memberUserId));
  }

  protected prepareRoomMemberRemoval(roomId: string, actorUserId: string, memberUserId: string): RoomMemberRemoval {
    const cleanRoom = requiredText("room_id", roomId, 128);
    const actor = requiredText("actor_user_id", actorUserId, 128);
    const member = requiredText("member_user_id", memberUserId, 128);
    if (!LOCAL_MEMBER_ID.test(member)) throw new ValidationError("Invalid local member ID.");
    this.requireRoomRole(cleanRoom, actor, new Set([RoomRole.OWNER]));
    if (member === this.rooms.get(cleanRoom)!.ownerUserId || member === actor) {
      throw new ValidationError("The room owner cannot be removed.");
    }
    const removed=this.roomMembers.get(cleanRoom)!.has(member);
    const revokedAt=nowIso();
    return {
      roomId: cleanRoom, memberUserId: member, removed,
      affectedSessionIds: Array.from(this.sessions.values()).filter(s =>
        s.roomId === cleanRoom && s.ownerUserId === member).map(s => s.sessionId),
      revokedAt,
      auditEvent:removed?{eventId:newId("audit"),roomId:cleanRoom,actorUserId:actor,
        eventType:"room.member_removed",details:{member_user_id:member},createdAt:revokedAt}:null,
    };
  }

  protected applyRoomMemberRemoval(removal: RoomMemberRemoval): RoomMemberRemoval {
    const {roomId,memberUserId,affectedSessionIds,revokedAt} = removal;
    this.roomMembers.get(roomId)!.delete(memberUserId);
    if (removal.removed) this.roomRoleEpochs.set(JSON.stringify([roomId,memberUserId]),randomUUID());
    for (const id of affectedSessionIds) {
      const session = this.sessions.get(id)!;
      // CREATED is a configuration, not a live provider process. Retire
      // that ID durably so a crash before runtime cleanup cannot later let
      // the re-added member launch the old config. Live/failed session
      // status is still finalized by the actual runtime stop.
      if (session.status===SessionStatus.CREATED || session.messagingEnabled) {
        this.sessions.set(id,{...session,
          status:session.status===SessionStatus.CREATED?SessionStatus.STOPPED:session.status,
          messagingEnabled:false,updatedAt:revokedAt});
        if(session.messagingEnabled)this.messagingConsentEpochs.set(id,randomUUID());
      }
    }
    // Persisted stores call this only after the targeted SQL transaction.
    // Runtime policy/resume listeners never copy old grants to a new membership.
    for (const observer of this.removalObservers) observer(removal);
    return removal;
  }

  // Keep the strict Room wire projection unchanged for existing SDK consumers.
  getRoomProfile(roomId: string, actor: string): RoomProfile & { name: string } {
    const room = this.getRoom(roomId, actor);
    const profile = this.roomProfiles.get(room.roomId);
    return { roomId: room.roomId, name: room.name,
      description: profile?.description ?? "", revision: profile?.revision ?? 0 };
  }

  updateRoomProfile(roomId: string, actor: string, input: unknown): RoomProfile & { name: string } {
    const id = requiredText("room_id", roomId, 128);
    const user = requiredText("actor_user_id", actor, 128);
    this.requireRoomRole(id, user, new Set([RoomRole.OWNER]));
    const room = this.rooms.get(id)!;
    if (room.ownerUserId !== user) throw new AccessDeniedError("Oda sahibi gerekli.");
    this.requireWorkspaceRole(room.workspaceId, user, new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR]));
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 3 || !["description", "expectedRevision", "name"].every(k => Object.hasOwn(input, k))) {
      throw new ValidationError("Yalnızca ad, açıklama ve beklenen kayıt sürümü kabul edilir.");
    }
    const { name, description, expectedRevision } = input as Record<string, unknown>;
    const cleanName = requiredText("name", name, 120);
    if (typeof description !== "string" || description.length > 1000 ||
        /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(cleanName) ||
        /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(cleanName + " " + description.replace(/[\r\n\t]/g,"")) ||
        typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw new ValidationError("Geçersiz oda metni veya kayıt sürümü.");
    }
    const previous = this.getRoomProfile(id, user);
    if (previous.revision !== expectedRevision) {
      throw new ConflictError("Oda değişti. Son sürümü yeniden açın.");
    }
    const cleanDescription = description.trim();
    if (cleanName === previous.name && cleanDescription === previous.description) return previous;
    const profile = { roomId: id, description: cleanDescription, revision: previous.revision + 1 };
    this.rooms.set(id, { ...room, name: cleanName });
    this.roomProfiles.set(id, profile);
    return { ...profile, name: cleanName };
  }

  /** Deliberately shared metadata: no private account or repository access. */
  listRoomRepositories(roomId: string, actorUserId: string): RoomRepositoryLink[] {
    const room = this.getRoom(roomId, actorUserId);
    return [...this.roomRepositories.values()].filter(link=>link.roomId===room.roomId)
      .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.linkId.localeCompare(b.linkId))
      .map(link=>({...link}));
  }

  private requireRepositoryOwner(roomId: string, actorUserId: string): Room {
    const actor=requiredText("actor_user_id",actorUserId,128),room=this.getRoom(roomId,actor);
    this.requireRoomRole(room.roomId,actor,new Set([RoomRole.OWNER]));
    if (room.ownerUserId!==actor) throw new AccessDeniedError("Room owner is required to modify repository links.");
    this.requireWorkspaceRole(room.workspaceId,actor,new Set([WorkspaceRole.OWNER,WorkspaceRole.EDITOR]));
    return room;
  }

  protected prepareRoomRepositoryAdd(roomId: string, actorUserId: string, input: unknown): RoomRepositoryAddResult {
    const room=this.requireRepositoryOwner(roomId,actorUserId);
    const {url,kind}=parseRoomRepositoryInput(input);
    const links=[...this.roomRepositories.values()].filter(link=>link.roomId===room.roomId);
    const existing=links.find(link=>link.url===url);
    if(existing){
      if(existing.kind!==kind)throw new ConflictError("This repository link already has a different declared kind.");
      return {link:{...existing},created:false};
    }
    if(links.length>=ROOM_REPOSITORY_LIMIT||this.roomRepositories.size>=GLOBAL_REPOSITORY_LIMIT)
      throw new PlatformError("Room repository link capacity is full.",429);
    const link:RoomRepositoryLink={linkId:randomUUID(),roomId:room.roomId,url,kind,createdAt:nowIso(),verified:false};
    return {link,created:true};
  }

  protected applyRoomRepositoryAdd(result: RoomRepositoryAddResult): RoomRepositoryAddResult {
    if(result.created)this.roomRepositories.set(result.link.linkId,{...result.link});
    return {link:{...result.link},created:result.created};
  }

  addRoomRepository(roomId: string, actorUserId: string, input: unknown): RoomRepositoryAddResult {
    return this.applyRoomRepositoryAdd(this.prepareRoomRepositoryAdd(roomId,actorUserId,input));
  }

  protected prepareRoomRepositoryRemove(roomId: string, actorUserId: string, rawLinkId: unknown): RoomRepositoryRemoveResult {
    const room=this.requireRepositoryOwner(roomId,actorUserId),linkId=roomRepositoryLinkId(rawLinkId);
    // Other-room link IDs intentionally behave exactly like absent/stale IDs.
    return {linkId,removed:this.roomRepositories.get(linkId)?.roomId===room.roomId};
  }

  protected applyRoomRepositoryRemove(result: RoomRepositoryRemoveResult): RoomRepositoryRemoveResult {
    if(result.removed)this.roomRepositories.delete(result.linkId);
    return {...result};
  }

  removeRoomRepository(roomId: string, actorUserId: string, linkId: unknown): RoomRepositoryRemoveResult {
    return this.applyRoomRepositoryRemove(this.prepareRoomRepositoryRemove(roomId,actorUserId,linkId));
  }

  /** Public-intended metadata is deliberately room-shared, never fetched. */
  private requireReferenceScope(roomId:string,actorUserId:string,write:boolean):Room {
    const actor=requiredText("actor_user_id",actorUserId,128);
    let room:Room;
    try{room=this.getRoom(roomId,actor);}catch(error){if(error instanceof NotFoundError)throw new NotFoundError("Room not found.");throw error;}
    this.requireWorkspaceRole(room.workspaceId,actor,write
      ?new Set([WorkspaceRole.OWNER,WorkspaceRole.EDITOR]):new Set(Object.values(WorkspaceRole)));
    if(write){
      this.requireRoomRole(room.roomId,actor,new Set([RoomRole.OWNER]));
      if(room.ownerUserId!==actor)throw new AccessDeniedError("Room owner is required to modify references.");
    }
    return room;
  }
  listRoomReferences(roomId:string,actorUserId:string):RoomReferenceLink[]{
    const room=this.requireReferenceScope(roomId,actorUserId,false);
    return [...this.roomReferences.values()].filter(link=>link.roomId===room.roomId)
      .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.linkId.localeCompare(b.linkId)).map(link=>({...link}));
  }
  protected prepareRoomReferenceAdd(roomId:string,actorUserId:string,input:unknown):RoomReferenceAddResult{
    const room=this.requireReferenceScope(roomId,actorUserId,true),{title,url}=parseRoomReferenceInput(input);
    const links=[...this.roomReferences.values()].filter(link=>link.roomId===room.roomId);
    const existing=links.find(link=>link.url===url);
    if(existing){
      if(existing.title!==title)throw new ConflictError("This reference URL already has a different title.");
      return {link:{...existing},created:false};
    }
    if(links.length>=ROOM_REFERENCE_LIMIT||this.roomReferences.size>=GLOBAL_REFERENCE_LIMIT)
      throw new PlatformError("Room reference capacity is full.",429);
    const linkId=randomUUID();
    if(this.roomReferences.has(linkId))throw new ConflictError("Could not allocate room reference id.");
    return {link:{linkId,roomId:room.roomId,title,url,createdAt:nowIso(),verified:false},created:true};
  }
  protected applyRoomReferenceAdd(result:RoomReferenceAddResult):RoomReferenceAddResult{
    if(result.created)this.roomReferences.set(result.link.linkId,{...result.link});
    return {link:{...result.link},created:result.created};
  }
  addRoomReference(roomId:string,actorUserId:string,input:unknown):RoomReferenceAddResult{
    return this.applyRoomReferenceAdd(this.prepareRoomReferenceAdd(roomId,actorUserId,input));
  }
  protected prepareRoomReferenceRemove(roomId:string,actorUserId:string,rawLinkId:unknown):RoomReferenceRemoveResult{
    const room=this.requireReferenceScope(roomId,actorUserId,true),linkId=roomReferenceId(rawLinkId);
    return {linkId,removed:this.roomReferences.get(linkId)?.roomId===room.roomId};
  }
  protected applyRoomReferenceRemove(result:RoomReferenceRemoveResult):RoomReferenceRemoveResult{
    if(result.removed)this.roomReferences.delete(result.linkId);
    return {...result};
  }
  removeRoomReference(roomId:string,actorUserId:string,linkId:unknown):RoomReferenceRemoveResult{
    return this.applyRoomReferenceRemove(this.prepareRoomReferenceRemove(roomId,actorUserId,linkId));
  }

  /** Room checklist is explicit human-entered metadata. It never authorizes
   * a provider, prepares a handoff, or transfers data to another device. */
  private requireTaskScope(roomId: string, actorUserId: string, write: boolean): Room {
    const id=roomTaskRoomId(roomId), actor=requiredText("actor_user_id",actorUserId,128);
    let room:Room;
    try { room=this.getRoom(id,actor); }
    catch(error) {
      if(error instanceof NotFoundError)throw new NotFoundError("Room not found.");
      throw error;
    }
    this.requireWorkspaceRole(room.workspaceId,actor,write
      ? new Set([WorkspaceRole.OWNER,WorkspaceRole.EDITOR]) : new Set(Object.values(WorkspaceRole)));
    if(write)this.requireRoomRole(room.roomId,actor,ROOM_OPERATORS);
    return room;
  }

  listRoomTasks(roomId: string, actorUserId: string): RoomTaskList {
    const room=this.requireTaskScope(roomId,actorUserId,false);
    const tasks=[...this.roomTasks.values()].filter(task=>task.roomId===room.roomId)
      .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.taskId.localeCompare(b.taskId)).map(task=>({...task}));
    return {roomId:room.roomId,tasks};
  }

  /** Scoped checklist counts only; do not clone, sort or project task titles
   * when calculating an overview. */
  roomTaskCounts(roomId:string,actorUserId:string):{taskCount:number;completedTaskCount:number} {
    const room=this.requireTaskScope(roomId,actorUserId,false);
    let taskCount=0,completedTaskCount=0;
    for(const task of this.roomTasks.values())if(task.roomId===room.roomId){
      taskCount++;if(task.completed)completedTaskCount++;
    }
    return {taskCount,completedTaskCount};
  }

  protected prepareRoomTaskCreate(roomId:string,actorUserId:string,input:unknown):RoomTask {
    const room=this.requireTaskScope(roomId,actorUserId,true),{title}=parseRoomTaskCreate(input);
    const count=[...this.roomTasks.values()].filter(task=>task.roomId===room.roomId).length;
    if(count>=ROOM_TASK_LIMIT||this.roomTasks.size>=GLOBAL_ROOM_TASK_LIMIT)
      throw new PlatformError("Room task capacity is full.",429);
    const taskId=randomUUID();
    if(this.roomTasks.has(taskId))throw new ConflictError("Could not allocate room task id.");
    const now=nowIso();
    return {taskId,roomId:room.roomId,title,completed:false,revision:1,createdAt:now,updatedAt:now};
  }

  protected applyRoomTask(task:RoomTask):RoomTask {
    this.roomTasks.set(task.taskId,{...task});
    return {...task};
  }

  createRoomTask(roomId:string,actorUserId:string,input:unknown):RoomTask {
    return this.applyRoomTask(this.prepareRoomTaskCreate(roomId,actorUserId,input));
  }

  protected prepareRoomTaskUpdate(roomId:string,actorUserId:string,taskId:unknown,input:unknown):RoomTaskEdit {
    const room=this.requireTaskScope(roomId,actorUserId,true),id=roomTaskId(taskId);
    const current=this.roomTasks.get(id);
    // Other-room IDs deliberately behave exactly like absent IDs.
    if(!current||current.roomId!==room.roomId)throw new NotFoundError("Room task not found.");
    const edit=parseRoomTaskUpdate(input);
    if(edit.expectedRevision!==current.revision)throw new ConflictError("Room task changed; refresh and retry.");
    const title=edit.title??current.title,completed=edit.completed??current.completed;
    const previous={...current},changed=title!==current.title||completed!==current.completed;
    if(!changed)return {previous,task:{...previous},changed};
    if(current.revision===Number.MAX_SAFE_INTEGER)throw new ConflictError("Room task revision limit reached.");
    const now=nowIso();
    return {previous,task:{...previous,title,completed,revision:current.revision+1,
      updatedAt:now<current.updatedAt?current.updatedAt:now},changed};
  }

  updateRoomTask(roomId:string,actorUserId:string,taskId:unknown,input:unknown):RoomTask {
    const result=this.prepareRoomTaskUpdate(roomId,actorUserId,taskId,input);
    return result.changed?this.applyRoomTask(result.task):result.task;
  }

  /** Private note scope: membership is rechecked on every read/write. Other
   * members (even the room owner) can only access their own independent note. */
  private requireRoomNoteScope(roomId:unknown,actorUserId:string,write:boolean):{roomId:string;actorId:string} {
    const id=roomNoteRoomId(roomId), actor=roomNoteActorId(requiredText("actor_user_id",actorUserId,128));
    let room:Room;
    try{room=this.getRoom(id,actor);}catch(error){if(error instanceof NotFoundError)throw new NotFoundError("Room not found.");throw error;}
    this.requireWorkspaceRole(room.workspaceId,actor,write?new Set([WorkspaceRole.OWNER,WorkspaceRole.EDITOR]):new Set(Object.values(WorkspaceRole)));
    if(write)this.requireRoomRole(id,actor,ROOM_OPERATORS);
    return {roomId:id,actorId:actor};
  }
  getRoomNote(roomId:unknown,actorUserId:string):RoomNote {
    const scope=this.requireRoomNoteScope(roomId,actorUserId,false);
    return projectRoomNote(scope.roomId,this.roomNotes.get(roomNoteKey(scope.roomId,scope.actorId)));
  }
  protected prepareRoomNoteUpdate(roomId:unknown,actorUserId:string,input:unknown):RoomNoteEdit {
    const scope=this.requireRoomNoteScope(roomId,actorUserId,true),edit=parseRoomNoteUpdate(input);
    const current=this.roomNotes.get(roomNoteKey(scope.roomId,scope.actorId));
    const previous=current?{...current}:undefined;
    if(edit.expectedRevision!==(previous?.revision??0))throw new ConflictError("Room note changed; refresh before saving.");
    if(edit.text===(previous?.text??""))return {...scope,previous,record:previous,changed:false};
    if(previous?.revision===Number.MAX_SAFE_INTEGER)throw new ConflictError("Room note revision limit reached.");
    if(!previous){
      let roomCount=0,actorCount=0;
      for(const record of this.roomNotes.values()){
        if(record.roomId===scope.roomId)roomCount++;
        if(record.actorId===scope.actorId)actorCount++;
      }
      if(this.roomNotes.size>=GLOBAL_ROOM_NOTE_LIMIT||roomCount>=ROOM_NOTE_PER_ROOM_LIMIT||actorCount>=ROOM_NOTE_PER_ACTOR_LIMIT)
        throw new PlatformError("Private room note capacity is full.",429);
    }
    const now=nowIso();
    const record:RoomNoteRecord={...scope,text:edit.text,revision:(previous?.revision??0)+1,
      updatedAt:previous&&previous.updatedAt>now?previous.updatedAt:now};
    return {...scope,previous,record,changed:true};
  }
  protected applyRoomNoteUpdate(result:RoomNoteEdit):RoomNote {
    if(result.changed&&result.record)this.roomNotes.set(roomNoteKey(result.roomId,result.actorId),{...result.record});
    return projectRoomNote(result.roomId,result.record);
  }
  updateRoomNote(roomId:unknown,actorUserId:string,input:unknown):RoomNote {
    return this.applyRoomNoteUpdate(this.prepareRoomNoteUpdate(roomId,actorUserId,input));
  }

  getRoom(roomId: string, requestedBy: string): Room {
    const cleanRoom = requiredText("room_id", roomId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    this.requireRoomRole(
      cleanRoom,
      cleanUser,
      new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER])
    );
    return this.rooms.get(cleanRoom)!;
  }

  listRooms(workspaceId: string, requestedBy: string): Room[] {
    const cleanWs = requiredText("workspace_id", workspaceId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    this.requireWorkspaceRole(
      cleanWs,
      cleanUser,
      new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR, WorkspaceRole.VIEWER])
    );
    const result: Room[] = [];
    for (const room of this.rooms.values()) {
      if (room.workspaceId === cleanWs && this.roomMembers.get(room.roomId)?.has(cleanUser)) {
        result.push(room);
      }
    }
    return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.roomId.localeCompare(b.roomId));
  }

  /** Read one authorized local overview page, aggregating sessions and checklist
   * counts once per page. The small-page path reuses the established queries. */
  readRoomOverviewPage(workspaceId:string,requestedBy:string,offset:number,limit:number):RoomOverviewPageRead {
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
      throw new ValidationError("Room overview page bounds are invalid.");
    const all=this.listRooms(workspaceId,requestedBy),page=all.slice(offset,offset+limit);
    const nextOffset=offset+page.length<all.length?offset+page.length:null;
    if(page.length<=1){
      return {rooms:page.map(room=>({
        room,selfRole:this.requireRoomRole(room.roomId,requestedBy,new Set(Object.values(RoomRole))),
        sessions:this.listRoomSessions(room.roomId,requestedBy),
        ...this.roomTaskCounts(room.roomId,requestedBy),
      })),nextOffset};
    }
    const rows=new Map(page.map(room=>[room.roomId,{
      room,selfRole:this.requireRoomRole(room.roomId,requestedBy,new Set(Object.values(RoomRole))),
      sessions:[] as AgentSession[],taskCount:0,completedTaskCount:0,
    }]));
    // Validate the same task-read scope before aggregating the selected page.
    for(const room of page)this.requireTaskScope(room.roomId,requestedBy,false);
    for(const session of this.sessions.values()){
      const row=rows.get(session.roomId);if(row)row.sessions.push(session);
    }
    for(const task of this.roomTasks.values()){
      const row=rows.get(task.roomId);if(row){row.taskCount++;if(task.completed)row.completedTaskCount++;}
    }
    for(const row of rows.values())row.sessions.sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.sessionId.localeCompare(b.sessionId));
    return {rooms:[...rows.values()],nextOffset};
  }

  createAgentSession(
    roomId: string,
    actorUserId: string,
    provider: string,
    label: string,
    options?: { sessionId?: string }
  ): AgentSession {
    const cleanRoom = requiredText("room_id", roomId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const cleanProvider = requiredText("provider", provider, 64).toLowerCase();
    if (!PROVIDER_RE.test(cleanProvider)) {
      throw new ValidationError("provider must be a lowercase provider identifier");
    }
    const cleanLabel = requiredText("label", label, 120);
    const sessionId = requiredText(
      "session_id",
      options?.sessionId ?? newId("session"),
      128
    );

    this.requireRoomRole(
      cleanRoom,
      cleanActor,
      new Set([RoomRole.OWNER, RoomRole.EDITOR])
    );
    if (this.sessions.has(sessionId)) {
      throw new ConflictError(`agent session '${sessionId}' already exists`);
    }
    const now = nowIso();
    const session: AgentSession = {
      sessionId,
      roomId: cleanRoom,
      ownerUserId: cleanActor,
      provider: cleanProvider,
      label: cleanLabel,
      status: SessionStatus.CREATED,
      messagingEnabled: false,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(sessionId, session);
    return session;
  }

  moveCreatedAgentSession(sessionId: string, actorUserId: string, destinationRoomId: string): CreatedAgentSessionMove {
    return this.applyCreatedAgentSessionMove(this.prepareCreatedAgentSessionMove(sessionId, actorUserId, destinationRoomId));
  }

  protected prepareCreatedAgentSessionMove(
    sessionId: string,
    actorUserId: string,
    destinationRoomId: string
  ): CreatedAgentSessionMove {
    const actor = requiredText("actor_user_id", actorUserId, 128);
    const source = this.getAgentSession(sessionId, actor);
    this.requireRoomRole(source.roomId, actor, ROOM_OPERATORS);
    const destination = requiredText("destination_room_id", destinationRoomId, 128);
    this.requireRoomRole(destination, actor, ROOM_OPERATORS);
    if (source.roomId === destination) {
      throw new ValidationError("The destination must be a different room.");
    }
    const workspaceId = this.rooms.get(source.roomId)!.workspaceId;
    if (workspaceId !== this.rooms.get(destination)!.workspaceId) {
      throw new ValidationError("The destination must be in the same workspace.");
    }
    this.requireWorkspaceRole(workspaceId, actor, new Set(Object.values(WorkspaceRole)));
    if (source.status !== SessionStatus.CREATED) {
      throw new ConflictError("Only an unstarted agent session can be moved.");
    }
    const newSessionId = newId("session");
    if (this.sessions.has(newSessionId)) {
      throw new ConflictError("Could not allocate a new agent session ID.");
    }
    const now = nowIso();
    return {
      sourceSession: { ...source, status: SessionStatus.STOPPED, messagingEnabled: false, updatedAt: now },
      session: {
        sessionId: newSessionId,
        roomId: destination,
        ownerUserId: actor,
        provider: source.provider,
        label: source.label,
        status: SessionStatus.CREATED,
        messagingEnabled: false,
        createdAt: now,
        updatedAt: now,
      },
    };
  }

  protected applyCreatedAgentSessionMove(move: CreatedAgentSessionMove): CreatedAgentSessionMove {
    this.sessions.set(move.sourceSession.sessionId, move.sourceSession);
    this.sessions.set(move.session.sessionId, move.session);
    return move;
  }

  private requireSessionLabelScope(roomId: unknown, actorUserId: string, sessionId: unknown): AgentSession {
    const room = sessionLabelScope(roomId), id = sessionLabelScope(sessionId);
    const actor = requiredText("actor_user_id", actorUserId, 128);
    this.requireRoomRole(room, actor, ROOM_OPERATORS);
    this.requireWorkspaceRole(this.rooms.get(room)!.workspaceId, actor, new Set([WorkspaceRole.OWNER, WorkspaceRole.EDITOR]));
    const current = this.sessions.get(id);
    // An ID in another room or another owner's private record is indistinguishable from absence.
    if (!current || current.roomId !== room || current.ownerUserId !== actor)
      throw new NotFoundError("Session label record not found.");
    if (current.status !== SessionStatus.CREATED || current.messagingEnabled)
      throw new ConflictError("Only an owned unstarted session label can be edited.");
    return current;
  }

  getSessionLabel(roomId: unknown, actorUserId: string, sessionId: unknown): SessionLabel {
    return projectSessionLabel(this.requireSessionLabelScope(roomId, actorUserId, sessionId));
  }

  protected prepareSessionLabelUpdate(roomId: unknown, actorUserId: string, sessionId: unknown, input: unknown): SessionLabelEdit {
    const previous = { ...this.requireSessionLabelScope(roomId, actorUserId, sessionId) };
    const current = projectSessionLabel(previous), edit = parseSessionLabelUpdate(input);
    if (edit.expectedLabel !== current.label || edit.expectedUpdatedAt !== current.updatedAt)
      throw new ConflictError("Session label changed; refresh before editing.");
    if (edit.label === previous.label) return {previous, session: {...previous}, changed:false};
    return {previous, session: {...previous, label:edit.label, updatedAt:nextSessionLabelTime(previous.updatedAt)}, changed:true};
  }

  protected applySessionLabelUpdate(result: SessionLabelEdit): SessionLabel {
    if (result.changed) this.sessions.set(result.session.sessionId, result.session);
    return projectSessionLabel(result.session);
  }

  updateSessionLabel(roomId: unknown, actorUserId: string, sessionId: unknown, input: unknown): SessionLabel {
    return this.applySessionLabelUpdate(this.prepareSessionLabelUpdate(roomId, actorUserId, sessionId, input));
  }

  getAgentSession(sessionId: string, requestedBy: string): AgentSession {
    const cleanSession = requiredText("session_id", sessionId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    const session = this.sessions.get(cleanSession);
    if (!session) {
      throw new NotFoundError(`agent session '${cleanSession}' was not found`);
    }
    if (session.ownerUserId !== cleanUser) {
      throw new AccessDeniedError("agent session details are private to its owner");
    }
    return session;
  }

  getSessionInternal(sessionId: string): AgentSession | undefined {
    return this.sessions.get(sessionId);
  }

  isRoomMember(roomId: string, userId: string): boolean {
    return this.roomMembers.get(roomId)?.has(userId) ?? false;
  }

  listRoomSessions(roomId: string, requestedBy: string): AgentSession[] {
    const cleanRoom = requiredText("room_id", roomId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    this.requireRoomRole(
      cleanRoom,
      cleanUser,
      new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER])
    );
    const result: AgentSession[] = [];
    for (const session of this.sessions.values()) {
      if (session.roomId === cleanRoom) {
        result.push(session);
      }
    }
    return result.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.sessionId.localeCompare(b.sessionId)
    );
  }

  updateAgentSessionStatus(
    sessionId: string,
    actorUserId: string,
    status: SessionStatus
  ): AgentSession {
    const cleanSession = requiredText("session_id", sessionId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    if (!Object.values(SessionStatus).includes(status)) {
      throw new ValidationError("status must be a SessionStatus value");
    }
    const current = this.sessions.get(cleanSession);
    if (!current) {
      throw new NotFoundError(`agent session '${cleanSession}' was not found`);
    }
    if (current.ownerUserId !== cleanActor) {
      this.requireRoomRole(current.roomId, cleanActor, new Set([RoomRole.OWNER]));
      if (status !== SessionStatus.STOPPED) {
        throw new AccessDeniedError(
          "room owners may stop another user's session but cannot impersonate its lifecycle"
        );
      }
    }
    if (status !== SessionStatus.STOPPED && status !== SessionStatus.FAILED) {
      this.requireRoomRole(current.roomId, current.ownerUserId, ROOM_OPERATORS);
    }
    if (!ALLOWED_TRANSITIONS[current.status].has(status)) {
      throw new InvalidTransitionError(
        `cannot change session status from ${current.status} to ${status}`
      );
    }
    const messagingEnabled =
      status === SessionStatus.FAILED || status === SessionStatus.STOPPED
        ? false
        : current.messagingEnabled;
    const updated: AgentSession = {
      ...current,
      status,
      messagingEnabled,
      updatedAt: nowIso(),
    };
    this.sessions.set(cleanSession, updated);
    // READY/BUSY is one authorization class. Failed/reconnected or stopped
    // sessions lose continuity even if later represented as active again.
    if (ACTIVE_SESSION_STATES.has(current.status) !== ACTIVE_SESSION_STATES.has(status)) {
      this.sessionActivityEpochs.set(cleanSession,randomUUID());
    }
    return updated;
  }

  setAgentMessaging(sessionId: string, actorUserId: string, enabled: boolean): AgentSession {
    return this.applyAgentMessaging(this.prepareAgentMessaging(sessionId, actorUserId, enabled));
  }

  /** Explicit owner intent, distinct from ordinary internal session shutdown. */
  withdrawAgentMessagingConsent(sessionId: string, actorUserId: string): AgentSession {
    return this.applyExplicitMessagingWithdrawal(this.prepareAgentMessaging(sessionId, actorUserId, false));
  }

  hasPendingMessagingWithdrawal(sessionId: string): boolean {
    return this.pendingMessagingWithdrawals.has(sessionId);
  }

  protected markPendingMessagingWithdrawal(sessionId: string): void {
    if (!this.pendingMessagingWithdrawals.has(sessionId)) {
      this.pendingMessagingWithdrawals.add(sessionId);
      this.messagingConsentEpochs.set(sessionId, randomUUID());
    }
  }

  protected applyExplicitMessagingWithdrawal(updated: AgentSession): AgentSession {
    const result = this.applyAgentMessaging(updated);
    this.pendingMessagingWithdrawals.delete(updated.sessionId);
    return result;
  }

  protected prepareAgentMessaging(sessionId: string, actorUserId: string, enabled: boolean): AgentSession {
    const cleanSession = requiredText("session_id", sessionId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    if (typeof enabled !== "boolean") {
      throw new ValidationError("enabled must be a boolean");
    }
    const current = this.sessions.get(cleanSession);
    if (!current) {
      throw new NotFoundError(`agent session '${cleanSession}' was not found`);
    }
    if (current.ownerUserId !== cleanActor) {
      throw new AccessDeniedError("only the session owner may change messaging consent");
    }
    if (enabled) this.requireRoomRole(current.roomId, cleanActor, ROOM_OPERATORS);
    if (enabled && this.hasPendingMessagingWithdrawal(cleanSession)) {
      throw new PlatformError("Messaging withdrawal cleanup is unresolved; explicitly retry disabling consent.", 503);
    }
    if (enabled && !ACTIVE_SESSION_STATES.has(current.status)) {
      throw new ConflictError("messaging can only be enabled for a ready or busy session");
    }
    return { ...current, messagingEnabled: enabled, updatedAt: nowIso() };
  }

  protected applyAgentMessaging(updated: AgentSession): AgentSession {
    const current = this.sessions.get(updated.sessionId)!;
    this.sessions.set(updated.sessionId, updated);
    if (current.messagingEnabled !== updated.messagingEnabled) {
      this.messagingConsentEpochs.set(updated.sessionId, randomUUID());
    }
    return updated;
  }

  validateAgentMessage(
    senderSessionId: string,
    recipientSessionId: string,
    actorUserId: string,
    body: string
  ): { senderSessionId: string; recipientSessionId: string; roomId: string; body: string } {
    const cleanSenderId = requiredText("sender_session_id", senderSessionId, 128);
    const cleanRecipientId = requiredText("recipient_session_id", recipientSessionId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const cleanBody = requiredText("body", body, 4000);
    if (cleanSenderId === cleanRecipientId) {
      throw new ValidationError("sender and recipient sessions must be different");
    }
    const sender = this.sessions.get(cleanSenderId);
    const recipient = this.sessions.get(cleanRecipientId);
    if (!sender || !recipient) {
      throw new NotFoundError("sender or recipient agent session was not found");
    }
    if (sender.ownerUserId !== cleanActor) {
      throw new AccessDeniedError("only the sender session owner may send a message");
    }
    if (sender.roomId !== recipient.roomId) {
      throw new AccessDeniedError("agents may only message sessions in the same room");
    }
    this.requireRoomRole(sender.roomId, sender.ownerUserId, ROOM_OPERATORS);
    this.requireRoomRole(recipient.roomId, recipient.ownerUserId, ROOM_OPERATORS);
    if (this.hasPendingMessagingWithdrawal(cleanSenderId) || this.hasPendingMessagingWithdrawal(cleanRecipientId)) {
      throw new PlatformError("Messaging withdrawal cleanup is unresolved.", 503);
    }
    if (!sender.messagingEnabled || !recipient.messagingEnabled) {
      throw new AccessDeniedError("both agent sessions must opt in to messaging");
    }
    if (
      !ACTIVE_SESSION_STATES.has(sender.status) ||
      !ACTIVE_SESSION_STATES.has(recipient.status)
    ) {
      throw new ConflictError("both agent sessions must be ready or busy");
    }
    return {senderSessionId: cleanSenderId, recipientSessionId: cleanRecipientId, roomId: sender.roomId, body: cleanBody};
  }

  sendAgentMessage(senderSessionId: string, recipientSessionId: string, actorUserId: string, body: string): AgentMessage {
    const validated = this.validateAgentMessage(senderSessionId, recipientSessionId, actorUserId, body);
    const message: AgentMessage = {
      messageId: newId("msg"),
      ...validated,
      createdAt: nowIso(),
    };
    this.messages.push(message);
    return message;
  }

  private authorizeMessageHistory(sessionId: string, requestedBy: string): string {
    const cleanSession = requiredText("session_id", sessionId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    const session = this.sessions.get(cleanSession);
    if (!session) {
      throw new NotFoundError(`agent session '${cleanSession}' was not found`);
    }
    if (session.ownerUserId !== cleanUser) {
      throw new AccessDeniedError("message history is private to the session owner");
    }
    return cleanSession;
  }

  listAgentMessages(sessionId: string, requestedBy: string): AgentMessage[] {
    const cleanSession = this.authorizeMessageHistory(sessionId, requestedBy);
    return this.messages
      .filter(
        (m) => m.senderSessionId === cleanSession || m.recipientSessionId === cleanSession
      )
      .sort(compareMessageOrder);
  }

  /** Latest page in chronological order, with an exclusive owner-scoped cursor. */
  listAgentMessagePage(sessionId: string, requestedBy: string, limit = 100, before?: string): {
    messages: AgentMessage[]; nextBefore: string | null;
  } {
    // Keep the original page path for small total histories (measured
    // 120 messages); batching has no material benefit at that scale.
    if (this.messages.length <= 256) {
      const history = this.listAgentMessages(sessionId, requestedBy);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ValidationError("message page limit must be between 1 and 100");
      let end = history.length;
      if (before !== undefined) {
        const cursor = requiredText("before", before, 128);
        end = history.findIndex(m => m.messageId === cursor);
        if (end < 0) throw new ValidationError("message cursor is not in this session history");
      }
      const start = Math.max(0, end - limit);
      const messages = history.slice(start, end).map(m => ({...m}));
      return {messages, nextBefore: start > 0 ? messages[0].messageId : null};
    }
    const cleanSession = this.authorizeMessageHistory(sessionId, requestedBy);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ValidationError("message page limit must be between 1 and 100");
    const belongs = (m: AgentMessage) => m.senderSessionId === cleanSession || m.recipientSessionId === cleanSession;
    // A cursor needs its first sorted occurrence. Filter the private session
    // references once rather than scanning all other sessions twice. This
    // call-local array contains exactly the same references as the old
    // filter, with no retained index or durable read path.
    const source = before === undefined ? this.messages : this.messages.filter(belongs);
    let cursorMessage: AgentMessage | undefined;
    let cursorIndex = -1;
    if (before !== undefined) {
      const cursor = requiredText("before", before, 128);
      // Match the first occurrence in the old stable, sorted history, even
      // for a restored snapshot with noncanonical or duplicate identifiers.
      for (let i = 0; i < source.length; i++) {
        const message = source[i];
        if (message.messageId === cursor &&
            (!cursorMessage || compareMessageOrder(message, cursorMessage) < 0)) {
          cursorMessage = message;
          cursorIndex = i;
        }
      }
      if (!cursorMessage) throw new ValidationError("message cursor is not in this session history");
    }
    // Keep only the latest limit+1 eligible messages. The additional item
    // proves that another older page exists. Stable batched sort preserves
    // the existing locale-sensitive order and source-order ties, without
    // retaining an index or an entire sorted history between calls.
    const cap = limit + 1;
    let candidates: AgentMessage[] = [];
    let minimum: AgentMessage | undefined;
    for (let i = 0; i < source.length; i++) {
      const message = source[i];
      if (before === undefined && !belongs(message)) continue;
      if (cursorMessage) {
        const order = compareMessageOrder(message, cursorMessage);
        if (order > 0 || (order === 0 && i >= cursorIndex)) continue;
      }
      // Do not discard equal values: a later source-order tie can outrank
      // the oldest retained one when selecting the latest page.
      if (minimum && compareMessageOrder(message, minimum) < 0) continue;
      candidates.push(message);
      if (candidates.length === 2 * cap) {
        candidates.sort(compareMessageOrder);
        candidates = candidates.slice(-cap);
        minimum = candidates[0];
      }
    }
    candidates.sort(compareMessageOrder);
    const hasMore = candidates.length > limit;
    const messages = candidates.slice(-limit).map(m => ({...m}));
    return { messages, nextBefore: hasMore ? messages[0].messageId : null };
  }

  requireWorkspaceRole(
    workspaceId: string,
    userId: string,
    allowed: ReadonlySet<WorkspaceRole>
  ): WorkspaceRole {
    if (!this.workspaces.has(workspaceId)) {
      throw new NotFoundError(`workspace '${workspaceId}' was not found`);
    }
    const role = this.workspaceMembers.get(workspaceId)?.get(userId);
    if (!role) {
      throw new AccessDeniedError("user is not a member of this workspace");
    }
    if (!allowed.has(role)) {
      throw new AccessDeniedError("workspace role does not allow this operation");
    }
    return role;
  }

  requireRoomRole(
    roomId: string,
    userId: string,
    allowed: ReadonlySet<RoomRole>
  ): RoomRole {
    if (!this.rooms.has(roomId)) {
      throw new NotFoundError(`room '${roomId}' was not found`);
    }
    const role = this.roomMembers.get(roomId)?.get(userId);
    if (!role) {
      throw new AccessDeniedError("user is not a member of this room");
    }
    if (!allowed.has(role)) {
      throw new AccessDeniedError("room role does not allow this operation");
    }
    return role;
  }
}
