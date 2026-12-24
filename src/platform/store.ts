/** In-memory store for tests and explicitly disposable development mode.
 *
 * SQLitePlatformStore wraps these domain rules with durable persistence.
 */

import { randomUUID } from "node:crypto";
import {
  AccessDeniedError,
  AgentMessage,
  AgentSession,
  RoomArtifact,
  RoomTask,
  RoomTaskStatus,
  ConflictError,
  InvalidTransitionError,
  NotFoundError,
  Room,
  RoomRole,
  SessionStatus,
  ValidationError,
  Workspace,
  WorkspaceRole,
} from "./models.js";

export interface RoomCreationInput {
  workspaceId: string;
  actorUserId: string;
  name: string;
  options?: { templateId?: string | null; roomId?: string };
}

export interface PlatformStoreSnapshot {
  workspaces: Workspace[];
  workspaceMembers: Array<{ workspaceId: string; userId: string; role: WorkspaceRole }>;
  rooms: Room[];
  roomMembers: Array<{ roomId: string; userId: string; role: RoomRole }>;
  sessions: AgentSession[];
  messages: AgentMessage[];
  tasks?: RoomTask[];
  artifacts?: RoomArtifact[];
}

const PROVIDER_RE = /^[a-z][a-z0-9_-]{0,63}$/;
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

