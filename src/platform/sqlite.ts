/**
 * SQLite persistence for the platform's current domain stores.
 *
 * This adapter keeps the existing validation and authorization rules in the
 * in-memory domain classes and commits their snapshots to normalized SQLite
 * tables inside a transaction. It is a deliberate migration bridge: replace
 * snapshot writes with focused repositories before high-write production use.
 */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RoomRole, SessionStatus, WorkspaceRole } from "./models.js";
import type {
  AgentMessage,
  AgentSession,
  Room,
  RoomArtifact,
  RoomTask,
  RoomTaskStatus,
  Workspace,
} from "./models.js";
import { InMemoryPlatformStore } from "./store.js";
import type { PlatformStoreSnapshot, RoomCreationInput } from "./store.js";
import { ActionPolicy, ActionStatus, PermissionEffect, PrincipalType } from "./security.js";
import type {
  ActionPermissionGrant,
  ActionPolicySnapshot,
  ActionRecord,
  AuditEvent,
} from "./security.js";

type SqlRow = Record<string, unknown>;

export interface PersistedMcpServerConfig {
  readonly serverId: string;
  readonly roomId: string;
  readonly registeredByUserId: string;
  readonly name: string;
  readonly command: string;
  readonly args: string[];
  readonly workingDirectory: string | null;
  readonly envKeys: string[];
  readonly createdAt: string;
}

function queryRows<T extends object>(database: DatabaseSync, sql: string): T[] {
  return database.prepare(sql).all() as T[];
}

function withTransaction<T>(database: DatabaseSync, operation: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // Keep the original database error.
    }
    throw error;
  }
}

