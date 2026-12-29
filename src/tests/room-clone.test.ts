import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ActionPolicy, PermissionEffect, PrincipalType } from "../platform/security.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";

process.env.NODE_ENV = "test";
delete process.env.UAP_LOCAL_AUTH_JSON;
const { app, store, policy, mcpManager } = await import("../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
const address = server.address();
if (!address || typeof address === "string") throw new Error("room clone fixture listener failed");
const base = `http://127.0.0.1:${address.port}`;
const operation = (hex: string) => "room_" + hex.repeat(32).slice(0, 32);
const post = (roomId: string, body: unknown, actor: string, query = "") => fetch(
  base + "/api/rooms/" + encodeURIComponent(roomId) + "/clone-empty" + query,
  { method: "POST", headers: { "content-type": "application/json", "x-actor-user-id": actor }, body: JSON.stringify(body) },
);
after(async () => {
  await mcpManager.stopAll();
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test("blank clone is exact, independent, owner-only, same-workspace and strict", async () => {
  const owner = "room_clone_workspace_owner", editor = "room_clone_editor", viewer = "room_clone_viewer", outsider = "room_clone_outsider";
  const ws = store.createWorkspace("Clone fixture", owner);
  store.addWorkspaceMember(ws.workspaceId, owner, editor, WorkspaceRole.EDITOR);
  store.addWorkspaceMember(ws.workspaceId, owner, viewer, WorkspaceRole.EDITOR);
  const source = store.createRoom(ws.workspaceId, editor, "Source room", { templateId: "research@1" });
  store.addRoomMember(source.roomId, editor, viewer, RoomRole.EDITOR);
  store.updateRoomProfile(source.roomId, editor, { name: source.name, description: "PRIVATE_SYNTHETIC_INSTRUCTIONS", expectedRevision: 0 });
  store.addRoomRepository(source.roomId, editor, { url: "https://github.com/example/private-fixture", kind: "repo" });
  store.createAgentSession(source.roomId, editor, "codex", "PRIVATE_SYNTHETIC_SESSION_LABEL");
  policy.grantActionPermission({ roomId: source.roomId, actorUserId: editor, principalType: PrincipalType.USER,
    principalId: editor, resourceType: "synthetic_resource", resourceId: "private-fixture", operation: "use",
    effect: PermissionEffect.ALLOW });

  const id = operation("a");
  const response = await post(source.roomId, { operationId: id, name: "Kopya oda" }, editor);
  assert.equal(response.status, 201);
  const payload = await response.json() as { operationId: string; room: Record<string, unknown> };
  assert.deepEqual(Object.keys(payload).sort(), ["operationId", "room"]);
  assert.equal(payload.operationId, id);
  assert.deepEqual(Object.keys(payload.room).sort(), ["createdAt", "name", "ownerUserId", "roomId", "templateId", "workspaceId"]);
  assert.deepEqual(payload.room, store.getRoom(id, editor));
  assert.equal(payload.room.roomId, id);
  assert.equal(payload.room.workspaceId, ws.workspaceId);
  assert.equal(payload.room.name, "Kopya oda");
  assert.equal(payload.room.ownerUserId, editor);
  assert.equal(payload.room.templateId, "research@1");
  assert.equal(store.isRoomMember(id, editor), true);
  assert.equal(store.isRoomMember(id, owner), false);
  assert.equal(store.isRoomMember(id, viewer), false);
  assert.deepEqual(store.listRoomSessions(id, editor), []);
  assert.deepEqual(store.getRoomProfile(id, editor), { roomId: id, name: "Kopya oda", description: "", revision: 0 });
  assert.deepEqual(store.listRoomRepositories(id, editor), []);
  assert.deepEqual(policy.listActionPermissionGrants(id, editor), []);
  assert.doesNotMatch(JSON.stringify(payload), /PRIVATE_SYNTHETIC|private-fixture/);

  const before = store.listRooms(ws.workspaceId, editor).length;
  assert.equal((await post(source.roomId, { operationId: id, name: "Kopya oda" }, editor)).status, 409);
  assert.equal(store.listRooms(ws.workspaceId, editor).length, before, "same operation/room ID cannot create a second room");

  const unknownSource = store.createRoom(ws.workspaceId, editor, "Unknown category", { templateId: "private-category@900" });
  const unknown = await post(unknownSource.roomId, { operationId: operation("b"), name: "Özel oda" }, editor);
  assert.equal(unknown.status, 201);
  assert.equal((await unknown.json() as { room: { templateId: string | null } }).room.templateId, null);

  assert.equal((await post(source.roomId, { operationId: operation("c"), name: "Başka oda", workspaceId: "elsewhere" }, editor)).status, 400);
  assert.equal((await post(source.roomId, { operationId: "room_ABC", name: "Geçersiz" }, editor)).status, 400);
  assert.equal((await post(source.roomId, { operationId: operation("d"), name: "query yok" }, editor, "?workspaceId=elsewhere")).status, 400);
  assert.equal((await post(source.roomId, { operationId: operation("e"), name: "Ü".repeat(121) }, editor)).status, 400);

  const noRoomOwner = await post(source.roomId, { operationId: operation("f"), name: "Editor değil" }, viewer);
  assert.equal(noRoomOwner.status, 403);
  const otherWs = store.createWorkspace("Other workspace", outsider);
  assert.notEqual(otherWs.workspaceId, ws.workspaceId);
  assert.equal((await post(source.roomId, { operationId: operation("1"), name: "Cross workspace" }, outsider)).status, 403);

  const downgraded = store.createRoom(ws.workspaceId, viewer, "Downgraded source");
  store.addWorkspaceMember(ws.workspaceId, owner, viewer, WorkspaceRole.VIEWER);
  assert.equal((await post(downgraded.roomId, { operationId: operation("2"), name: "No write authority" }, viewer)).status, 403);
});

test("unknown and duplicate operation ids are never silently treated as a fresh clone", async () => {
  const actor = "room_clone_retry_owner";
  const ws = store.createWorkspace("Retry fixture", actor);
  const source = store.createRoom(ws.workspaceId, actor, "Retry source", { templateId: "custom@88" });
  const id = operation("3");
  const first = await post(source.roomId, { operationId: id, name: "Retry copy" }, actor);
  assert.equal(first.status, 201);
  const duplicate = await post(source.roomId, { operationId: id, name: "Retry copy" }, actor);
  assert.equal(duplicate.status, 409);
  const rooms = store.listRooms(ws.workspaceId, actor).filter(room => room.roomId === id);
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].templateId, null);
});

test("SQLite createRoom transaction persists only the new room and sole owner membership", async () => {
  const directory = await mkdtemp(join(tmpdir(), "uap-room-clone-"));
  const databasePath = join(directory, "fixture.sqlite");
  let sqlite: SQLitePlatformStore | undefined;
  try {
    const actor = "room_clone_sqlite_owner";
    sqlite = new SQLitePlatformStore(databasePath);
    const ws = sqlite.createWorkspace("SQLite clone", actor);
    const source = sqlite.createRoom(ws.workspaceId, actor, "Source", { templateId: "research@1" });
    sqlite.updateRoomProfile(source.roomId, actor, { name: "Source", description: "PRIVATE_SYNTHETIC_DESCRIPTION", expectedRevision: 0 });
    sqlite.createAgentSession(source.roomId, actor, "codex", "PRIVATE_SYNTHETIC_SESSION");
    const id = operation("4");
    const clone = sqlite.createRoom(ws.workspaceId, actor, "Independent", { roomId: id, templateId: "research@1" });
    sqlite.close(); sqlite = new SQLitePlatformStore(databasePath);
    assert.deepEqual(sqlite.getRoom(id, actor), clone);
    assert.deepEqual(sqlite.listRoomSessions(id, actor), []);
    assert.deepEqual(sqlite.getRoomProfile(id, actor), { roomId: id, name: "Independent", description: "", revision: 0 });
    assert.equal(sqlite.isRoomMember(id, actor), true);
  } finally {
    sqlite?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