export class InMemoryPlatformStore {
  private readonly workspaces = new Map<string, Workspace>();
  private readonly workspaceMembers = new Map<string, Map<string, WorkspaceRole>>();
  private readonly rooms = new Map<string, Room>();
  private readonly roomMembers = new Map<string, Map<string, RoomRole>>();
  private readonly sessions = new Map<string, AgentSession>();
  private readonly messages: AgentMessage[] = [];
  private readonly tasks = new Map<string, RoomTask>();
  private readonly artifacts = new Map<string, RoomArtifact>();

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
      tasks: Array.from(this.tasks.values()).map((item) => ({ ...item })),
      artifacts: Array.from(this.artifacts.values()).map((item) => ({ ...item })),
    };
  }

  restoreSnapshot(snapshot: PlatformStoreSnapshot): void {
    this.workspaces.clear();
    this.workspaceMembers.clear();
    this.rooms.clear();
    this.roomMembers.clear();
    this.sessions.clear();
    this.messages.splice(0, this.messages.length);
    this.tasks.clear();
    this.artifacts.clear();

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
    for (const item of snapshot.roomMembers) {
      const members = this.roomMembers.get(item.roomId) ?? new Map();
      members.set(item.userId, item.role);
      this.roomMembers.set(item.roomId, members);
    }
    for (const item of snapshot.sessions) {
      this.sessions.set(item.sessionId, { ...item });
    }
    this.messages.push(...snapshot.messages.map((item) => ({ ...item })));
    for (const item of snapshot.tasks ?? []) this.tasks.set(item.taskId, { ...item });
    for (const item of snapshot.artifacts ?? []) this.artifacts.set(item.artifactId, { ...item });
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
    this.workspaceMembers.get(cleanWs)!.set(cleanMember, role);
  }

  createRoom(
    workspaceId: string,
    actorUserId: string,
    name: string,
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
    this.roomMembers.get(cleanRoom)!.set(cleanMember, role);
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
    // Starting new work needs a current writer role; finishing or stopping does not.
    if (status === SessionStatus.CONNECTING || status === SessionStatus.BUSY) {
      this.requireRoomRole(current.roomId, cleanActor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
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
    return updated;
  }

  setAgentMessaging(
    sessionId: string,
    actorUserId: string,
    enabled: boolean
  ): AgentSession {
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
    if (enabled) this.requireSessionWriter(cleanSession, cleanActor);
    if (enabled && !ACTIVE_SESSION_STATES.has(current.status)) {
      throw new ConflictError("messaging can only be enabled for a ready or busy session");
    }
    const updated: AgentSession = {
      ...current,
      messagingEnabled: enabled,
      updatedAt: nowIso(),
    };
    this.sessions.set(cleanSession, updated);
    return updated;
  }

  sendAgentMessage(
    senderSessionId: string,
    recipientSessionId: string,
    actorUserId: string,
    body: string
  ): AgentMessage {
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
    this.requireSessionWriter(cleanSenderId, cleanActor);
    if (sender.roomId !== recipient.roomId) {
      throw new AccessDeniedError("agents may only message sessions in the same room");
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
    const message: AgentMessage = {
      messageId: newId("msg"),
      roomId: sender.roomId,
      senderSessionId: cleanSenderId,
      recipientSessionId: cleanRecipientId,
      body: cleanBody,
      createdAt: nowIso(),
    };
    this.messages.push(message);
    return message;
  }

  listAgentMessages(sessionId: string, requestedBy: string): AgentMessage[] {
    const cleanSession = requiredText("session_id", sessionId, 128);
    const cleanUser = requiredText("requested_by", requestedBy, 128);
    const session = this.sessions.get(cleanSession);
    if (!session) {
      throw new NotFoundError(`agent session '${cleanSession}' was not found`);
    }
    if (session.ownerUserId !== cleanUser) {
      throw new AccessDeniedError("message history is private to the session owner");
    }
    return this.messages
      .filter(
        (m) => m.senderSessionId === cleanSession || m.recipientSessionId === cleanSession
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.messageId.localeCompare(b.messageId));
  }

  createRoomTask(
    roomId: string,
    actorUserId: string,
    title: string,
    options?: { description?: string; assignedSessionId?: string | null }
  ): RoomTask {
    const cleanRoomId = requiredText("room_id", roomId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const cleanTitle = requiredText("title", title, 160);
    const description = options?.description ?? "";
    if (typeof description !== "string" || description.length > 4000) {
      throw new ValidationError("description must be text up to 4000 characters");
    }
    this.requireRoomRole(cleanRoomId, cleanActor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    const assignedSessionId = options?.assignedSessionId ?? null;
    if (assignedSessionId !== null) {
      const session = this.sessions.get(requiredText("assigned_session_id", assignedSessionId, 128));
      if (!session || session.roomId !== cleanRoomId) {
        throw new ValidationError("assigned session must belong to the same room");
      }
    }
    const now = new Date().toISOString();
    const task: RoomTask = {
      taskId: "task_" + randomUUID().replaceAll("-", ""),
      roomId: cleanRoomId,
      title: cleanTitle,
      description: description.trim(),
      status: RoomTaskStatus.TODO,
      assignedSessionId,
      createdByUserId: cleanActor,
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(task.taskId, task);
    return { ...task };
  }

  listRoomTasks(roomId: string, requestedBy: string): RoomTask[] {
    const cleanRoomId = requiredText("room_id", roomId, 128);
    this.requireRoomRole(
      cleanRoomId,
      requiredText("requested_by", requestedBy, 128),
      new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER])
    );
    return Array.from(this.tasks.values())
      .filter((task) => task.roomId === cleanRoomId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.taskId.localeCompare(b.taskId))
      .map((task) => ({ ...task }));
  }

  updateRoomTask(
    roomId: string,
    taskId: string,
    actorUserId: string,
    changes: { status?: RoomTaskStatus; assignedSessionId?: string | null }
  ): RoomTask {
    const cleanRoomId = requiredText("room_id", roomId, 128);
    const cleanTaskId = requiredText("task_id", taskId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    this.requireRoomRole(cleanRoomId, cleanActor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    const current = this.tasks.get(cleanTaskId);
    if (!current || current.roomId !== cleanRoomId) throw new NotFoundError("room task was not found");
    if (changes.status !== undefined && !Object.values(RoomTaskStatus).includes(changes.status)) {
      throw new ValidationError("unsupported room task status");
    }
    let assignedSessionId = current.assignedSessionId;
    if (changes.assignedSessionId !== undefined) {
      assignedSessionId = changes.assignedSessionId === null
        ? null
        : requiredText("assigned_session_id", changes.assignedSessionId, 128);
      if (assignedSessionId !== null) {
        const session = this.sessions.get(assignedSessionId);
        if (!session || session.roomId !== cleanRoomId) {
          throw new ValidationError("assigned session must belong to the same room");
        }
      }
    }
    const updated: RoomTask = {
      ...current,
      status: changes.status ?? current.status,
      assignedSessionId,
      updatedAt: new Date().toISOString(),
    };
    this.tasks.set(cleanTaskId, updated);
    return { ...updated };
  }

  createRoomArtifact(
    roomId: string,
    actorUserId: string,
    title: string,
    content: string,
    taskId?: string | null
  ): RoomArtifact {
    const cleanRoomId = requiredText("room_id", roomId, 128);
    const cleanActor = requiredText("actor_user_id", actorUserId, 128);
    const cleanTitle = requiredText("title", title, 160);
    if (typeof content !== "string" || !content.trim() || content.length > 65536) {
      throw new ValidationError("artifact content must be non-empty text up to 65536 characters");
    }
    this.requireRoomRole(cleanRoomId, cleanActor, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
    const cleanTaskId = taskId == null ? null : requiredText("task_id", taskId, 128);
    if (cleanTaskId !== null) {
      const task = this.tasks.get(cleanTaskId);
      if (!task || task.roomId !== cleanRoomId) {
        throw new ValidationError("linked task must belong to the same room");
      }
    }
    const artifact: RoomArtifact = {
      artifactId: "artifact_" + randomUUID().replaceAll("-", ""),
      roomId: cleanRoomId,
      taskId: cleanTaskId,
      title: cleanTitle,
      content,
      contentType: "text/plain",
      createdByUserId: cleanActor,
      createdAt: new Date().toISOString(),
    };
    this.artifacts.set(artifact.artifactId, artifact);
    return { ...artifact };
  }

  listRoomArtifacts(roomId: string, requestedBy: string): RoomArtifact[] {
    const cleanRoomId = requiredText("room_id", roomId, 128);
    this.requireRoomRole(
      cleanRoomId,
      requiredText("requested_by", requestedBy, 128),
      new Set([RoomRole.OWNER, RoomRole.EDITOR, RoomRole.VIEWER])
    );
    return Array.from(this.artifacts.values())
      .filter((artifact) => artifact.roomId === cleanRoomId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.artifactId.localeCompare(b.artifactId))
      .map((artifact) => ({ ...artifact }));
  }

  /** The session owner must still be an owner or editor of its room. */
  requireSessionWriter(sessionId: string, userId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new NotFoundError(`agent session '${sessionId}' was not found`);
    }
    this.requireRoomRole(session.roomId, userId, new Set([RoomRole.OWNER, RoomRole.EDITOR]));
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