function createSchema(database: DatabaseSync): void {
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspaces (
      workspace_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_members (
      workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
      PRIMARY KEY (workspace_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS rooms (
      room_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      template_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_members (
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
      PRIMARY KEY (room_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS agent_sessions (
      session_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('created', 'connecting', 'ready', 'busy', 'failed', 'stopped')),
      messaging_enabled INTEGER NOT NULL CHECK (messaging_enabled IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_messages (
      message_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      sender_session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
      recipient_session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_tasks (
      task_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('todo', 'in_progress', 'blocked', 'completed', 'cancelled')),
      assigned_session_id TEXT REFERENCES agent_sessions(session_id) ON DELETE SET NULL,
      created_by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_artifacts (
      artifact_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      task_id TEXT REFERENCES room_tasks(task_id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      content_type TEXT NOT NULL CHECK (content_type = 'text/plain'),
      created_by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_server_configs (
      server_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      registered_by_user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      args_json TEXT NOT NULL,
      working_directory TEXT,
      env_keys_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_server_configs_room ON mcp_server_configs(room_id, created_at);

    CREATE TABLE IF NOT EXISTS permission_grants (
      grant_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'session')),
      principal_id TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
      granted_by_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS action_records (
      action_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      requested_by_user_id TEXT NOT NULL,
      principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'session')),
      principal_id TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'unverified', 'cancelled', 'denied')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      evidence_ref TEXT,
      error_code TEXT,
      UNIQUE (room_id, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      event_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      actor_user_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      details_json TEXT NOT NULL CHECK (json_valid(details_json)),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rooms_workspace ON rooms(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_room ON agent_sessions(room_id);
    CREATE INDEX IF NOT EXISTS idx_messages_sender ON agent_messages(sender_session_id);
    CREATE INDEX IF NOT EXISTS idx_messages_recipient ON agent_messages(recipient_session_id);
    CREATE INDEX IF NOT EXISTS idx_room_tasks_room ON room_tasks(room_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_room_artifacts_room ON room_artifacts(room_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_grants_scope ON permission_grants(room_id, principal_type, principal_id);
    CREATE INDEX IF NOT EXISTS idx_actions_scope ON action_records(room_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_audit_room_time ON audit_events(room_id, created_at);

    INSERT OR IGNORE INTO schema_migrations(version, applied_at)
    VALUES (1, datetime('now'));
    INSERT OR IGNORE INTO schema_migrations(version, applied_at)
    VALUES (2, datetime('now'));
    INSERT OR IGNORE INTO schema_migrations(version, applied_at)
    VALUES (3, datetime('now'));
  `);
}

function readPlatformSnapshot(database: DatabaseSync): PlatformStoreSnapshot {
  const workspaces = queryRows<{
    workspace_id: string; name: string; owner_user_id: string; created_at: string;
  }>(database, "SELECT workspace_id, name, owner_user_id, created_at FROM workspaces")
    .map((row): Workspace => ({
      workspaceId: row.workspace_id,
      name: row.name,
      ownerUserId: row.owner_user_id,
      createdAt: row.created_at,
    }));

  const workspaceMembers = queryRows<{
    workspace_id: string; user_id: string; role: WorkspaceRole;
  }>(database, "SELECT workspace_id, user_id, role FROM workspace_members")
    .map((row) => ({
      workspaceId: row.workspace_id,
      userId: row.user_id,
      role: row.role,
    }));

  const rooms = queryRows<{
    room_id: string; workspace_id: string; name: string; owner_user_id: string;
    template_id: string | null; created_at: string;
  }>(database, "SELECT room_id, workspace_id, name, owner_user_id, template_id, created_at FROM rooms")
    .map((row): Room => ({
      roomId: row.room_id,
      workspaceId: row.workspace_id,
      name: row.name,
      ownerUserId: row.owner_user_id,
      templateId: row.template_id,
      createdAt: row.created_at,
    }));

  const roomMembers = queryRows<{
    room_id: string; user_id: string; role: RoomRole;
  }>(database, "SELECT room_id, user_id, role FROM room_members")
    .map((row) => ({
      roomId: row.room_id,
      userId: row.user_id,
      role: row.role,
    }));

  const sessions = queryRows<{
    session_id: string; room_id: string; owner_user_id: string; provider: string;
    label: string; status: SessionStatus; messaging_enabled: number;
    created_at: string; updated_at: string;
  }>(database, "SELECT * FROM agent_sessions")
    .map((row): AgentSession => ({
      sessionId: row.session_id,
      roomId: row.room_id,
      ownerUserId: row.owner_user_id,
      provider: row.provider,
      label: row.label,
      status: row.status,
      messagingEnabled: row.messaging_enabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

  const messages = queryRows<{
    message_id: string; room_id: string; sender_session_id: string;
    recipient_session_id: string; body: string; created_at: string;
  }>(database, "SELECT * FROM agent_messages")
    .map((row): AgentMessage => ({
      messageId: row.message_id,
      roomId: row.room_id,
      senderSessionId: row.sender_session_id,
      recipientSessionId: row.recipient_session_id,
      body: row.body,
      createdAt: row.created_at,
    }));

  const tasks = queryRows<{
    task_id: string; room_id: string; title: string; description: string; status: RoomTaskStatus;
    assigned_session_id: string | null; created_by_user_id: string; created_at: string; updated_at: string;
  }>(database, "SELECT * FROM room_tasks")
    .map((row): RoomTask => ({
      taskId: row.task_id,
      roomId: row.room_id,
      title: row.title,
      description: row.description,
      status: row.status,
      assignedSessionId: row.assigned_session_id,
      createdByUserId: row.created_by_user_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

  const artifacts = queryRows<{
    artifact_id: string; room_id: string; task_id: string | null; title: string;
    content: string; content_type: "text/plain"; created_by_user_id: string; created_at: string;
  }>(database, "SELECT * FROM room_artifacts")
    .map((row): RoomArtifact => ({
      artifactId: row.artifact_id,
      roomId: row.room_id,
      taskId: row.task_id,
      title: row.title,
      content: row.content,
      contentType: row.content_type,
      createdByUserId: row.created_by_user_id,
      createdAt: row.created_at,
    }));

  return { workspaces, workspaceMembers, rooms, roomMembers, sessions, messages, tasks, artifacts };
}

function persistPlatformSnapshot(database: DatabaseSync, snapshot: PlatformStoreSnapshot): void {
  withTransaction(database, () => {


    const workspace = database.prepare(
      "INSERT INTO workspaces(workspace_id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET name=excluded.name, owner_user_id=excluded.owner_user_id, created_at=excluded.created_at"
    );
    for (const item of snapshot.workspaces) {
      workspace.run(item.workspaceId, item.name, item.ownerUserId, item.createdAt);
    }

    const workspaceMember = database.prepare(
      "INSERT INTO workspace_members(workspace_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(workspace_id, user_id) DO UPDATE SET role=excluded.role"
    );
    for (const item of snapshot.workspaceMembers) {
      workspaceMember.run(item.workspaceId, item.userId, item.role);
    }

    const room = database.prepare(
      "INSERT INTO rooms(room_id, workspace_id, name, owner_user_id, template_id, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(room_id) DO UPDATE SET workspace_id=excluded.workspace_id, name=excluded.name, owner_user_id=excluded.owner_user_id, template_id=excluded.template_id, created_at=excluded.created_at"
    );
    for (const item of snapshot.rooms) {
      room.run(item.roomId, item.workspaceId, item.name, item.ownerUserId, item.templateId, item.createdAt);
    }

    const roomMember = database.prepare(
      "INSERT INTO room_members(room_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(room_id, user_id) DO UPDATE SET role=excluded.role"
    );
    for (const item of snapshot.roomMembers) {
      roomMember.run(item.roomId, item.userId, item.role);
    }

    const session = database.prepare(
      "INSERT INTO agent_sessions(session_id, room_id, owner_user_id, provider, label, status, messaging_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET room_id=excluded.room_id, owner_user_id=excluded.owner_user_id, provider=excluded.provider, label=excluded.label, status=excluded.status, messaging_enabled=excluded.messaging_enabled, updated_at=excluded.updated_at"
    );
    for (const item of snapshot.sessions) {
      session.run(
        item.sessionId, item.roomId, item.ownerUserId, item.provider, item.label,
        item.status, item.messagingEnabled ? 1 : 0, item.createdAt, item.updatedAt
      );
    }

    const message = database.prepare(
      "INSERT INTO agent_messages(message_id, room_id, sender_session_id, recipient_session_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO UPDATE SET body=excluded.body"
    );
    for (const item of snapshot.messages) {
      message.run(
        item.messageId, item.roomId, item.senderSessionId, item.recipientSessionId,
        item.body, item.createdAt
      );
    }

    const task = database.prepare(
      "INSERT INTO room_tasks(task_id, room_id, title, description, status, assigned_session_id, created_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET room_id=excluded.room_id, title=excluded.title, description=excluded.description, status=excluded.status, assigned_session_id=excluded.assigned_session_id, updated_at=excluded.updated_at"
    );
    for (const item of snapshot.tasks ?? []) {
      task.run(
        item.taskId, item.roomId, item.title, item.description, item.status,
        item.assignedSessionId, item.createdByUserId, item.createdAt, item.updatedAt
      );
    }

    const artifact = database.prepare(
      "INSERT INTO room_artifacts(artifact_id, room_id, task_id, title, content, content_type, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(artifact_id) DO UPDATE SET room_id=excluded.room_id, task_id=excluded.task_id, title=excluded.title, content=excluded.content"
    );
    for (const item of snapshot.artifacts ?? []) {
      artifact.run(
        item.artifactId, item.roomId, item.taskId, item.title, item.content,
        item.contentType, item.createdByUserId, item.createdAt
      );
    }
  });
}

function readActionPolicySnapshot(database: DatabaseSync): ActionPolicySnapshot {
  const grants = queryRows<{
    grant_id: string; room_id: string; principal_type: PrincipalType; principal_id: string;
    resource_type: string; resource_id: string; operation: string; effect: PermissionEffect;
    granted_by_user_id: string; created_at: string; expires_at: string | null; revoked_at: string | null;
  }>(database, "SELECT * FROM permission_grants")
    .map((row): ActionPermissionGrant => ({
      grantId: row.grant_id,
      roomId: row.room_id,
      principalType: row.principal_type,
      principalId: row.principal_id,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      operation: row.operation,
      effect: row.effect,
      grantedByUserId: row.granted_by_user_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
    }));

  const actions = queryRows<{
    action_id: string; room_id: string; requested_by_user_id: string;
    principal_type: PrincipalType; principal_id: string; resource_type: string;
    resource_id: string; operation: string; idempotency_key: string;
    status: ActionStatus; created_at: string; updated_at: string;
    evidence_ref: string | null; error_code: string | null;
  }>(database, "SELECT * FROM action_records")
    .map((row): ActionRecord => ({
      actionId: row.action_id,
      roomId: row.room_id,
      requestedByUserId: row.requested_by_user_id,
      principalType: row.principal_type,
      principalId: row.principal_id,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      operation: row.operation,
      idempotencyKey: row.idempotency_key,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      evidenceRef: row.evidence_ref,
      errorCode: row.error_code,
    }));

  const auditEvents = queryRows<{
    event_id: string; room_id: string; actor_user_id: string; event_type: string;
    details_json: string; created_at: string;
  }>(database, "SELECT * FROM audit_events")
    .map((row): AuditEvent => ({
      eventId: row.event_id,
      roomId: row.room_id,
      actorUserId: row.actor_user_id,
      eventType: row.event_type,
      details: JSON.parse(row.details_json) as Record<string, unknown>,
      createdAt: row.created_at,
    }));

  return { grants, actions, auditEvents };
}

function persistActionPolicySnapshot(database: DatabaseSync, snapshot: ActionPolicySnapshot): void {
  withTransaction(database, () => {
    // These domain collections have no delete operation yet. Upserts preserve
    // existing records while applying revocations and terminal action states.

    const grant = database.prepare(
      "INSERT INTO permission_grants(grant_id, room_id, principal_type, principal_id, resource_type, resource_id, operation, effect, granted_by_user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(grant_id) DO UPDATE SET revoked_at=excluded.revoked_at, expires_at=excluded.expires_at"
    );
    for (const item of snapshot.grants) {
      grant.run(
        item.grantId, item.roomId, item.principalType, item.principalId,
        item.resourceType, item.resourceId, item.operation, item.effect,
        item.grantedByUserId, item.createdAt, item.expiresAt, item.revokedAt
      );
    }

    const action = database.prepare(
      "INSERT INTO action_records(action_id, room_id, requested_by_user_id, principal_type, principal_id, resource_type, resource_id, operation, idempotency_key, status, created_at, updated_at, evidence_ref, error_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(action_id) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at, evidence_ref=excluded.evidence_ref, error_code=excluded.error_code"
    );
    for (const item of snapshot.actions) {
      action.run(
        item.actionId, item.roomId, item.requestedByUserId, item.principalType,
        item.principalId, item.resourceType, item.resourceId, item.operation,
        item.idempotencyKey, item.status, item.createdAt, item.updatedAt,
        item.evidenceRef, item.errorCode
      );
    }

    const audit = database.prepare(
      "INSERT OR IGNORE INTO audit_events(event_id, room_id, actor_user_id, event_type, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const item of snapshot.auditEvents) {
      audit.run(
        item.eventId, item.roomId, item.actorUserId, item.eventType,
        JSON.stringify(item.details), item.createdAt
      );
    }
  });
}

export class SQLitePlatformStore extends InMemoryPlatformStore {
  public readonly database: DatabaseSync;

  constructor(databasePath = "./data/universal-ai-platform.sqlite") {
    super();
    const resolvedPath = databasePath === ":memory:" ? databasePath : resolve(databasePath);
    if (resolvedPath !== ":memory:") {
      mkdirSync(dirname(resolvedPath), { recursive: true });
    }
    this.database = new DatabaseSync(resolvedPath);
    createSchema(this.database);

    const snapshot = readPlatformSnapshot(this.database);
    this.restoreSnapshot(snapshot);

    // A process restart cannot prove that an old provider process is still alive.
    // Mark formerly active sessions failed instead of presenting stale READY state.
    const previous = this.exportSnapshot();
    const now = new Date().toISOString();
    const recovered: PlatformStoreSnapshot = {
      ...previous,
      sessions: previous.sessions.map((item) =>
        item.status === SessionStatus.CONNECTING ||
        item.status === SessionStatus.READY ||
        item.status === SessionStatus.BUSY
          ? {
              ...item,
              status: SessionStatus.FAILED,
              messagingEnabled: false,
              updatedAt: now,
            }
          : item
      ),
    };
    this.restoreSnapshot(recovered);
    persistPlatformSnapshot(this.database, recovered);
  }

  listMcpServerConfigs(roomId: string): PersistedMcpServerConfig[] {
    const rows = queryRows<{
      server_id: string;
      room_id: string;
      registered_by_user_id: string;
      name: string;
      command: string;
      args_json: string;
      working_directory: string | null;
      env_keys_json: string;
      created_at: string;
    }>(this.database, "SELECT server_id, room_id, registered_by_user_id, name, command, args_json, working_directory, env_keys_json, created_at FROM mcp_server_configs WHERE room_id = ? ORDER BY created_at, server_id").map((row) => ({
      serverId: row.server_id,
      roomId: row.room_id,
      registeredByUserId: row.registered_by_user_id,
      name: row.name,
      command: row.command,
      args: JSON.parse(row.args_json) as string[],
      workingDirectory: row.working_directory,
      envKeys: JSON.parse(row.env_keys_json) as string[],
      createdAt: row.created_at,
    }));
    return rows;
  }

  getMcpServerConfig(roomId: string, serverId: string): PersistedMcpServerConfig | undefined {
    return this.listMcpServerConfigs(roomId).find((item) => item.serverId === serverId);
  }

  countMcpServerConfigs(): number {
    const row = this.database.prepare("SELECT COUNT(*) AS count FROM mcp_server_configs").get() as { count: number | bigint };
    return Number(row.count);
  }

  saveMcpServerConfig(config: PersistedMcpServerConfig): void {
    this.database.prepare(
      "INSERT INTO mcp_server_configs (server_id, room_id, registered_by_user_id, name, command, args_json, working_directory, env_keys_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      config.serverId,
      config.roomId,
      config.registeredByUserId,
      config.name,
      config.command,
      JSON.stringify(config.args),
      config.workingDirectory,
      JSON.stringify(config.envKeys),
      config.createdAt
    );
  }

  deleteMcpServerConfig(roomId: string, serverId: string): boolean {
    const result = this.database.prepare(
      "DELETE FROM mcp_server_configs WHERE room_id = ? AND server_id = ?"
    ).run(roomId, serverId);
    return Number(result.changes) > 0;
  }

  close(): void {
    if (this.database.isOpen) {
      this.database.close();
    }
  }

  private commitMutation<T>(operation: () => T): T {
    const before = this.exportSnapshot();
    try {
      const result = operation();
      persistPlatformSnapshot(this.database, this.exportSnapshot());
      return result;
    } catch (error) {
      this.restoreSnapshot(before);
      throw error;
    }
  }

  override createWorkspace(
    name: string,
    ownerUserId: string,
    options?: { workspaceId?: string }
  ): Workspace {
    return this.commitMutation(() => super.createWorkspace(name, ownerUserId, options));
  }

  override addWorkspaceMember(
    workspaceId: string,
    actorUserId: string,
    memberUserId: string,
    role: WorkspaceRole
  ): void {
    this.commitMutation(() => super.addWorkspaceMember(workspaceId, actorUserId, memberUserId, role));
  }

  override createRoom(
    workspaceId: string,
    actorUserId: string,
    name: string,
    options?: { templateId?: string | null; roomId?: string }
  ): Room {
    return this.commitMutation(() => super.createRoom(workspaceId, actorUserId, name, options));
  }

  override createRooms(inputs: RoomCreationInput[]): Room[] {
    return this.commitMutation(() =>
      inputs.map((input) =>
        super.createRoom(input.workspaceId, input.actorUserId, input.name, input.options)
      )
    );
  }

  override addRoomMember(
    roomId: string,
    actorUserId: string,
    memberUserId: string,
    role: RoomRole
  ): void {
    this.commitMutation(() => super.addRoomMember(roomId, actorUserId, memberUserId, role));
  }

  override createAgentSession(
    roomId: string,
    actorUserId: string,
    provider: string,
    label: string,
    options?: { sessionId?: string }
  ): AgentSession {
    return this.commitMutation(() =>
      super.createAgentSession(roomId, actorUserId, provider, label, options)
    );
  }

  override updateAgentSessionStatus(
    sessionId: string,
    actorUserId: string,
    status: SessionStatus
  ): AgentSession {
    return this.commitMutation(() =>
      super.updateAgentSessionStatus(sessionId, actorUserId, status)
    );
  }

  override setAgentMessaging(
    sessionId: string,
    actorUserId: string,
    enabled: boolean
  ): AgentSession {
    return this.commitMutation(() =>
      super.setAgentMessaging(sessionId, actorUserId, enabled)
    );
  }

  override sendAgentMessage(
    senderSessionId: string,
    recipientSessionId: string,
    actorUserId: string,
    body: string
  ): AgentMessage {
    return this.commitMutation(() =>
      super.sendAgentMessage(senderSessionId, recipientSessionId, actorUserId, body)
    );
  }

  override createRoomTask(
    roomId: string,
    actorUserId: string,
    title: string,
    options?: { description?: string; assignedSessionId?: string | null }
  ): RoomTask {
    return this.commitMutation(() => super.createRoomTask(roomId, actorUserId, title, options));
  }

  override updateRoomTask(
    roomId: string,
    taskId: string,
    actorUserId: string,
    changes: { status?: RoomTaskStatus; assignedSessionId?: string | null }
  ): RoomTask {
    return this.commitMutation(() => super.updateRoomTask(roomId, taskId, actorUserId, changes));
  }

  override createRoomArtifact(
    roomId: string,
    actorUserId: string,
    title: string,
    content: string,
    taskId?: string | null
  ): RoomArtifact {
    return this.commitMutation(() =>
      super.createRoomArtifact(roomId, actorUserId, title, content, taskId)
    );
  }
}

export class SQLiteActionPolicy extends ActionPolicy {
  constructor(store: InMemoryPlatformStore, private readonly database: DatabaseSync) {
    super(store);
    this.restoreSnapshot(readActionPolicySnapshot(database));
  }

  private commitMutation<T>(operation: () => T): T {
    const before = this.exportSnapshot();
    try {
      const result = operation();
      persistActionPolicySnapshot(this.database, this.exportSnapshot());
      return result;
    } catch (error) {
      this.restoreSnapshot(before);
      throw error;
    }
  }

  override grantActionPermission(params: {
    roomId: string;
    actorUserId: string;
    principalType: PrincipalType;
    principalId: string;
    resourceType: string;
    resourceId: string;
    operation: string;
    effect?: PermissionEffect;
    expiresAt?: string | null;
  }): ActionPermissionGrant {
    return this.commitMutation(() => super.grantActionPermission(params));
  }

  override revokeActionPermission(grantId: string, actorUserId: string): boolean {
    return this.commitMutation(() => super.revokeActionPermission(grantId, actorUserId));
  }

  override authorizeAction(params: {
    roomId: string;
    actorUserId: string;
    principalType: PrincipalType;
    principalId: string;
    resourceType: string;
    resourceId: string;
    operation: string;
  }): ReturnType<ActionPolicy["authorizeAction"]> {
    return this.commitMutation(() => super.authorizeAction(params));
  }

  override beginAction(params: {
    roomId: string;
    actorUserId: string;
    principalType: PrincipalType;
    principalId: string;
    resourceType: string;
    resourceId: string;
    operation: string;
    idempotencyKey: string;
  }): ActionRecord {
    return this.commitMutation(() => super.beginAction(params));
  }

  override finishAction(params: {
    actionId: string;
    actorUserId: string;
    status: ActionStatus;
    evidenceRef?: string | null;
    errorCode?: string | null;
  }): ActionRecord {
    return this.commitMutation(() => super.finishAction(params));
  }
}
