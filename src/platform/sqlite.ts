/**
 * SQLite persistence for the platform's current domain stores.
 *
 * This adapter keeps the existing validation and authorization rules in the
 * in-memory domain classes and commits their snapshots to normalized SQLite
 * tables inside a transaction. It is a deliberate migration bridge: replace
 * snapshot writes with focused repositories before high-write production use.
 */

import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ConflictError, PlatformError, RoomRole, SessionStatus, WorkspaceRole } from "./models.js";
import type {
  AgentMessage,
  AgentSession,
  Room,
  Workspace,
} from "./models.js";
import { InMemoryPlatformStore, newId, nowIso, TEMPLATE_RETRY_CAPACITY, TEMPLATE_RETRY_TTL_MS } from "./store.js";
import type { PlatformStoreSnapshot, RoomCreationInput, TemplateInstantiationInput, TemplateInstantiationRetry, RoomMemberRemoval } from "./store.js";
import { ActionPolicy, ActionStatus, PermissionEffect, PrincipalType } from "./security.js";
import type {
  ActionPermissionGrant,
  ActionPolicySnapshot,
  ActionRecord,
  AuditEvent,
  BeginActionInput,
  BeginActionResult,
} from "./security.js";
import type { HandoffExecutionLedger, PersistedHandoffExecution } from "./handoff-execution-ledger.js";
import { GLOBAL_REPOSITORY_LIMIT, ROOM_REPOSITORY_LIMIT, validateRoomRepositoryRecords, type RoomRepositoryLink,
  type RoomRepositoryAddResult, type RoomRepositoryRemoveResult } from "./room-repository-contract.js";

import { ROOM_REFERENCE_LIMIT, GLOBAL_REFERENCE_LIMIT } from "./room-reference-shape.js";
import { validateRoomReferenceRecords, type RoomReferenceLink, type RoomReferenceAddResult,
  type RoomReferenceRemoveResult } from "./room-reference-contract.js";

import { GLOBAL_ROOM_TASK_LIMIT, ROOM_TASK_LIMIT, validateRoomTaskRecords, type RoomTask } from "./room-task-contract.js";

import { GLOBAL_ROOM_NOTE_LIMIT, ROOM_NOTE_PER_ROOM_LIMIT, ROOM_NOTE_PER_ACTOR_LIMIT,
  validateRoomNoteRecords, type RoomNoteRecord } from "./room-note-contract.js";

type SqlRow = Record<string, unknown>;

