import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SQLitePlatformStore, SQLiteActionPolicy } from "../platform/sqlite.js";
import { RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";
import { ActionStatus, PermissionEffect, PrincipalType } from "../platform/security.js";
import {
  createLocalSQLiteSnapshot, restoreLocalSQLiteSnapshot, validateLocalSQLiteSnapshot,
  SQLiteSnapshotError,
} from "../platform/sqlite-snapshot.js";

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
function errorCode(fn: () => unknown, code: string) {
  assert.throws(fn, e => e instanceof SQLiteSnapshotError && e.code === code);
}
test("verified snapshot captures committed live WAL, restores rooms/messages/actions/audit independently", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-snapshot-test-"));
  const source = join(directory, "source.sqlite"), backup = join(directory, "backup's copy.sqlite");
  const restored = join(directory, "restored.sqlite");
  const store = new SQLitePlatformStore(source);
  try {
    const policy = new SQLiteActionPolicy(store, store.database);
    const ws = store.createWorkspace("Synthetic workspace", "alice", { workspaceId: "test_ws" });
    store.addWorkspaceMember(ws.workspaceId, "alice", "bob", WorkspaceRole.EDITOR);
    const room = store.createRoom(ws.workspaceId, "alice", "Synthetic room", { roomId: "test_room" });
    store.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);
    const a = store.createAgentSession(room.roomId, "alice", "codex", "A", { sessionId: "test_a" });
    const b = store.createAgentSession(room.roomId, "bob", "claude", "B", { sessionId: "test_b" });
    for (const [id, actor] of [[a.sessionId, "alice"], [b.sessionId, "bob"]] as const) {
      store.updateAgentSessionStatus(id, actor, SessionStatus.CONNECTING);
      store.updateAgentSessionStatus(id, actor, SessionStatus.READY);
      store.setAgentMessaging(id, actor, true);
    }
    store.sendAgentMessage(a.sessionId, b.sessionId, "alice", "synthetic message");
    const request = {
      roomId: room.roomId, actorUserId: "alice", principalType: PrincipalType.USER,
      principalId: "alice", resourceType: "test", resourceId: "test_resource", operation: "read",
      idempotencyKey: "synthetic_once",
    };
    const grant = policy.grantActionPermission({ ...request, effect: PermissionEffect.ALLOW });
    const { action } = policy.beginActionOnce(request); // recovery should mark unverified on opening restore
    assert.equal(action.status, ActionStatus.RUNNING);
    assert.ok(existsSync(source + "-wal"));
    const oldHash = digest(source);
    const result = createLocalSQLiteSnapshot(source, backup);
    assert.equal(result.schemaVersion, 7);
    assert.equal(result.integrity, "ok");
    assert.ok(result.bytes > 0);
    assert.equal(digest(source), oldHash, "source main-file bytes changed during read-only snapshot");
    assert.equal(existsSync(backup + "-wal"), false);
    assert.equal(existsSync(backup + "-shm"), false);
    if (process.platform !== "win32") assert.equal(statSync(backup).mode & 0o077, 0);
    assert.equal(store.listAgentMessages(b.sessionId, "bob")[0]?.body, "synthetic message");
    assert.equal(policy.beginActionOnce(request).action.status, ActionStatus.RUNNING);
    store.createRoom(ws.workspaceId, "alice", "After backup", { roomId: "later_room" });
    const backupHash = digest(backup);
    assert.deepEqual(validateLocalSQLiteSnapshot(backup), { schemaVersion: 7, integrity: "ok", foreignKeys: "ok" });
    restoreLocalSQLiteSnapshot(backup, restored);
    assert.equal(digest(backup), backupHash);
    const reopened = new SQLitePlatformStore(restored);
    try {
      const recovered = new SQLiteActionPolicy(reopened, reopened.database);
      assert.equal(reopened.listRooms(ws.workspaceId, "bob").map(r => r.roomId).join(","), room.roomId);
      assert.equal(reopened.listAgentMessages(b.sessionId, "bob")[0]?.body, "synthetic message");
      assert.equal(reopened.getAgentSession(a.sessionId, "alice").status, SessionStatus.FAILED);
      assert.equal(recovered.listActionPermissionGrants(room.roomId, "alice")[0]?.grantId, grant.grantId);
      const replay = recovered.beginActionOnce(request);
      assert.equal(replay.created, false);
      assert.equal(replay.action.actionId, action.actionId);
      assert.equal(replay.action.status, ActionStatus.UNVERIFIED);
      const events = recovered.listAuditEvents(room.roomId, "alice");
      assert.ok(events.some(e => e.eventType === "action.started"));
      assert.ok(events.some(e => e.eventType === "action.unverified"));
    } finally { reopened.close(); }
    assert.equal(digest(backup), backupHash, "restored DB runtime mutated backup");
    assert.equal(store.listRooms(ws.workspaceId, "alice").length, 2, "live source independent");
    assert.equal(readdirSync(directory).some(name => name.startsWith(".uap-snapshot-")), false);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("backup and restore refuse overwrite, source alias, dangling symlinks and stale SQLite sidecars", () => {
  const dir = mkdtempSync(join(tmpdir(), "uap-snapshot-reject-"));
  const source = join(dir, "source.sqlite"), existing = join(dir, "existing.sqlite");
  const store = new SQLitePlatformStore(source);
  try {
    writeFileSync(existing, "preserve me");
    errorCode(() => createLocalSQLiteSnapshot(source, existing), "destination");
    errorCode(() => restoreLocalSQLiteSnapshot(source, existing), "destination");
    errorCode(() => createLocalSQLiteSnapshot(source, source), "destination");
    assert.equal(readFileSync(existing, "utf8"), "preserve me");
    const target = join(dir, "stale.sqlite");
    writeFileSync(target + "-wal", "must not touch");
    errorCode(() => createLocalSQLiteSnapshot(source, target), "destination");
    assert.equal(readFileSync(target + "-wal", "utf8"), "must not touch");
    assert.equal(existsSync(target), false);
    if (process.platform !== "win32") {
      const alias = join(dir, "alias.sqlite");
      symlinkSync(source, alias);
      errorCode(() => validateLocalSQLiteSnapshot(alias), "source");
      const dangling = join(dir, "dangling.sqlite");
      symlinkSync(join(dir, "missing.sqlite"), dangling);
      errorCode(() => createLocalSQLiteSnapshot(source, dangling), "destination");
    }
    errorCode(() => createLocalSQLiteSnapshot(source, join(dir, "missing-dir", "out.sqlite")), "destination");
    errorCode(() => validateLocalSQLiteSnapshot(join(dir, "absent.sqlite")), "source");
    assert.equal(existsSync(join(dir, "absent.sqlite")), false);
  } finally {
    store.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test("reject corrupt, unsupported-version, incomplete and unknown-schema databases without publishing", () => {
  const dir = mkdtempSync(join(tmpdir(), "uap-snapshot-invalid-"));
  try {
    const out = join(dir, "out.sqlite");
    const corrupt = join(dir, "corrupt.sqlite");
    writeFileSync(corrupt, "not a database: synthetic secret fixture");
    const oldHash = digest(corrupt);
    errorCode(() => createLocalSQLiteSnapshot(corrupt, out), "integrity");
    assert.equal(digest(corrupt), oldHash);
    assert.equal(existsSync(out), false);
    assert.throws(() => validateLocalSQLiteSnapshot(corrupt), e =>
      e instanceof SQLiteSnapshotError && !e.message.includes("secret fixture"));
    for (const [name, mutation] of [
      ["version", "UPDATE schema_migrations SET version=8 WHERE version=7"],
      ["missing", "DROP TABLE audit_events"],
      ["unknown", "CREATE TABLE unrelated_private_table(content TEXT)"],
    ]) {
      const path = join(dir, name + ".sqlite");
      const store = new SQLitePlatformStore(path);
      store.database.exec(mutation);
      store.close();
      const before = digest(path);
      errorCode(() => createLocalSQLiteSnapshot(path, out), "schema");
      assert.equal(existsSync(out), false);
      assert.equal(digest(path), before);
    }
    const incomplete = join(dir, "stamp-only.sqlite");
    const db = new DatabaseSync(incomplete);
    db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY); INSERT INTO schema_migrations VALUES (1);");
    db.close();
    errorCode(() => validateLocalSQLiteSnapshot(incomplete), "schema");
    assert.equal(readdirSync(dir).some(name => name.startsWith(".uap-snapshot-")), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("foreign-key violations fail snapshot validation even when SQLite integrity passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "uap-snapshot-integrity-"));
  try {
    const path = join(dir, "invalid.sqlite");
    const store = new SQLitePlatformStore(path);
    store.database.exec("PRAGMA foreign_keys=OFF; INSERT INTO workspace_members VALUES ('missing', 'synthetic', 'owner');");
    store.close();
    const out = join(dir, "out.sqlite");
    errorCode(() => createLocalSQLiteSnapshot(path, out), "integrity");
    assert.equal(existsSync(out), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("canonical v7 schema with corrupt room repository metadata is rejected by snapshot before publication",()=>{
 const dir=mkdtempSync(join(tmpdir(),"uap-snapshot-v5-repo-"));
 const path=join(dir,"source.sqlite"),target=join(dir,"target.sqlite");
 const store=new SQLitePlatformStore(path);
 try{
  const ws=store.createWorkspace("Synthetic workspace","owner");
  const room=store.createRoom(ws.workspaceId,"owner","Synthetic room");
  const {link}=store.addRoomRepository(room.roomId,"owner",{url:"https://github.com/example/project",kind:"repo"});
  assert.equal(validateLocalSQLiteSnapshot(path).schemaVersion,7);
  store.database.prepare("UPDATE room_repository_links SET url=? WHERE link_id=?").run("https://github.com/invalid--owner/repo",link.linkId);
  assert.equal(store.database.prepare("PRAGMA integrity_check(1)").get()?.integrity_check,"ok");
  assert.equal(store.database.prepare("PRAGMA foreign_key_check").get(),undefined);
  errorCode(()=>validateLocalSQLiteSnapshot(path),"integrity");
  errorCode(()=>createLocalSQLiteSnapshot(path,target),"integrity");
  assert.equal(existsSync(target),false);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
