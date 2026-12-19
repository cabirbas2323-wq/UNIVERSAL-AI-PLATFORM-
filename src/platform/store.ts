/** Persistent reference store for workspaces, rooms, sessions, and messages.
 *
 * The in-memory maps retain the existing domain behavior while SQLite provides
 * restart durability for platform records and private session/message state.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AccessDeniedError,
  AgentMessage,
  AgentSession,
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

export interface StoredPermissionGrant {
  grantId: string;
  roomId: string;
  principalType: string;
  principalId: string;
  resourceType: string;
  resourceId: string;
  operation: string;
  effect: string;
  grantedByUserId: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface StoredActionRecord {
  actionId: string;
  roomId: string;
  requestedByUserId: string;
  principalType: string;
  principalId: string;
  resourceType: string;
  resourceId: string;
  operation: string;
  idempotencyKey: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  evidenceRef: string | null;
  errorCode: string | null;
}

export interface StoredAuditEvent {
  eventId: string;
  roomId: string;
  actorUserId: string;
  eventType: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export class SqlitePlatformStore {
  private readonly workspaces = new Map<string, Workspace>();
  private readonly workspaceMembers = new Map<string, Map<string, WorkspaceRole>>();
  private readonly rooms = new Map<string, Room>();
  private readonly roomMembers = new Map<string, Map<string, RoomRole>>();
  private readonly sessions = new Map<string, AgentSession>();
  private readonly messages: AgentMessage[] = [];
  private readonly db: DatabaseSync | null;

  constructor(databasePath = process.env.UAP_DATABASE_PATH ?? "./data/platform.sqlite") {
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        workspace_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_user_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_members (
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        PRIMARY KEY (workspace_id, user_id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        owner_user_id TEXT NOT NULL,
        template_id TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS room_members (
        room_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        PRIMARY KEY (room_id, user_id),
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS agent_sessions (
        session_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        owner_user_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        messaging_enabled INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS agent_messages (
        message_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        sender_session_id TEXT NOT NULL,
        recipient_session_id TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS permission_grants (
        grant_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        principal_type TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        operation TEXT NOT NULL,
        effect TEXT NOT NULL,
        granted_by_user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_at TEXT,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS action_records (
        action_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        requested_by_user_id TEXT NOT NULL,
        principal_type TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        operation TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        evidence_ref TEXT,
        error_code TEXT,
        UNIQUE (room_id, idempotency_key),
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS audit_events (
        event_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        actor_user_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        details_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS audit_events_room_created
        ON audit_events (room_id, created_at, event_id);
    `);
    this.load();
  }

  private load(): void {
    if (!this.db) return;

    for (const row of this.db.prepare(
      "SELECT workspace_id, name, owner_user_id, created_at FROM workspaces"
    ).all() as Array<{ workspace_id: string; name: string; owner_user_id: string; created_at: string }>) {
      this.workspaces.set(row.workspace_id, {
        workspaceId: row.workspace_id,
        name: row.name,
        ownerUserId: row.owner_user_id,
        createdAt: row.created_at,
      });
      this.workspaceMembers.set(row.workspace_id, new Map());
    }
    for (const row of this.db.prepare(
      "SELECT workspace_id, user_id, role FROM workspace_members"
    ).all() as Array<{ workspace_id: string; user_id: string; role: WorkspaceRole }>) {
      this.workspaceMembers.get(row.workspace_id)?.set(row.user_id, row.role);
    }

    for (const row of this.db.prepare(
      "SELECT room_id, workspace_id, name, owner_user_id, template_id, created_at FROM rooms"
    ).all() as Array<{ room_id: string; workspace_id: string; name: string; owner_user_id: string; template_id: string | null; created_at: string }>) {
      this.rooms.set(row.room_id, {
        roomId: row.room_id,
        workspaceId: row.workspace_id,
        name: row.name,
        ownerUserId: row.owner_user_id,
        templateId: row.template_id,
        createdAt: row.created_at,
      });
      this.roomMembers.set(row.room_id, new Map());
    }
    for (const row of this.db.prepare(
      "SELECT room_id, user_id, role FROM room_members"
    ).all() as Array<{ room_id: string; user_id: string; role: RoomRole }>) {
      this.roomMembers.get(row.room_id)?.set(row.user_id, row.role);
    }

    for (const row of this.db.prepare(
      "SELECT session_id, room_id, owner_user_id, provider, label, status, messaging_enabled, created_at, updated_at FROM agent_sessions"
    ).all() as Array<{ session_id: string; room_id: string; owner_user_id: string; provider: string; label: string; status: SessionStatus; messaging_enabled: number; created_at: string; updated_at: string }>) {
      this.sessions.set(row.session_id, {
        sessionId: row.session_id,
        roomId: row.room_id,
        ownerUserId: row.owner_user_id,
        provider: row.provider,
        label: row.label,
        status: row.status,
        messagingEnabled: row.messaging_enabled === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    }

    for (const row of this.db.prepare(
      "SELECT message_id, room_id, sender_session_id, recipient_session_id, body, created_at FROM agent_messages"
    ).all() as Array<{ message_id: string; room_id: string; sender_session_id: string; recipient_session_id: string; body: string; created_at: string }>) {
      this.messages.push({
        messageId: row.message_id,
        roomId: row.room_id,
        senderSessionId: row.sender_session_id,
        recipientSessionId: row.recipient_session_id,
        body: row.body,
        createdAt: row.created_at,
      });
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
    this.withTransaction(() => {
      this.db?.prepare(
        "INSERT INTO workspaces (workspace_id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)"
      ).run(workspaceId, workspace.name, workspace.ownerUserId, workspace.createdAt);
      this.db?.prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)"
      ).run(workspaceId, cleanOwner, WorkspaceRole.OWNER);
    });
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
    this.db?.prepare(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role"
    ).run(cleanWs, cleanMember, role);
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
    this.withTransaction(() => {
      this.db?.prepare(
        "INSERT INTO rooms (room_id, workspace_id, name, owner_user_id, template_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(roomId, room.workspaceId, room.name, room.ownerUserId, room.templateId, room.createdAt);
      this.db?.prepare(
        "INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, ?)"
      ).run(roomId, cleanActor, RoomRole.OWNER);
    });
    this.rooms.set(roomId, room);
    this.roomMembers.set(roomId, new Map([[cleanActor, RoomRole.OWNER]]));
    return room;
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
    this.db?.prepare(
      "INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(room_id, user_id) DO UPDATE SET role = excluded.role"
    ).run(cleanRoom, cleanMember, role);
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
    this.db?.prepare(
      "INSERT INTO agent_sessions (session_id, room_id, owner_user_id, provider, label, status, messaging_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(sessionId, cleanRoom, cleanActor, cleanProvider, cleanLabel, session.status, 0, now, now);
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
    this.persistSession(updated);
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
    if (enabled && !ACTIVE_SESSION_STATES.has(current.status)) {
      throw new ConflictError("messaging can only be enabled for a ready or busy session");
    }
    const updated: AgentSession = {
      ...current,
      messagingEnabled: enabled,
      updatedAt: nowIso(),
    };
    this.persistSession(updated);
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
    this.db?.prepare(
      "INSERT INTO agent_messages (message_id, room_id, sender_session_id, recipient_session_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(message.messageId, message.roomId, message.senderSessionId, message.recipientSessionId, message.body, message.createdAt);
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

  listPermissionGrants(): StoredPermissionGrant[] {
    if (!this.db) return [];
    return this.db.prepare(`
      SELECT grant_id AS grantId, room_id AS roomId,
        principal_type AS principalType, principal_id AS principalId,
        resource_type AS resourceType, resource_id AS resourceId,
        operation, effect, granted_by_user_id AS grantedByUserId,
        created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt
      FROM permission_grants ORDER BY created_at, grant_id
    `).all() as StoredPermissionGrant[];
  }

  savePermissionGrant(grant: StoredPermissionGrant): void {
    this.db?.prepare(`
      INSERT INTO permission_grants (
        grant_id, room_id, principal_type, principal_id, resource_type,
        resource_id, operation, effect, granted_by_user_id, created_at,
        expires_at, revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      grant.grantId,
      grant.roomId,
      grant.principalType,
      grant.principalId,
      grant.resourceType,
      grant.resourceId,
      grant.operation,
      grant.effect,
      grant.grantedByUserId,
      grant.createdAt,
      grant.expiresAt,
      grant.revokedAt
    );
  }

  updatePermissionGrantRevocation(grantId: string, revokedAt: string): void {
    this.db?.prepare(
      "UPDATE permission_grants SET revoked_at = ? WHERE grant_id = ?"
    ).run(revokedAt, grantId);
  }

  listActionRecords(): StoredActionRecord[] {
    if (!this.db) return [];
    return this.db.prepare(`
      SELECT action_id AS actionId, room_id AS roomId,
        requested_by_user_id AS requestedByUserId,
        principal_type AS principalType, principal_id AS principalId,
        resource_type AS resourceType, resource_id AS resourceId,
        operation, idempotency_key AS idempotencyKey, status,
        created_at AS createdAt, updated_at AS updatedAt,
        evidence_ref AS evidenceRef, error_code AS errorCode
      FROM action_records ORDER BY created_at, action_id
    `).all() as StoredActionRecord[];
  }

  saveActionRecord(action: StoredActionRecord): void {
    this.db?.prepare(`
      INSERT INTO action_records (
        action_id, room_id, requested_by_user_id, principal_type,
        principal_id, resource_type, resource_id, operation,
        idempotency_key, status, created_at, updated_at, evidence_ref, error_code
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      action.actionId,
      action.roomId,
      action.requestedByUserId,
      action.principalType,
      action.principalId,
      action.resourceType,
      action.resourceId,
      action.operation,
      action.idempotencyKey,
      action.status,
      action.createdAt,
      action.updatedAt,
      action.evidenceRef,
      action.errorCode
    );
  }

  updateActionRecord(action: StoredActionRecord): void {
    this.db?.prepare(`
      UPDATE action_records
      SET status = ?, updated_at = ?, evidence_ref = ?, error_code = ?
      WHERE action_id = ?
    `).run(action.status, action.updatedAt, action.evidenceRef, action.errorCode, action.actionId);
  }

  listAuditEvents(): StoredAuditEvent[] {
    if (!this.db) return [];
    return (this.db.prepare(`
      SELECT event_id AS eventId, room_id AS roomId,
        actor_user_id AS actorUserId, event_type AS eventType,
        details_json AS detailsJson, created_at AS createdAt
      FROM audit_events ORDER BY created_at, event_id
    `).all() as Array<Omit<StoredAuditEvent, "details"> & { detailsJson: string }>)
      .map(({ detailsJson, ...event }) => ({
        ...event,
        details: JSON.parse(detailsJson) as Record<string, unknown>,
      }));
  }

  saveAuditEvent(event: StoredAuditEvent): void {
    this.db?.prepare(`
      INSERT INTO audit_events (
        event_id, room_id, actor_user_id, event_type, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      event.eventId,
      event.roomId,
      event.actorUserId,
      event.eventType,
      JSON.stringify(event.details),
      event.createdAt
    );
  }

  withTransaction<T>(operation: () => T): T {
    if (!this.db) return operation();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private persistSession(session: AgentSession): void {
    this.db?.prepare(
      `UPDATE agent_sessions
       SET status = ?, messaging_enabled = ?, updated_at = ?
       WHERE session_id = ?`
    ).run(session.status, session.messagingEnabled ? 1 : 0, session.updatedAt, session.sessionId);
  }

  close(): void {
    this.db?.close();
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

/** Backward-compatible name for existing integrations. */
export { SqlitePlatformStore as InMemoryPlatformStore };
