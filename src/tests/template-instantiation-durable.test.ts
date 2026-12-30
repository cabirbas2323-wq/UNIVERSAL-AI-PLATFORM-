import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { WorkspaceRole } from "../platform/models.js";
import { InMemoryPlatformStore, TEMPLATE_RETRY_CAPACITY, TEMPLATE_RETRY_TTL_MS } from "../platform/store.js";
import { createLocalSQLiteSnapshot, restoreLocalSQLiteSnapshot, validateLocalSQLiteSnapshot } from "../platform/sqlite-snapshot.js";

const selectedRooms = [{ key: "assets", name: "Media Assets" }, { key: "review", name: "Export Review" }];
const inputFor = (workspaceId: string, actorUserId = "owner", idempotencyKey = "video-job") => ({
  workspaceId, actorUserId, idempotencyKey, templateVersionId: "video-editing@1", selectedRooms,
});

test("template receipt and original batch survive SQLite restart and independent backup/restore", () => {
  const dir = mkdtempSync(join(tmpdir(), "uap-template-receipt-"));
  const path = join(dir, "main.sqlite"), backup = join(dir, "backup.sqlite"), restored = join(dir, "restore.sqlite");
  let store = new SQLitePlatformStore(path);
  try {
    const ws = store.createWorkspace("test", "owner");
    store.addWorkspaceMember(ws.workspaceId, "owner", "editor", WorkspaceRole.EDITOR);
    const input = inputFor(ws.workspaceId, "editor");
    const first = store.instantiateTemplate(input);
    assert.equal(first.replayed, false);
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM template_instantiation_retries").get()?.n, 1);
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM rooms").get()?.n, 2);
    const expires = store.database.prepare("SELECT expires_at FROM template_instantiation_retries").get()?.expires_at;
    createLocalSQLiteSnapshot(path, backup);
    store.close();
    store = new SQLitePlatformStore(path);
    assert.deepEqual(store.instantiateTemplate(input), { rooms: first.rooms, replayed: true });
    assert.equal(store.database.prepare("SELECT expires_at FROM template_instantiation_retries").get()?.expires_at, expires);
    assert.throws(() => store.instantiateTemplate({ ...input, selectedRooms: [selectedRooms[0]] }), { statusCode: 409 });
    assert.throws(() => store.instantiateTemplate({ ...input, templateVersionId: "video-editing@2" }), { statusCode: 409 });
    assert.equal(store.instantiateTemplate(inputFor(ws.workspaceId)).replayed, false);
    store.addWorkspaceMember(ws.workspaceId, "owner", "editor", WorkspaceRole.VIEWER);
    assert.throws(() => store.instantiateTemplate(input), { statusCode: 403 });
    store.addWorkspaceMember(ws.workspaceId, "owner", "editor", WorkspaceRole.EDITOR);
    store.close();
    store = new SQLitePlatformStore(path);
    assert.throws(() => store.instantiateTemplate(input), { statusCode: 409 });
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM rooms").get()?.n, 4);
    restoreLocalSQLiteSnapshot(backup, restored);
    const independent = new SQLitePlatformStore(restored);
    try {
      assert.deepEqual(independent.instantiateTemplate(input), { rooms: first.rooms, replayed: true });
      assert.equal(independent.database.prepare("SELECT count(*) AS n FROM rooms").get()?.n, 2);
    } finally { independent.close(); }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("template receipt persistence failure rolls back both the room batch and the retry key", () => {
  const store = new SQLitePlatformStore(":memory:");
  try {
    const ws = store.createWorkspace("test", "owner");
    const input = inputFor(ws.workspaceId);
    store.database.exec("CREATE TRIGGER fixture_failure BEFORE INSERT ON template_instantiation_retries BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
    assert.throws(() => store.instantiateTemplate(input), /fixture/);
    assert.deepEqual(store.listRooms(ws.workspaceId, "owner"), []);
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM rooms").get()?.n, 0);
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM room_members").get()?.n, 0);
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM template_instantiation_retries").get()?.n, 0);
    store.database.exec("DROP TRIGGER fixture_failure");
    const result = store.instantiateTemplate(input);
    assert.equal(result.replayed, false);
    assert.deepEqual(store.instantiateTemplate(input), { ...result, replayed: true });
  } finally { store.close(); }
});

test("template retry TTL is fixed and capacity fails closed without eviction", () => {
  const store = new InMemoryPlatformStore();
  const ws = store.createWorkspace("test", "owner");
  const input = inputFor(ws.workspaceId);
  const priorNow = Date.now;
  const start = priorNow();
  try {
    Date.now = () => start;
    const first = store.instantiateTemplate(input);
    Date.now = () => start + TEMPLATE_RETRY_TTL_MS - 1;
    assert.deepEqual(store.instantiateTemplate(input), { ...first, replayed: true });
    const snapshot = store.exportSnapshot();
    // Synthetic receipts test capacity without creating 2,048 unnecessary rooms.
    const receipt = snapshot.templateInstantiationRetries[0];
    snapshot.templateInstantiationRetries = Array.from({ length: TEMPLATE_RETRY_CAPACITY }, (_, i) => ({
      ...receipt, idempotencyKey: i === 0 ? input.idempotencyKey : "fixture-" + i,
    }));
    store.restoreSnapshot(snapshot);
    assert.throws(() => store.instantiateTemplate({ ...input, idempotencyKey: "over-capacity" }), { statusCode: 429 });
    assert.equal(store.listRooms(ws.workspaceId, "owner").length, 2);
    assert.deepEqual(store.instantiateTemplate(input), { ...first, replayed: true });
    Date.now = () => start + TEMPLATE_RETRY_TTL_MS;
    const next = store.instantiateTemplate(input);
    assert.equal(next.replayed, false);
    assert.notDeepEqual(next.rooms, first.rooms);
    assert.equal(store.exportSnapshot().templateInstantiationRetries.length, 1);
  } finally { Date.now = priorNow; }
});

test("canonical v1 backup remains v1 and existing runtime data migrates atomically through v8", () => {
  const dir = mkdtempSync(join(tmpdir(), "uap-template-migration-"));
  const path = join(dir, "legacy.sqlite"), backup = join(dir, "legacy-backup.sqlite");
  let store = new SQLitePlatformStore(path);
  try {
    const ws = store.createWorkspace("old", "owner");
    const room = store.createRoom(ws.workspaceId, "owner", "legacy room");
    // Recreate exact historical v1 schema (remove all later additions).
    store.database.exec("DROP TABLE room_reference_links; DROP TABLE room_private_notes; DROP TABLE room_tasks; DROP TABLE room_repository_links; DROP TABLE room_profiles; DROP TABLE handoff_execution_records; DROP TABLE template_instantiation_retries; DELETE FROM schema_migrations WHERE version>1;");
    store.close();
    assert.equal(validateLocalSQLiteSnapshot(path).schemaVersion, 1);
    assert.equal(createLocalSQLiteSnapshot(path, backup).schemaVersion, 1);
    store = new SQLitePlatformStore(path);
    assert.equal(store.getRoom(room.roomId, "owner").name, "legacy room");
    assert.deepEqual(store.database.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map(x => x.version), [1,2,3,4,5,6,7,8]);
    assert.equal(validateLocalSQLiteSnapshot(path).schemaVersion, 8);
    assert.equal(validateLocalSQLiteSnapshot(backup).schemaVersion, 1);
    assert.equal(store.instantiateTemplate(inputFor(ws.workspaceId)).replayed, false);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