function queryRows<T extends object>(database: DatabaseSync, sql: string, ...parameters: import("node:sqlite").SQLInputValue[]): T[] {
  return database.prepare(sql).all(...parameters) as T[];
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

const SCHEMA_TABLES = [
  "schema_migrations", "workspaces", "workspace_members", "rooms", "room_members",
  "agent_sessions", "agent_messages", "permission_grants", "action_records", "audit_events",
];

function schemaSignature(database: DatabaseSync): string {
  return JSON.stringify(database.prepare(
    "SELECT type, CASE WHEN length(name)<=512 THEN name END AS name, " +
    "CASE WHEN length(tbl_name)<=512 THEN tbl_name END AS tbl_name, " +
    "CASE WHEN length(sql)<=16384 THEN sql END AS sql " +
    "FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name LIMIT 64"
  ).all());
}

const canonicalSignatures = new Map<number, string>();
export const PLATFORM_SCHEMA_VERSION = 8 as const;
export type PlatformSchemaVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7 | typeof PLATFORM_SCHEMA_VERSION;

/** Compare only schema objects. No database rows or paths enter the result. */
export function matchesPlatformSchema(database: DatabaseSync, version: PlatformSchemaVersion = PLATFORM_SCHEMA_VERSION): boolean {
  let canonicalSignature = canonicalSignatures.get(version);
  if (canonicalSignature === undefined) {
    const reference = new DatabaseSync(":memory:", { allowExtension: false });
    try {
      createSchema(reference);
      if (version >= 2) migrateSchemaV1ToV2(reference);
      if (version >= 3) migrateSchemaV2ToV3(reference);
      if (version >= 4) migrateSchemaV3ToV4(reference);
      if (version >= 5) migrateSchemaV4ToV5(reference);
      if (version >= 6) migrateSchemaV5ToV6(reference);
      if (version >= 7) migrateSchemaV6ToV7(reference);
      if (version >= 8) migrateSchemaV7ToV8(reference);
      canonicalSignature = schemaSignature(reference);
      canonicalSignatures.set(version, canonicalSignature);
    } finally {
      reference.close();
    }
  }
  return schemaSignature(database) === canonicalSignature;
}

export function platformSchemaVersion(database: DatabaseSync): PlatformSchemaVersion | undefined {
  const versions = queryRows<{ version: number }>(database, `SELECT version FROM schema_migrations ORDER BY version LIMIT ${PLATFORM_SCHEMA_VERSION+1}`);
  if (versions.length>=1 && versions.length<=PLATFORM_SCHEMA_VERSION && versions.every((row,i)=>row.version===i+1))
    return versions.length as PlatformSchemaVersion;
}

function initializeSchema(database: DatabaseSync): void {
  // Never stamp an existing database with our schema version without a migration.
  // Check before changing journal settings or performing schema/data writes.
  const objects = queryRows<{ name: string; type: string }>(database,
    "SELECT name, type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'");
  const existing = new Set(objects.filter(row => row.type === "table").map(row => row.name));
  let version: PlatformSchemaVersion | undefined;
  if (objects.length > 0) {
    if (!existing.has("schema_migrations")) {
      throw new Error("Unsupported unversioned SQLite database. Preserve it and use a new database path.");
    }
    version = platformSchemaVersion(database);
    if (version === undefined) {
      throw new Error("Unsupported SQLite schema version. Preserve it and use a compatible migration.");
    }
    if (SCHEMA_TABLES.some(table => !existing.has(table)) ||
        (version >= 2 && !existing.has("template_instantiation_retries")) ||
        (version >= 3 && !existing.has("handoff_execution_records")) ||
        (version >= 4 && !existing.has("room_profiles")) ||
        (version >= 5 && !existing.has("room_repository_links")) ||
        (version >= 6 && !existing.has("room_tasks")) ||
        (version >= 7 && !existing.has("room_private_notes")) ||
        (version >= 8 && !existing.has("room_reference_links"))) {
      throw new Error("Incomplete SQLite schema version. Preserve it for recovery.");
    }
    if (!matchesPlatformSchema(database, version)) {
      throw new Error("Unexpected SQLite schema objects. Preserve the database for recovery.");
    }
    // Reject malformed catalog data before journal changes or startup recovery
    // mutates unrelated existing rows. Backups can use the same read-only check.
    if(version>=5)validateRoomRepositoryCatalog(database);
    if(version>=6)validateRoomTaskCatalog(database);
    if(version>=7)validateRoomNoteCatalog(database);
    if(version>=8)validateRoomReferenceCatalog(database);
  }
  database.exec(`
    PRAGMA trusted_schema = OFF;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
  `);
  if (version === PLATFORM_SCHEMA_VERSION) {
    recoverHandoffExecutionLedger(database, Date.now());
    return;
  }
  withTransaction(database, () => {
    if (version === undefined) createSchema(database);
    if (version === undefined || version === 1) migrateSchemaV1ToV2(database);
    if (version === undefined || version <= 2) migrateSchemaV2ToV3(database);
    if (version === undefined || version <= 3) migrateSchemaV3ToV4(database);
    if (version === undefined || version <= 4) migrateSchemaV4ToV5(database);
    if (version === undefined || version <= 5) migrateSchemaV5ToV6(database);
    if (version === undefined || version <= 6) migrateSchemaV6ToV7(database);
    if (version === undefined || version <= 7) migrateSchemaV7ToV8(database);
    if (!matchesPlatformSchema(database)) throw new Error("Unexpected migrated SQLite schema.");
  });
}

function createSchema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE workspaces (
      workspace_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE workspace_members (
      workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
      PRIMARY KEY (workspace_id, user_id)
    );

    CREATE TABLE rooms (
      room_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      template_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE room_members (
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
      PRIMARY KEY (room_id, user_id)
    );

    CREATE TABLE agent_sessions (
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

    CREATE TABLE agent_messages (
      message_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      sender_session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
      recipient_session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE permission_grants (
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

    CREATE TABLE action_records (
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

    CREATE TABLE audit_events (
      event_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      actor_user_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      details_json TEXT NOT NULL CHECK (json_valid(details_json)),
      created_at TEXT NOT NULL
    );

    CREATE INDEX idx_rooms_workspace ON rooms(workspace_id);
    CREATE INDEX idx_sessions_room ON agent_sessions(room_id);
    CREATE INDEX idx_messages_sender ON agent_messages(sender_session_id);
    CREATE INDEX idx_messages_recipient ON agent_messages(recipient_session_id);
    CREATE INDEX idx_grants_scope ON permission_grants(room_id, principal_type, principal_id);
    CREATE INDEX idx_actions_scope ON action_records(room_id, idempotency_key);
    CREATE INDEX idx_audit_room_time ON audit_events(room_id, created_at);

    INSERT INTO schema_migrations(version, applied_at)
    VALUES (1, datetime('now'));
  `);
}

/** Add only the bounded receipt table; v1 data and constraints remain unchanged. */
function migrateSchemaV1ToV2(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE template_instantiation_retries (
      workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
      actor_user_id TEXT NOT NULL CHECK (length(actor_user_id) BETWEEN 1 AND 128),
      idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
      selection_fingerprint TEXT NOT NULL CHECK (length(selection_fingerprint) BETWEEN 1 AND 2048 AND json_valid(selection_fingerprint)),
      room_ids_json TEXT NOT NULL CHECK (length(room_ids_json) BETWEEN 1 AND 4096 AND json_valid(room_ids_json)),
      workspace_role TEXT NOT NULL CHECK (workspace_role IN ('owner', 'editor')),
      invalidated INTEGER NOT NULL CHECK (invalidated IN (0, 1)),
      expires_at INTEGER NOT NULL CHECK (expires_at > 0),
      PRIMARY KEY (workspace_id, actor_user_id, idempotency_key)
    );

    INSERT INTO schema_migrations(version, applied_at)
    VALUES (2, datetime('now'));
  `);
}

/** Persist only execution idempotency/terminal metadata; task and provider text stay in memory. */
function migrateSchemaV2ToV3(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE handoff_execution_records (
      task_id TEXT PRIMARY KEY CHECK (length(task_id) BETWEEN 1 AND 128),
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      sender_session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
      recipient_session_id TEXT NOT NULL REFERENCES agent_sessions(session_id) ON DELETE CASCADE,
      recipient_owner_user_id TEXT NOT NULL CHECK (length(recipient_owner_user_id) BETWEEN 1 AND 128),
      client_request_id TEXT NOT NULL CHECK (length(client_request_id) = 36),
      status TEXT NOT NULL CHECK (status IN ('reserved', 'running', 'completed', 'cancelled', 'unverified', 'revoked')),
      prompt_run_id TEXT CHECK (prompt_run_id IS NULL OR length(prompt_run_id) = 36),
      cancel_requested INTEGER NOT NULL CHECK (cancel_requested IN (0, 1)),
      stop_reason TEXT CHECK (stop_reason IS NULL OR length(stop_reason) BETWEEN 1 AND 256),
      expires_at INTEGER NOT NULL CHECK (expires_at > 0)
    );
    CREATE INDEX idx_handoff_execution_expiry ON handoff_execution_records(expires_at);
    INSERT INTO schema_migrations(version, applied_at) VALUES (3, datetime('now'));
  `);
}

// Existing rooms have an implicit empty description at revision zero.
function migrateSchemaV3ToV4(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE room_profiles (
      room_id TEXT PRIMARY KEY NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      description TEXT NOT NULL CHECK (length(description) <= 1000),
      revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision BETWEEN 1 AND 9007199254740991)
    );
    INSERT INTO schema_migrations(version, applied_at) VALUES (4, datetime('now'));
  `);
}

/** Additive metadata-only room repository catalog. Prior schema signatures
 * and data are unchanged; no repository contents or credentials are stored. */
function migrateSchemaV4ToV5(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE room_repository_links (
      link_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(link_id)='text' AND length(link_id)=36),
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      url TEXT NOT NULL CHECK (typeof(url)='text' AND length(url) BETWEEN 22 AND 159
        AND substr(url,1,19)='https://github.com/' AND url=lower(url)
        AND url NOT GLOB '*[^a-z0-9:/._-]*' AND length(url)-length(replace(url,'/',''))=4
        AND instr(substr(url,20),'/') BETWEEN 2 AND 40
        AND length(substr(url,20))-instr(substr(url,20),'/') BETWEEN 1 AND 100
        AND substr(url,-4)!='.git'),
      kind TEXT NOT NULL CHECK (kind IN ('repo','fork')),
      created_at TEXT NOT NULL CHECK (typeof(created_at)='text' AND length(created_at)=24),
      UNIQUE(room_id,url)
    );
    INSERT INTO schema_migrations(version, applied_at) VALUES (5, datetime('now'));
  `);
}

/** Additive room-local human checklist. Existing handoff and provider
 * tables and all v1–v5 schema signatures remain unchanged. */
function migrateSchemaV5ToV6(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE room_tasks (
      task_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(task_id)='text' AND length(task_id)=36),
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK (typeof(title)='text' AND length(title) BETWEEN 1 AND 200
        AND length(CAST(title AS BLOB)) BETWEEN 1 AND 800),
      completed INTEGER NOT NULL CHECK (typeof(completed)='integer' AND completed IN (0,1)),
      revision INTEGER NOT NULL CHECK (typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
      created_at TEXT NOT NULL CHECK (typeof(created_at)='text' AND length(created_at)=24),
      updated_at TEXT NOT NULL CHECK (typeof(updated_at)='text' AND length(updated_at)=24)
    );
    CREATE INDEX idx_room_tasks_room ON room_tasks(room_id,created_at,task_id);
    INSERT INTO schema_migrations(version, applied_at) VALUES (6, datetime('now'));
  `);
}

/** Add one bounded private note per room/actor. A revoked member's note is
 * retained but inaccessible until that exact actor regains room+workspace access. */
function migrateSchemaV6ToV7(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE room_private_notes (
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL CHECK (typeof(actor_id)='text' AND length(CAST(actor_id AS BLOB)) BETWEEN 1 AND 128),
      text TEXT NOT NULL CHECK (typeof(text)='text' AND length(text)<=4000 AND length(CAST(text AS BLOB))<=16000),
      revision INTEGER NOT NULL CHECK (typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
      updated_at TEXT NOT NULL CHECK (typeof(updated_at)='text' AND length(updated_at)=24),
      PRIMARY KEY(room_id,actor_id)
    );
    CREATE INDEX idx_room_private_notes_actor ON room_private_notes(actor_id);
    INSERT INTO schema_migrations(version, applied_at) VALUES (7, datetime('now'));
  `);
}
/** Additive public-intended reference metadata; no content or network access. */
function migrateSchemaV7ToV8(database:DatabaseSync):void{
  database.exec(`
    CREATE TABLE room_reference_links (
      link_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(link_id)='text' AND length(CAST(link_id AS BLOB))=36),
      room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK (typeof(title)='text' AND length(title) BETWEEN 1 AND 120
        AND length(CAST(title AS BLOB)) BETWEEN 1 AND 480),
      url TEXT NOT NULL CHECK (typeof(url)='text' AND length(CAST(url AS BLOB)) BETWEEN 12 AND 1024
        AND substr(url,1,8)='https://' AND instr(url,'?')=0 AND instr(url,'#')=0 AND instr(url,'@')=0),
      created_at TEXT NOT NULL CHECK (typeof(created_at)='text' AND length(CAST(created_at AS BLOB))=24),
      UNIQUE(room_id,url)
    );
    INSERT INTO schema_migrations(version, applied_at) VALUES (8, datetime('now'));
  `);
}
function readRoomReferenceCatalog(database:DatabaseSync):RoomReferenceLink[]{
  // Decode bounded UTF-8 bytes explicitly; malformed SQLite TEXT is never
  // silently replaced or materialized into logs or response rows.
  const rows=queryRows<{linkId:unknown;roomId:unknown;title:unknown;url:unknown;createdAt:unknown;roomExists:number}>(database,`SELECT
    CASE WHEN typeof(link_id)='text' AND length(CAST(link_id AS BLOB))=36 THEN CAST(link_id AS BLOB) END AS linkId,
    CASE WHEN typeof(room_id)='text' AND length(CAST(room_id AS BLOB))<=512 THEN CAST(room_id AS BLOB) END AS roomId,
    CASE WHEN typeof(title)='text' AND length(CAST(title AS BLOB))<=480 THEN CAST(title AS BLOB) END AS title,
    CASE WHEN typeof(url)='text' AND length(CAST(url AS BLOB))<=1024 THEN CAST(url AS BLOB) END AS url,
    CASE WHEN typeof(created_at)='text' AND length(CAST(created_at AS BLOB))=24 THEN CAST(created_at AS BLOB) END AS createdAt,
    EXISTS(SELECT 1 FROM rooms WHERE rooms.room_id=room_reference_links.room_id) AS roomExists
    FROM room_reference_links LIMIT ${GLOBAL_REFERENCE_LIMIT+1}`);
  if(rows.length>GLOBAL_REFERENCE_LIMIT||rows.some(row=>row.roomExists!==1))throw new Error("Invalid room reference catalog metadata.");
  const decode=(value:unknown):string=>{
    try{if(!(value instanceof Uint8Array))throw new Error();return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(value);}
    catch{throw new Error("Invalid room reference catalog metadata.");}
  };
  const records=rows.map(row=>({linkId:decode(row.linkId),roomId:decode(row.roomId),title:decode(row.title),
    url:decode(row.url),createdAt:decode(row.createdAt),verified:false}));
  return validateRoomReferenceRecords(records,new Set(records.map(row=>row.roomId)));
}
export function validateRoomReferenceCatalog(database:DatabaseSync):void{readRoomReferenceCatalog(database);}

function readRoomNoteCatalog(database: DatabaseSync): RoomNoteRecord[] {
  // Bound row count and byte sizes before materializing any private note text.
  const rows=queryRows<{roomIdBytes:unknown;actorIdBytes:unknown;textBytes:unknown;revision:unknown;updatedAtBytes:unknown;roomExists:number}>(database,`SELECT
    CASE WHEN typeof(room_id)='text' AND length(CAST(room_id AS BLOB))<=512 THEN CAST(room_id AS BLOB) END AS roomIdBytes,
    CASE WHEN typeof(actor_id)='text' AND length(CAST(actor_id AS BLOB))<=128 THEN CAST(actor_id AS BLOB) END AS actorIdBytes,
    CASE WHEN typeof(text)='text' AND length(CAST(text AS BLOB))<=16000 THEN CAST(text AS BLOB) END AS textBytes,
    CASE WHEN typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991 THEN revision END AS revision,
    CASE WHEN typeof(updated_at)='text' AND length(CAST(updated_at AS BLOB))=24 THEN CAST(updated_at AS BLOB) END AS updatedAtBytes,
    EXISTS(SELECT 1 FROM rooms WHERE rooms.room_id=room_private_notes.room_id) AS roomExists
    FROM room_private_notes LIMIT ${GLOBAL_ROOM_NOTE_LIMIT+1}`);
  if(rows.length>GLOBAL_ROOM_NOTE_LIMIT||rows.some(row=>row.roomExists!==1))throw new Error("Invalid private room note metadata.");
  function decode(value:unknown):string{
    try{
      if(!(value instanceof Uint8Array))throw new Error();
      // SQLite may otherwise decode malformed TEXT into a replacement character.
      // Keep a genuine leading BOM as note text; do not silently normalize it.
      return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(value);
    }catch{throw new Error("Invalid private room note metadata.");}
  }
  const decoded=rows.map(row=>({roomId:decode(row.roomIdBytes),actorId:decode(row.actorIdBytes),text:decode(row.textBytes),
    revision:row.revision,updatedAt:decode(row.updatedAtBytes)}));
  return validateRoomNoteRecords(decoded,new Set(decoded.map(row=>row.roomId)));
}
/** Private text is never included in error messages or snapshot metadata results. */
export function validateRoomNoteCatalog(database:DatabaseSync):void {readRoomNoteCatalog(database);}

function readRoomTaskCatalog(database: DatabaseSync): RoomTask[] {
  // Bound row count and byte sizes before pulling malformed persisted data
  // into JavaScript. Validate exact canonical text, dates and IDs afterwards.
  const rows=queryRows<{taskId:unknown;roomId:unknown;title:unknown;completed:unknown;revision:unknown;createdAt:unknown;updatedAt:unknown;roomExists:number}>(database,`SELECT
    CASE WHEN typeof(task_id)='text' AND length(CAST(task_id AS BLOB))=36 THEN task_id END AS taskId,
    CASE WHEN typeof(room_id)='text' AND length(CAST(room_id AS BLOB))<=512 THEN room_id END AS roomId,
    CASE WHEN typeof(title)='text' AND length(CAST(title AS BLOB))<=800 THEN title END AS title,
    CASE WHEN typeof(completed)='integer' AND completed IN (0,1) THEN completed END AS completed,
    CASE WHEN typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991 THEN revision END AS revision,
    CASE WHEN typeof(created_at)='text' AND length(CAST(created_at AS BLOB))=24 THEN created_at END AS createdAt,
    CASE WHEN typeof(updated_at)='text' AND length(CAST(updated_at AS BLOB))=24 THEN updated_at END AS updatedAt,
    EXISTS(SELECT 1 FROM rooms WHERE rooms.room_id=room_tasks.room_id) AS roomExists
    FROM room_tasks LIMIT ${GLOBAL_ROOM_TASK_LIMIT+1}`);
  if(rows.length>GLOBAL_ROOM_TASK_LIMIT||rows.some(row=>row.roomExists!==1))throw new Error("Invalid room task catalog metadata.");
  const roomIds=new Set(rows.map(row=>row.roomId).filter((id):id is string=>typeof id==="string"));
  return validateRoomTaskRecords(rows.map(({roomExists:_,completed,...row})=>{
    return {...row,completed:completed===1?true:completed===0?false:completed};
  }),roomIds);
}

/** Read-only row checks used also by backup/restore validation. */
export function validateRoomTaskCatalog(database:DatabaseSync):void { readRoomTaskCatalog(database); }

function readRoomRepositoryCatalog(database: DatabaseSync): RoomRepositoryLink[] {
  const rows = queryRows<{linkId:string;roomId:string;url:string;kind:unknown;createdAt:string;roomExists:number}>(database,`SELECT
    CASE WHEN typeof(link_id)='text' AND length(link_id)=36 THEN link_id END AS linkId,
    CASE WHEN typeof(room_id)='text' AND length(room_id)<=128 THEN room_id END AS roomId,
    CASE WHEN typeof(url)='text' AND length(url)<=159 THEN url END AS url,
    CASE WHEN typeof(kind)='text' AND length(kind)<=4 THEN kind END AS kind,
    CASE WHEN typeof(created_at)='text' AND length(created_at)=24 THEN created_at END AS createdAt,
    EXISTS(SELECT 1 FROM rooms WHERE rooms.room_id=room_repository_links.room_id) AS roomExists
    FROM room_repository_links LIMIT ${GLOBAL_REPOSITORY_LIMIT+1}`);
  if(rows.length>GLOBAL_REPOSITORY_LIMIT||rows.some(row=>row.roomExists!==1))throw new Error("Invalid room repository catalog metadata.");
  return validateRoomRepositoryRecords(rows.map(({roomExists:_,...row})=>({...row,verified:false})),new Set(rows.map(row=>row.roomId)));
}

/** Read-only row validation for v5 snapshot/reopen workflows, no raw output. */
export function validateRoomRepositoryCatalog(database: DatabaseSync): void { readRoomRepositoryCatalog(database); }

function recoverHandoffExecutionLedger(database: DatabaseSync, now: number): void {
  withTransaction(database, () => {
    database.prepare("DELETE FROM handoff_execution_records WHERE expires_at <= ?").run(now);
    // A prior process cannot prove whether a reserved provider call was sent,
    // whether it completed, or whether a requested cancellation was honored.
    database.prepare("UPDATE handoff_execution_records SET status='unverified' WHERE status IN ('reserved', 'running')").run();
  });
}
/** Read a bounded, validated receipt set; never recreate rooms on malformed data. */
function readTemplateRetries(database: DatabaseSync): TemplateInstantiationRetry[] {
  const rows = queryRows<{
    workspace_id: string; actor_user_id: string; idempotency_key: string; selection_fingerprint: string;
    room_ids_json: string; workspace_role: WorkspaceRole; invalidated: number; expires_at: number;
  }>(database, `SELECT * FROM template_instantiation_retries LIMIT ${TEMPLATE_RETRY_CAPACITY + 1}`);
  if (rows.length > TEMPLATE_RETRY_CAPACITY) throw new Error("Invalid room template retry capacity.");
  const now = Date.now();
  return rows.map(row => {
    let roomIds: unknown, fingerprint: unknown;
    try {
      roomIds = JSON.parse(row.room_ids_json);
      fingerprint = JSON.parse(row.selection_fingerprint);
    } catch {
      throw new Error("Invalid room template retry record.");
    }
    if (typeof row.workspace_id !== "string" || !row.workspace_id || row.workspace_id.length > 128 ||
        row.workspace_id.trim() !== row.workspace_id ||
        typeof row.actor_user_id !== "string" || !row.actor_user_id || row.actor_user_id.length > 128 ||
        row.actor_user_id.trim() !== row.actor_user_id ||
        !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(row.idempotency_key) ||
        (row.workspace_role !== WorkspaceRole.OWNER && row.workspace_role !== WorkspaceRole.EDITOR) ||
        (row.invalidated !== 0 && row.invalidated !== 1) || !Number.isSafeInteger(row.expires_at) ||
        row.expires_at <= 0 ||
        !Array.isArray(roomIds) || roomIds.length < 1 || roomIds.length > 20 ||
        roomIds.some(id => typeof id !== "string" || !/^room_[a-f0-9]{32}$/.test(id)) ||
        new Set(roomIds).size !== roomIds.length ||
        !Array.isArray(fingerprint) || fingerprint.length !== 2 ||
        typeof fingerprint[0] !== "string" || fingerprint[0].length > 128 || !/^[a-z][a-z0-9-]*@[1-9][0-9]*$/.test(fingerprint[0]) ||
        !Array.isArray(fingerprint[1]) || fingerprint[1].length !== roomIds.length ||
        fingerprint[1].some(key => typeof key !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(key)) ||
        new Set(fingerprint[1]).size !== fingerprint[1].length ||
        JSON.stringify(fingerprint) !== row.selection_fingerprint) {
      throw new Error("Invalid room template retry record.");
    }
    return {
      workspaceId: row.workspace_id, actorUserId: row.actor_user_id, idempotencyKey: row.idempotency_key,
      selectionFingerprint: row.selection_fingerprint, roomIds, workspaceRole: row.workspace_role,
      invalidated: row.invalidated === 1 || row.expires_at > now + TEMPLATE_RETRY_TTL_MS, expiresAt: row.expires_at,
    };
  }).filter(row => row.expiresAt > now);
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

  const roomProfiles = queryRows<{roomId: string; description: string; revision: number}>(database,
    "SELECT room_id AS roomId, description, revision FROM room_profiles");
  return { workspaces, workspaceMembers, rooms, roomProfiles, roomRepositories:readRoomRepositoryCatalog(database), roomReferences:readRoomReferenceCatalog(database), roomTasks:readRoomTaskCatalog(database), roomNotes:readRoomNoteCatalog(database), roomMembers, sessions, messages, templateInstantiationRetries: readTemplateRetries(database) };
}

/** Caller must already own the membership/authority transaction. */
function revokeHandoffExecutionsForRoomMember(database: DatabaseSync, roomId: string, memberUserId: string): void {
  database.prepare(`UPDATE handoff_execution_records SET status='revoked'
    WHERE room_id=? AND status!='revoked' AND (sender_session_id IN
      (SELECT session_id FROM agent_sessions WHERE room_id=? AND owner_user_id=?) OR recipient_session_id IN
      (SELECT session_id FROM agent_sessions WHERE room_id=? AND owner_user_id=?))`)
    .run(roomId,roomId,memberUserId,roomId,memberUserId);
}

function persistPlatformSnapshot(database: DatabaseSync, snapshot: PlatformStoreSnapshot, beforePersist?: () => void): void {
  withTransaction(database, () => {
    // Explicit authority changes may need a matching durable receipt barrier
    // based on the pre-mutation rows. Ordinary snapshot writes have no hook.
    beforePersist?.();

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

    const profile = database.prepare(
      "INSERT INTO room_profiles(room_id, description, revision) VALUES (?, ?, ?) " +
      "ON CONFLICT(room_id) DO UPDATE SET description=excluded.description, revision=excluded.revision"
    );
    for (const item of snapshot.roomProfiles ?? []) profile.run(item.roomId, item.description, item.revision);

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
    // One bounded table; replace exactly the in-memory receipt set, including
    // expired removals and invalidations, in the same commit as the room batch.
    database.exec("DELETE FROM template_instantiation_retries");
    const retry = database.prepare(
      "INSERT INTO template_instantiation_retries(workspace_id,actor_user_id,idempotency_key,selection_fingerprint,room_ids_json,workspace_role,invalidated,expires_at) VALUES (?,?,?,?,?,?,?,?)"
    );
    for (const item of snapshot.templateInstantiationRetries) {
      retry.run(item.workspaceId, item.actorUserId, item.idempotencyKey, item.selectionFingerprint, JSON.stringify(item.roomIds),
        item.workspaceRole, item.invalidated ? 1 : 0, item.expiresAt);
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

function canonicalDatabasePath(path: string): string {
  const absolute = resolve(path);
  mkdirSync(dirname(absolute), { recursive: true });
  try {
    return realpathSync(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return join(realpathSync(dirname(absolute)), basename(absolute));
  }
}

/** The OS releases this SQLite writer lock on exit, including unclean shutdown.
 * The main database remains available for read-only snapshot and validation. */
function openWriterLease(path: string): DatabaseSync {
  const lease = new DatabaseSync(path + ".uap-writer", { allowExtension: false });
  try {
    lease.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
    return lease;
  } catch {
    lease.close();
    throw new Error("Could not reserve the UAP SQLite writer. Use one runtime per database.");
  }
}

export class SQLitePlatformStore extends InMemoryPlatformStore implements HandoffExecutionLedger {
  public readonly database: DatabaseSync;
  private readonly writerLease?: DatabaseSync;
  private closed = false;

  constructor(databasePath = "./data/universal-ai-platform.sqlite") {
    super();
    const resolvedPath = databasePath === ":memory:" ? databasePath : canonicalDatabasePath(databasePath);
    if (resolvedPath !== ":memory:") this.writerLease = openWriterLease(resolvedPath);
    try {
      this.database = new DatabaseSync(resolvedPath, { allowExtension: false });
    } catch (error) {
      this.writerLease?.close();
      throw error;
    }
    try {
      initializeSchema(this.database);
      recoverHandoffExecutionLedger(this.database, Date.now());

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
    } catch (error) {
      // Preserve the schema/startup failure if cleanup itself also fails.
      try { this.close(); } catch {}
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    // Node 22.13 has no isOpen property. Try close unless it explicitly reports false.
    if (this.database.isOpen !== false) {
      try {
        this.database.close();
      } catch (error) {
        if (!(error instanceof Error) ||
            (error as NodeJS.ErrnoException).code !== "ERR_INVALID_STATE" ||
            error.message !== "database is not open") throw error;
      }
    }
    this.writerLease?.close();
    this.closed = true;
  }

  reserveHandoffExecution(record: Omit<PersistedHandoffExecution, "status" | "promptRunId" | "cancelRequested" | "stopReason">): boolean {
    return withTransaction(this.database, () => {
      const now = Date.now();
      this.database.prepare("DELETE FROM handoff_execution_records WHERE expires_at <= ?").run(now);
      const existing = this.readHandoffExecution(record.taskId);
      if (existing) {
        if (existing.roomId !== record.roomId || existing.senderSessionId !== record.senderSessionId ||
            existing.recipientSessionId !== record.recipientSessionId || existing.recipientOwnerUserId !== record.recipientOwnerUserId ||
            existing.clientRequestId !== record.clientRequestId) {
          throw new ConflictError("This handoff already has a durable execution record.");
        }
        return false;
      }
      const count = queryRows<{ count: number }>(this.database, "SELECT count(*) AS count FROM handoff_execution_records")[0]?.count ?? 0;
      if (count >= 256) throw new PlatformError("Local handoff execution record capacity is full.", 429);
      this.database.prepare(`INSERT INTO handoff_execution_records
        (task_id,room_id,sender_session_id,recipient_session_id,recipient_owner_user_id,client_request_id,status,prompt_run_id,cancel_requested,stop_reason,expires_at)
        VALUES (?,?,?,?,?,?,'reserved',NULL,0,NULL,?)`).run(record.taskId, record.roomId, record.senderSessionId,
        record.recipientSessionId, record.recipientOwnerUserId, record.clientRequestId, record.expiresAt);
      return true;
    });
  }

  #requireHandoffExecution(taskId: string, clientRequestId: string): PersistedHandoffExecution {
    const record = this.readHandoffExecution(taskId);
    if (!record || record.clientRequestId !== clientRequestId) throw new ConflictError("The durable handoff execution is no longer current.");
    return record;
  }

  attachHandoffPromptRun(taskId: string, clientRequestId: string, promptRunId: string): void {
    withTransaction(this.database, () => {
      const record = this.#requireHandoffExecution(taskId, clientRequestId);
      if (record.status === "running" && record.promptRunId === promptRunId) return;
      if (record.status !== "reserved" || record.promptRunId !== null) throw new ConflictError("The durable handoff execution cannot be attached.");
      this.database.prepare("UPDATE handoff_execution_records SET status='running',prompt_run_id=? WHERE task_id=? AND client_request_id=? AND status='reserved'")
        .run(promptRunId, taskId, clientRequestId);
    });
  }

  markHandoffCancellationRequested(taskId: string, clientRequestId: string, promptRunId: string): void {
    withTransaction(this.database, () => {
      const record = this.#requireHandoffExecution(taskId, clientRequestId);
      if (record.status !== "running" || record.promptRunId !== promptRunId) throw new ConflictError("The durable handoff prompt is no longer active.");
      this.database.prepare("UPDATE handoff_execution_records SET cancel_requested=1 WHERE task_id=? AND client_request_id=? AND status='running' AND prompt_run_id=?")
        .run(taskId, clientRequestId, promptRunId);
    });
  }

  finishHandoffExecution(taskId: string, clientRequestId: string, result: {
    status: "completed" | "cancelled"; promptRunId: string; stopReason: string; cancelRequested: boolean;
  }): void {
    withTransaction(this.database, () => {
      const record = this.#requireHandoffExecution(taskId, clientRequestId);
      if (record.status !== "running" || record.promptRunId !== result.promptRunId ||
          (result.status === "cancelled" && result.stopReason !== "cancelled") ||
          (result.status === "completed" && result.stopReason === "cancelled")) {
        throw new ConflictError("The durable handoff execution outcome is not verified.");
      }
      this.database.prepare(`UPDATE handoff_execution_records SET status=?,stop_reason=?,cancel_requested=?
        WHERE task_id=? AND client_request_id=? AND status='running' AND prompt_run_id=?`)
        .run(result.status, result.stopReason, result.cancelRequested || record.cancelRequested ? 1 : 0,
          taskId, clientRequestId, result.promptRunId);
    });
  }

  failHandoffExecution(taskId: string, clientRequestId: string): void {
    withTransaction(this.database, () => {
      this.database.prepare("UPDATE handoff_execution_records SET status='unverified' WHERE task_id=? AND client_request_id=? AND status IN ('reserved','running')")
        .run(taskId, clientRequestId);
    });
  }

  revokeHandoffExecution(taskId: string): void {
    this.database.prepare("UPDATE handoff_execution_records SET status='revoked' WHERE task_id=? AND status!='revoked'").run(taskId);
  }

  revokeHandoffExecutionsForSession(sessionId: string): void {
    this.database.prepare(`UPDATE handoff_execution_records SET status='revoked'
      WHERE (sender_session_id=? OR recipient_session_id=?) AND status!='revoked'`).run(sessionId, sessionId);
  }

  readHandoffExecution(taskId: string): PersistedHandoffExecution | null {
    const row = queryRows<{
      task_id: string; room_id: string; sender_session_id: string; recipient_session_id: string;
      recipient_owner_user_id: string; client_request_id: string; status: PersistedHandoffExecution["status"];
      prompt_run_id: string | null; cancel_requested: number; stop_reason: string | null; expires_at: number;
    }>(this.database, "SELECT * FROM handoff_execution_records WHERE task_id=?", taskId).at(0);
    if (!row || row.expires_at <= Date.now()) return null;
    if (!["reserved", "running", "completed", "cancelled", "unverified", "revoked"].includes(row.status) ||
        (row.cancel_requested !== 0 && row.cancel_requested !== 1) ||
        typeof row.task_id !== "string" || typeof row.room_id !== "string" || typeof row.sender_session_id !== "string" ||
        typeof row.recipient_session_id !== "string" || typeof row.recipient_owner_user_id !== "string" || typeof row.client_request_id !== "string" ||
        (row.prompt_run_id !== null && typeof row.prompt_run_id !== "string") ||
        (row.stop_reason !== null && typeof row.stop_reason !== "string") || !Number.isSafeInteger(row.expires_at)) {
      throw new Error("Invalid durable handoff execution record.");
    }
    return { taskId: row.task_id, roomId: row.room_id, senderSessionId: row.sender_session_id,
      recipientSessionId: row.recipient_session_id, recipientOwnerUserId: row.recipient_owner_user_id,
      clientRequestId: row.client_request_id, status: row.status, promptRunId: row.prompt_run_id,
      cancelRequested: row.cancel_requested === 1, stopReason: row.stop_reason, expiresAt: row.expires_at };
  }

  private commitMutation<T>(operation: () => T, beforePersist?: () => void): T {
    const before = this.exportSnapshot();
    try {
      const result = operation();
      persistPlatformSnapshot(this.database, this.exportSnapshot(), beforePersist);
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

  override updateRoomProfile(roomId: string, actor: string, input: unknown) {
    const before = this.exportSnapshot();
    // Validation failures do not reset unrelated authorization fences.
    const result = super.updateRoomProfile(roomId, actor, input);
    try {
      persistPlatformSnapshot(this.database, this.exportSnapshot());
      return result;
    } catch (error) {
      this.restoreSnapshot(before);
      throw error;
    }
  }

  override addRoomRepository(roomId: string, actorUserId: string, input: unknown): RoomRepositoryAddResult {
    const result=this.prepareRoomRepositoryAdd(roomId,actorUserId,input);
    if(!result.created)return result;
    const link=result.link;
    try {
      withTransaction(this.database,()=>{
        this.database.prepare("INSERT INTO room_repository_links(link_id,room_id,url,kind,created_at) VALUES (?,?,?,?,?)")
          .run(link.linkId,link.roomId,link.url,link.kind,link.createdAt);
        const saved=this.database.prepare("SELECT room_id,url,kind,created_at FROM room_repository_links WHERE link_id=?").get(link.linkId);
        const count=this.database.prepare("SELECT count(*) AS n FROM room_repository_links").get();
        const roomCount=this.database.prepare("SELECT count(*) AS n FROM room_repository_links WHERE room_id=?").get(link.roomId);
        if(saved?.room_id!==link.roomId||saved.url!==link.url||saved.kind!==link.kind||saved.created_at!==link.createdAt||
          typeof count?.n!=="number"||count.n>GLOBAL_REPOSITORY_LIMIT||typeof roomCount?.n!=="number"||roomCount.n>ROOM_REPOSITORY_LIMIT)
          throw new Error("Repository metadata readback did not match.");
      });
    } catch { throw new PlatformError("Repository link could not be saved; refresh and retry.",503); }
    return this.applyRoomRepositoryAdd(result);
  }

  override removeRoomRepository(roomId: string, actorUserId: string, rawLinkId: unknown): RoomRepositoryRemoveResult {
    const result=this.prepareRoomRepositoryRemove(roomId,actorUserId,rawLinkId);
    if(!result.removed)return result;
    try {
      withTransaction(this.database,()=>{
        const removed=this.database.prepare("DELETE FROM room_repository_links WHERE room_id=? AND link_id=?").run(roomId.trim(),result.linkId);
        if(Number(removed.changes)!==1||this.database.prepare("SELECT link_id FROM room_repository_links WHERE room_id=? AND link_id=?").get(roomId.trim(),result.linkId)!==undefined)
          throw new Error("Repository metadata removal could not be confirmed.");
      });
    } catch { throw new PlatformError("Repository link could not be removed; refresh and retry.",503); }
    return this.applyRoomRepositoryRemove(result);
  }

  override addRoomReference(roomId:string,actorUserId:string,input:unknown):RoomReferenceAddResult{
    const result=this.prepareRoomReferenceAdd(roomId,actorUserId,input);
    const link=result.link;
    try{
      if(!result.created){
        // Exact duplicate must still correspond to the durable record; do not
        // silently claim a replay if an unsupported external edit removed it.
        const saved=this.database.prepare("SELECT 1 AS matched FROM room_reference_links WHERE link_id=? AND room_id=? AND title=? AND url=? AND created_at=?")
          .get(link.linkId,link.roomId,link.title,link.url,link.createdAt);
        if(saved?.matched!==1)throw new Error("Reference replay readback did not match.");
        return result;
      }
      withTransaction(this.database,()=>{
        this.database.prepare("INSERT INTO room_reference_links(link_id,room_id,title,url,created_at) VALUES(?,?,?,?,?)")
          .run(link.linkId,link.roomId,link.title,link.url,link.createdAt);
        const saved=this.database.prepare("SELECT 1 AS matched FROM room_reference_links WHERE link_id=? AND room_id=? AND title=? AND url=? AND created_at=?")
          .get(link.linkId,link.roomId,link.title,link.url,link.createdAt);
        const count=this.database.prepare("SELECT count(*) AS n FROM room_reference_links").get();
        const roomCount=this.database.prepare("SELECT count(*) AS n FROM room_reference_links WHERE room_id=?").get(link.roomId);
        if(saved?.matched!==1||typeof count?.n!=="number"||count.n>GLOBAL_REFERENCE_LIMIT||
           typeof roomCount?.n!=="number"||roomCount.n>ROOM_REFERENCE_LIMIT)throw new Error("Reference readback did not match.");
      });
    }catch{throw new PlatformError("Room reference could not be saved; refresh before retrying.",503);}
    return this.applyRoomReferenceAdd(result);
  }
  override removeRoomReference(roomId:string,actorUserId:string,rawLinkId:unknown):RoomReferenceRemoveResult{
    const result=this.prepareRoomReferenceRemove(roomId,actorUserId,rawLinkId);
    if(!result.removed)return result;
    try{
      withTransaction(this.database,()=>{
        const removed=this.database.prepare("DELETE FROM room_reference_links WHERE room_id=? AND link_id=?").run(roomId.trim(),result.linkId);
        if(Number(removed.changes)!==1||this.database.prepare("SELECT link_id FROM room_reference_links WHERE link_id=?").get(result.linkId)!==undefined)
          throw new Error("Reference removal could not be confirmed.");
      });
    }catch{throw new PlatformError("Room reference could not be removed; refresh before retrying.",503);}
    return this.applyRoomReferenceRemove(result);
  }

  private verifyRoomTaskWrite(task:RoomTask):void {
    const saved=this.database.prepare("SELECT 1 AS matched FROM room_tasks WHERE task_id=? AND room_id=? AND title=? AND completed=? AND revision=? AND created_at=? AND updated_at=?")
      .get(task.taskId,task.roomId,task.title,task.completed?1:0,task.revision,task.createdAt,task.updatedAt);
    const count=this.database.prepare("SELECT count(*) AS n FROM room_tasks").get();
    const roomCount=this.database.prepare("SELECT count(*) AS n FROM room_tasks WHERE room_id=?").get(task.roomId);
    if(saved?.matched!==1||typeof count?.n!=="number"||count.n>GLOBAL_ROOM_TASK_LIMIT||
       typeof roomCount?.n!=="number"||roomCount.n>ROOM_TASK_LIMIT)
      throw new Error("Room task readback did not match.");
  }

  override createRoomTask(roomId:string,actorUserId:string,input:unknown):RoomTask {
    const task=this.prepareRoomTaskCreate(roomId,actorUserId,input);
    try {
      withTransaction(this.database,()=>{
        this.database.prepare("INSERT INTO room_tasks(task_id,room_id,title,completed,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
          .run(task.taskId,task.roomId,task.title,task.completed?1:0,task.revision,task.createdAt,task.updatedAt);
        this.verifyRoomTaskWrite(task);
      });
    } catch {throw new PlatformError("Room task could not be saved; refresh before retrying.",503);}
    return this.applyRoomTask(task);
  }

  override updateRoomTask(roomId:string,actorUserId:string,taskId:unknown,input:unknown):RoomTask {
    const result=this.prepareRoomTaskUpdate(roomId,actorUserId,taskId,input);
    if(!result.changed)return result.task;
    const {task,previous}=result;
    try {
      withTransaction(this.database,()=>{
        const updated=this.database.prepare("UPDATE room_tasks SET title=?,completed=?,revision=?,updated_at=? WHERE room_id=? AND task_id=? AND revision=?")
          .run(task.title,task.completed?1:0,task.revision,task.updatedAt,task.roomId,task.taskId,previous.revision);
        if(Number(updated.changes)!==1)throw new Error("Room task revision could not be confirmed.");
        this.verifyRoomTaskWrite(task);
      });
    } catch {throw new PlatformError("Room task could not be saved; refresh before retrying.",503);}
    return this.applyRoomTask(task);
  }

  override updateRoomNote(roomId:unknown,actorUserId:string,input:unknown) {
    const result=this.prepareRoomNoteUpdate(roomId,actorUserId,input),{record,previous}=result;
    try{
      withTransaction(this.database,()=>{
        if(result.changed&&record){
          if(previous){
            const changed=this.database.prepare("UPDATE room_private_notes SET text=?,revision=?,updated_at=? WHERE room_id=? AND actor_id=? AND revision=? AND text=? AND updated_at=?")
              .run(record.text,record.revision,record.updatedAt,record.roomId,record.actorId,previous.revision,previous.text,previous.updatedAt);
            if(Number(changed.changes)!==1)throw new Error("Room note write not confirmed.");
          } else {
            const changed=this.database.prepare("INSERT INTO room_private_notes(room_id,actor_id,text,revision,updated_at) VALUES(?,?,?,?,?)")
              .run(record.roomId,record.actorId,record.text,record.revision,record.updatedAt);
            if(Number(changed.changes)!==1)throw new Error("Room note insert not confirmed.");
          }
        }
        // Read back exact record (or virtual absence on first empty submit)
        // before publishing memory state. Never restore unrelated authority on failure.
        const saved=this.database.prepare("SELECT room_id,actor_id,CASE WHEN typeof(text)='text' AND length(CAST(text AS BLOB))<=16000 THEN CAST(text AS BLOB) END AS textBytes,revision,updated_at FROM room_private_notes WHERE room_id=? AND actor_id=?")
          .get(result.roomId,result.actorId);
        if(record ? (!saved||saved.room_id!==record.roomId||saved.actor_id!==record.actorId||
            !(saved.textBytes instanceof Uint8Array)||!Buffer.from(saved.textBytes).equals(Buffer.from(record.text,"utf8"))||
            saved.revision!==record.revision||saved.updated_at!==record.updatedAt) : saved!==undefined)
          throw new Error("Room note readback not confirmed.");
        if(result.changed){
          const total=this.database.prepare("SELECT count(*) AS n FROM room_private_notes").get()?.n;
          const perRoom=this.database.prepare("SELECT count(*) AS n FROM room_private_notes WHERE room_id=?").get(result.roomId)?.n;
          const perActor=this.database.prepare("SELECT count(*) AS n FROM room_private_notes WHERE actor_id=?").get(result.actorId)?.n;
          if(typeof total!=="number"||total>GLOBAL_ROOM_NOTE_LIMIT||typeof perRoom!=="number"||perRoom>ROOM_NOTE_PER_ROOM_LIMIT||
              typeof perActor!=="number"||perActor>ROOM_NOTE_PER_ACTOR_LIMIT)throw new Error("Room note capacity not confirmed.");
        }
      });
    }catch{throw new PlatformError("Private room note could not be saved; refresh before retrying.",503);}
    return this.applyRoomNoteUpdate(result);
  }

  override createRooms(inputs: RoomCreationInput[]): Room[] {
    return this.commitMutation(() =>
      inputs.map((input) =>
        super.createRoom(input.workspaceId, input.actorUserId, input.name, input.options)
      )
    );
  }

  override instantiateTemplate(input: TemplateInstantiationInput): { rooms: Room[]; replayed: boolean } {
    const before = this.exportSnapshot();
    const result = super.instantiateTemplate(input);
    if (result.replayed) return result;
    try {
      persistPlatformSnapshot(this.database, this.exportSnapshot());
      return result;
    } catch (error) {
      this.restoreSnapshot(before);
      throw error;
    }
  }

  override addRoomMember(
    roomId: string,
    actorUserId: string,
    memberUserId: string,
    role: RoomRole
  ): void {
    this.commitMutation(() => super.addRoomMember(roomId, actorUserId, memberUserId, role),
      role === RoomRole.VIEWER ? () => {
        // Domain validation has completed. Check the prior durable role inside
        // the same transaction, so a new/reaffirmed viewer is not a downgrade.
        const room = roomId.trim(), member = memberUserId.trim();
        const prior = this.database.prepare("SELECT role FROM room_members WHERE room_id=? AND user_id=?").get(room,member);
        if (prior?.role === RoomRole.EDITOR) revokeHandoffExecutionsForRoomMember(this.database,room,member);
      } : undefined);
  }

  override removeRoomMember(roomId: string, actorUserId: string, memberUserId: string): RoomMemberRemoval {
    const removal=this.prepareRoomMemberRemoval(roomId,actorUserId,memberUserId);
    // No full snapshot replacement: delete exactly the membership row,
    // withdraw consent and revoke relevant existing permission grants
    // together. Failure leaves both memory and durable state untouched.
    withTransaction(this.database,()=>{
      this.database.prepare("DELETE FROM room_members WHERE room_id=? AND user_id=?")
        .run(removal.roomId,removal.memberUserId);
      this.database.prepare("UPDATE agent_sessions SET status=CASE WHEN status='created' THEN 'stopped' ELSE status END,messaging_enabled=0,updated_at=? WHERE room_id=? AND owner_user_id=? AND (messaging_enabled=1 OR status='created')")
        .run(removal.revokedAt,removal.roomId,removal.memberUserId);
      // The route's in-process queue cleanup can be interrupted after commit.
      // Tombstone durable receipts in both directions within this same room
      // membership transaction, so a restart and re-add cannot revive them.
      revokeHandoffExecutionsForRoomMember(this.database,removal.roomId,removal.memberUserId);
      this.database.prepare("UPDATE permission_grants SET revoked_at=? WHERE room_id=? AND revoked_at IS NULL AND ((principal_type='user' AND principal_id=?) OR (principal_type='session' AND principal_id IN (SELECT session_id FROM agent_sessions WHERE room_id=? AND owner_user_id=?)))")
        .run(removal.revokedAt,removal.roomId,removal.memberUserId,removal.roomId,removal.memberUserId);
      if(removal.auditEvent){
        const event=removal.auditEvent;
        this.database.prepare("INSERT INTO audit_events(event_id,room_id,actor_user_id,event_type,details_json,created_at) VALUES (?,?,?,?,?,?)")
          .run(event.eventId,event.roomId,event.actorUserId,event.eventType,JSON.stringify(event.details),event.createdAt);
      }
    });
    return this.applyRoomMemberRemoval(removal);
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

  override moveCreatedAgentSession(sessionId: string, actorUserId: string, destinationRoomId: string) {
    const move = this.prepareCreatedAgentSessionMove(sessionId, actorUserId, destinationRoomId);
    const snapshot = this.exportSnapshot();
    snapshot.sessions = snapshot.sessions.map((session) =>
      session.sessionId === move.sourceSession.sessionId ? move.sourceSession : session
    );
    snapshot.sessions.push(move.session);
    // Publish in memory only after the transaction commits both session rows.
    persistPlatformSnapshot(this.database, snapshot);
    return this.applyCreatedAgentSessionMove(move);
  }

  override updateSessionLabel(roomId: unknown, actorUserId: string, sessionId: unknown, input: unknown) {
    const result = this.prepareSessionLabelUpdate(roomId, actorUserId, sessionId, input);
    const {previous, session} = result;
    try {
      withTransaction(this.database, () => {
        if (result.changed) {
          // Exact previous durable row CAS. This path neither rewrites the snapshot nor touches authority ledgers.
          const changed = this.database.prepare("UPDATE agent_sessions SET label=?,updated_at=? WHERE session_id=? AND room_id=? AND owner_user_id=? AND provider=? AND label=? AND status=? AND messaging_enabled=? AND created_at=? AND updated_at=?")
            .run(session.label, session.updatedAt, previous.sessionId, previous.roomId, previous.ownerUserId, previous.provider,
              previous.label, previous.status, previous.messagingEnabled ? 1 : 0, previous.createdAt, previous.updatedAt);
          if (Number(changed.changes) !== 1) throw new Error("Session label write not confirmed.");
        }
        const row = this.database.prepare("SELECT session_id,room_id,owner_user_id,provider,label,status,messaging_enabled,created_at,updated_at FROM agent_sessions WHERE session_id=?").get(session.sessionId);
        if (!row || row.session_id !== session.sessionId || row.room_id !== session.roomId ||
            row.owner_user_id !== session.ownerUserId || row.provider !== session.provider || row.label !== session.label ||
            row.status !== session.status || row.messaging_enabled !== (session.messagingEnabled ? 1 : 0) ||
            row.created_at !== session.createdAt || row.updated_at !== session.updatedAt)
          throw new Error("Session label readback not confirmed.");
      });
    } catch { throw new PlatformError("Session label could not be saved; refresh before retrying.",503); }
    return this.applySessionLabelUpdate(result);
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
    // Invalid consent or a pending withdrawal must not restore the whole
    // snapshot and accidentally invalidate unrelated in-flight authorities.
    const prepared = this.prepareAgentMessaging(sessionId, actorUserId, enabled);
    return this.commitMutation(() => this.applyAgentMessaging(prepared));
  }

  override withdrawAgentMessagingConsent(sessionId: string, actorUserId: string): AgentSession {
    const prepared = this.prepareAgentMessaging(sessionId, actorUserId, false);
    try {
      withTransaction(this.database, () => {
        const updated = this.database.prepare("UPDATE agent_sessions SET messaging_enabled=0,updated_at=? WHERE session_id=? AND owner_user_id=?")
          .run(prepared.updatedAt, prepared.sessionId, prepared.ownerUserId);
        if (Number(updated.changes) !== 1) throw new Error("Explicit withdrawal session update was not confirmed.");
        this.revokeHandoffExecutionsForSession(prepared.sessionId);
      });
    } catch {
      // Do not mutate the durable projection or restore unrelated authority
      // epochs on rollback. Block only this affected session in this process.
      this.markPendingMessagingWithdrawal(prepared.sessionId);
      throw new PlatformError("Messaging withdrawal could not be saved; retry disabling consent.", 503);
    }
    return this.applyExplicitMessagingWithdrawal(prepared);
  }

  override sendAgentMessage(
    senderSessionId: string,
    recipientSessionId: string,
    actorUserId: string,
    body: string
  ): AgentMessage {
    // Denial is not a mutation. In particular a pending explicit withdrawal
    // must not reset authorization epochs of unrelated handoffs.
    this.validateAgentMessage(senderSessionId, recipientSessionId, actorUserId, body);
    // This is an append-only local message operation. Preserve the existing
    // domain validation and rollback fence, but do not rewrite unrelated rooms,
    // sessions, prior messages or template retry receipts for each new message.
    const before = this.exportSnapshot();
    try {
      const message = super.sendAgentMessage(senderSessionId, recipientSessionId, actorUserId, body);
      withTransaction(this.database, () => {
        const inserted = this.database.prepare(
          "INSERT INTO agent_messages(message_id,room_id,sender_session_id,recipient_session_id,body,created_at) VALUES (?,?,?,?,?,?)"
        ).run(message.messageId,message.roomId,message.senderSessionId,message.recipientSessionId,message.body,message.createdAt);
        const saved = this.database.prepare(
          "SELECT room_id,sender_session_id,recipient_session_id,body,created_at FROM agent_messages WHERE message_id=?"
        ).get(message.messageId);
        if (Number(inserted.changes) !== 1 || saved?.room_id !== message.roomId ||
            saved.sender_session_id !== message.senderSessionId || saved.recipient_session_id !== message.recipientSessionId ||
            saved.body !== message.body || saved.created_at !== message.createdAt) {
          throw new Error("Local agent message append could not be confirmed.");
        }
      });
      return message;
    } catch (error) {
      this.restoreSnapshot(before);
      throw error;
    }
  }
}

export class SQLiteActionPolicy extends ActionPolicy {
  constructor(store: InMemoryPlatformStore, private readonly database: DatabaseSync) {
    super(store);
    const snapshot = readActionPolicySnapshot(database);
    // A previous runtime's RUNNING record cannot prove whether its side effect
    // occurred. Preserve its key and turn it into an explicitly unknown outcome.
    // Commit the action and recovery audit event together before accepting calls.
    const now = nowIso();
    let changed = false;
    for (const action of snapshot.actions) {
      if (action.status !== ActionStatus.RUNNING) continue;
      changed = true;
      action.status = ActionStatus.UNVERIFIED;
      action.evidenceRef = null;
      action.errorCode = "runtime_restart_outcome_unknown";
      action.updatedAt = now;
      snapshot.auditEvents.push({
        eventId: newId("audit"),
        roomId: action.roomId,
        actorUserId: "system:runtime-recovery",
        eventType: "action.unverified",
        details: {
          action_id: action.actionId,
          status: action.status,
          evidence_ref: null,
          error_code: action.errorCode,
          reason: "runtime_restart",
        },
        createdAt: now,
      });
    }
    if (changed) persistActionPolicySnapshot(database, snapshot);
    this.restoreSnapshot(snapshot);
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

  protected override persistAuthorizationAudit(event: Readonly<AuditEvent>): void {
    withTransaction(this.database, () => {
      // A decision only appends this audit row. Never replay grants, actions
      // or earlier audit INSERTs (including their triggers) on authorization.
      this.database.prepare(
        "INSERT INTO audit_events(event_id, room_id, actor_user_id, event_type, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(event.eventId, event.roomId, event.actorUserId, event.eventType,
        JSON.stringify(event.details), event.createdAt);
    });
  }

  override beginActionOnce(params: BeginActionInput): BeginActionResult {
    return this.commitMutation(() => super.beginActionOnce(params));
  }

  override finishAction(params: {
    actionId: string;
    actorUserId: string;
    status: ActionStatus;
    evidenceRef?: string | null;
    errorCode?: string | null;
    clientReported?: boolean;
  }): ActionRecord {
    return this.commitMutation(() => super.finishAction(params));
  }
}
