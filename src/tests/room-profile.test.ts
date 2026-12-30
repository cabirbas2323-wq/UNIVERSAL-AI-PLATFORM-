import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { createLocalSQLiteSnapshot, validateLocalSQLiteSnapshot } from "../platform/sqlite-snapshot.js";

process.env.NODE_ENV = "test";
const { app, store, policy } = await import("../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
const address = server.address();
if (!address || typeof address === "string") throw new Error("No test port");
const port = address.port;
function request(url: string, actor: string, method = "GET", body?: unknown) {
  return fetch("http://127.0.0.1:" + port + "/api/" + url, {
    method,
    headers: { "x-actor-user-id": actor, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const change = { name: "Oyun mekaniği", description: "Hareket\nve kontroller", expectedRevision: 0 };

test("room profile requires owner and current workspace write access, including after a stale read", async () => {
  const { workspaceId } = store.createWorkspace("Profile", "admin");
  store.addWorkspaceMember(workspaceId, "admin", "creator", WorkspaceRole.EDITOR);
  store.addWorkspaceMember(workspaceId, "admin", "observer", WorkspaceRole.VIEWER);
  const room = store.createRoom(workspaceId, "creator", "Original");
  store.addRoomMember(room.roomId, "creator", "admin", RoomRole.EDITOR);
  store.addRoomMember(room.roomId, "creator", "observer", RoomRole.VIEWER);
  const url = "rooms/" + room.roomId + "/profile";
  const original = { roomId: room.roomId, name: "Original", description: "", revision: 0 };
  const read = await request(url, "creator");
  assert.equal(read.headers.get("cache-control"), "no-store");
  assert.deepEqual(await read.json(), original);
  assert.equal((await request(url, "outsider")).status, 403);
  for (const actor of ["observer", "admin", "outsider"]) {
    assert.equal((await request(url, actor, "PATCH", change)).status, 403);
  }
  store.addWorkspaceMember(workspaceId, "admin", "creator", WorkspaceRole.VIEWER);
  assert.equal((await request(url, "creator", "PATCH", change)).status, 403);
  assert.deepEqual(await (await request(url, "observer")).json(), original);
  store.addWorkspaceMember(workspaceId, "admin", "creator", WorkspaceRole.EDITOR);
  const results = await Promise.all(
    [change, { ...change, name: "Eşzamanlı" }].map((body) => request(url, "creator", "PATCH", body)),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const saved = await results.find((r) => r.status === 200)!.json();
  assert.equal(saved.revision, 1);
  assert.equal(saved.description, change.description);
  assert.deepEqual(await (await request(url, "observer")).json(), saved);
  assert.equal((await request(url, "creator", "PATCH", change)).status, 409);
  assert.equal(store.getRoom(room.roomId, "creator").ownerUserId, "creator");
  assert.equal(store.getRoom(room.roomId, "creator").templateId, null);
});

test("profile rejects extra authority fields, control characters, invalid revisions and overlong values", async () => {
  const ws = store.createWorkspace("Validation", "alice");
  const room = store.createRoom(ws.workspaceId, "alice", "Old");
  const url = "rooms/" + room.roomId + "/profile";
  for (const delta of [
    { name: " " },
    { name: "n".repeat(121) },
    { name: "a\nb" },
    { name: "a\u202eb" },
    { description: "a\0b" },
    { description: "\ud800" },
    { description: 1 },
    { description: "d".repeat(1001) },
    { templateId: "testing@1" },
    { ownerUserId: "other" },
    { roomId: "elsewhere" },
    { expectedRevision: -1 },
    { expectedRevision: 1.5 },
    { expectedRevision: "0" },
    { expectedRevision: null },
  ])
    assert.equal((await request(url, "alice", "PATCH", { ...change, ...delta })).status, 400);
  assert.equal((await request(url, "alice", "PATCH", { name: "No revision" })).status, 400);
  assert.equal(store.getRoomProfile(room.roomId, "alice").revision, 0);
  const same = await request(url, "alice", "PATCH", { name: " Old ", description: "", expectedRevision: 0 });
  assert.equal((await same.json()).revision, 0);
});

test("game template is data only, keyed retry does not duplicate rooms or undo a rename", async () => {
  const ws = store.createWorkspace("Game", "designer");
  store.addWorkspaceMember(ws.workspaceId, "designer", "viewer", WorkspaceRole.VIEWER);
  const endpoint = "workspaces/" + ws.workspaceId + "/room-templates/game-development@1/instantiate";
  const body = { idempotencyKey: "dashboard.game-development.v1" };
  assert.equal((await request(endpoint, "viewer", "POST", body)).status, 403);
  assert.equal(
    (await request(endpoint, "designer", "POST", { ...body, roomKeys: ["playtest", "playtest"] })).status,
    400,
  );
  const created = await request(endpoint, "designer", "POST", body);
  assert.equal(created.status, 201);
  const data = await created.json();
  assert.equal(data.templateId, "game-development@1");
  assert.deepEqual(
    data.rooms.map((r: { name: string }) => r.name),
    ["Yazılım Odası", "Tasarım Odası", "Test Odası", "Hata Düzeltme Odası"],
  );
  assert.deepEqual(data.requiredResources, []);
  for (const flag of ["agentSessionsCreated", "resourcesBound", "permissionsGranted"])
    assert.equal(data[flag], false);
  assert.equal(
    new Set(data.capabilityHints.map((hint: { recommendedAgentRole: string }) => hint.recommendedAgentRole))
      .size,
    4,
  );
  for (const room of data.rooms) {
    assert.deepEqual(store.listRoomSessions(room.roomId, "designer"), []);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId, "designer"), []);
  }
  const replay = await request(endpoint, "designer", "POST", body);
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).rooms, data.rooms);
  const id = data.rooms[0].roomId;
  const updated = await request("rooms/" + id + "/profile", "designer", "PATCH", change);
  assert.equal(updated.status, 200);
  assert.equal((await request(endpoint, "designer", "POST", body)).status, 409);
  assert.equal(store.listRooms(ws.workspaceId, "designer").length, 4);
  assert.equal(store.getRoom(id, "designer").name, change.name);
  assert.equal(store.getRoom(id, "designer").templateId, "game-development@1");
});

test("canonical v2 database retains receipts through v7; profiles survive backup, restart and write failure", () => {
  const dir = mkdtempSync(join(tmpdir(), "uap-profile-"));
  const path = join(dir, "main.sqlite"),
    backup = join(dir, "backup.sqlite"),
    legacy = join(dir, "legacy.sqlite");
  let db = new SQLitePlatformStore(path);
  try {
    const { workspaceId } = db.createWorkspace("Legacy", "owner");
    const input = {
      workspaceId,
      actorUserId: "owner",
      templateVersionId: "testing@1",
      idempotencyKey: "key",
      selectedRooms: [{ key: "execution", name: "Test Execution" }],
    };
    const id = db.instantiateTemplate(input).rooms[0].roomId;
    db.database.exec("DROP TABLE room_reference_links; DROP TABLE room_private_notes; DROP TABLE room_tasks; DROP TABLE room_repository_links; DROP TABLE room_profiles; DROP TABLE handoff_execution_records; DELETE FROM schema_migrations WHERE version>2");
    db.close();
    assert.equal(createLocalSQLiteSnapshot(path, legacy).schemaVersion, 2);
    db = new SQLitePlatformStore(path);
    assert.equal(validateLocalSQLiteSnapshot(path).schemaVersion, 8);
    assert.equal(validateLocalSQLiteSnapshot(legacy).schemaVersion, 2);
    assert.equal(db.instantiateTemplate(input).replayed, true);
    const saved = db.updateRoomProfile(id, "owner", change);
    db.database.exec(
      "CREATE TRIGGER fail_profile BEFORE INSERT ON room_profiles BEGIN SELECT RAISE(ABORT,'profile fixture'); END;",
    );
    assert.throws(
      () => db.updateRoomProfile(id, "owner", { ...change, name: "Rollback", expectedRevision: 1 }),
      /profile fixture/,
    );
    assert.deepEqual(db.getRoomProfile(id, "owner"), saved);
    db.database.exec("DROP TRIGGER fail_profile");
    assert.equal(createLocalSQLiteSnapshot(path, backup).schemaVersion, 8);
    db.close();
    for (const location of [path, backup]) {
      db = new SQLitePlatformStore(location);
      assert.deepEqual(db.getRoomProfile(id, "owner"), saved);
      assert.throws(() => db.updateRoomProfile(id, "owner", change), { statusCode: 409 });
      const cleared = db.updateRoomProfile(id, "owner", { ...change, description: "", expectedRevision: 1 });
      assert.equal(cleared.description, "");
      assert.equal(cleared.revision, 2);
      db.close();
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
