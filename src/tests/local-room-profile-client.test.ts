import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "node:http";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/index.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";

process.env.NODE_ENV = "test";
const { app, store } = await import("../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>(resolve => server.once("listening", resolve));
after(() => new Promise<void>(resolve => server.close(() => resolve())));
const address = server.address();
if (!address || typeof address === "string") throw new Error("No test port");
const baseUrl = `http://127.0.0.1:${address.port}`;
const client = (actorId: string) => new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId } });

test("local HTTP profile SDK scopes reads and revision guarded writes to the selected room", async () => {
  const workspace = store.createWorkspace("SDK profile fixture", "profile-admin");
  store.addWorkspaceMember(workspace.workspaceId, "profile-admin", "profile-owner", WorkspaceRole.EDITOR);
  store.addWorkspaceMember(workspace.workspaceId, "profile-admin", "profile-viewer", WorkspaceRole.VIEWER);
  const room = store.createRoom(workspace.workspaceId, "profile-owner", "Initial room");
  store.addRoomMember(room.roomId, "profile-owner", "profile-viewer", RoomRole.VIEWER);
  const owner = client("profile-owner");
  assert.deepEqual(await owner.getRoomProfile(room.roomId), {
    roomId: room.roomId, name: "Initial room", description: "", revision: 0,
  });
  assert.equal((await client("profile-viewer").getRoomProfile(room.roomId)).roomId, room.roomId);
  await assert.rejects(client("profile-viewer").updateRoomProfile(room.roomId, {
    name: "Denied", description: "", expectedRevision: 0,
  }), e => e instanceof LocalRoomClientError && e.code === "http" && e.status === 403);

  const updated = await owner.updateRoomProfile(room.roomId, {
    name: "Saved room", description: "synthetic profile text", expectedRevision: 0,
  });
  assert.deepEqual(updated, { roomId: room.roomId, status: "verified", profile: {
    roomId: room.roomId, name: "Saved room", description: "synthetic profile text", revision: 1,
  } });
  await assert.rejects(owner.updateRoomProfile(room.roomId, {
    name: "Stale write", description: "", expectedRevision: 0,
  }), e => e instanceof LocalRoomClientError && e.code === "profile_conflict");
  assert.equal((await owner.getRoomProfile(room.roomId)).name, "Saved room");
  await assert.rejects(owner.getRoomProfile(`${room.roomId}-wrong`), e =>
    e instanceof LocalRoomClientError && e.code === "http" && e.status === 404);
  await assert.rejects(owner.updateRoomProfile(room.roomId, {
    name: "Bad", description: "", expectedRevision: 1, ownerUserId: "other",
  } as never), e => e instanceof LocalRoomClientError && e.code === "input");
});

test("strict profile precheck, exact revision and readback; no replay or credential echoes", async () => {
  const token = "A".repeat(43);
  const before = { roomId: "room_selected", name: "Before", description: "", revision: 0 };
  const afterProfile = { roomId: "room_selected", name: "After", description: "", revision: 1 };
  let preflight = JSON.stringify(before), patchReply = JSON.stringify(afterProfile), observed = JSON.stringify(afterProfile);
  let requests: string[] = [];
  const fixture = createServer((req, res) => {
    requests.push(req.method!);
    const payload = req.method === "PATCH" ? patchReply : requests.length === 1 ? preflight : observed;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(payload);
    });
  });
  fixture.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => fixture.once("listening", resolve));
  const fixtureAddress = fixture.address();
  assert.ok(fixtureAddress && typeof fixtureAddress !== "string");
  try {
    const sdk = new LocalRoomClient({ baseUrl: `http://127.0.0.1:${fixtureAddress.port}`, auth: { mode: "bearer", token } });
    const update = () => sdk.updateRoomProfile("room_selected", { name: "After", description: "", expectedRevision: 0 });
    const unknown = { roomId: "room_selected", status: "unknown", profile: null };
    assert.deepEqual(await update(), {roomId:"room_selected", status:"verified", profile:afterProfile});
    assert.deepEqual(requests, ["GET", "PATCH", "GET"]);
    for (const bad of [
      JSON.stringify({...afterProfile,roomId:"other-room"}),
      JSON.stringify({...afterProfile,revision:0}),
      JSON.stringify({...afterProfile,extra:"unexpected"}),
      '{"roomId":"different","roomId":"room_selected","name":"After","description":"","revision":1}',
    ]) {
      requests=[]; patchReply=bad;
      assert.deepEqual(await update(),unknown);
      assert.deepEqual(requests,["GET","PATCH"]);
    }
    requests=[]; patchReply=JSON.stringify(afterProfile); observed=JSON.stringify(before);
    assert.deepEqual(await update(),unknown);
    assert.deepEqual(requests,["GET","PATCH","GET"]);
    requests=[]; preflight=JSON.stringify({...before,description:token.toLowerCase()});
    await assert.rejects(update(),{code:"response"});
    assert.deepEqual(requests,["GET"]);
    requests=[]; preflight=JSON.stringify({...before,revision:1});
    await assert.rejects(update(),{code:"profile_conflict"});
    assert.deepEqual(requests,["GET"]);
    requests=[];
    await assert.rejects(sdk.updateRoomProfile("room_selected",{name:token,description:"",expectedRevision:0}),{code:"input"});
    assert.deepEqual(requests,[]);
    // No-op returns only the unchanged revision, not an invented increment.
    requests=[];preflight=JSON.stringify({...afterProfile,revision:0});
    patchReply=observed=preflight;
    assert.deepEqual(await update(),{roomId:"room_selected",status:"verified",profile:{...afterProfile,revision:0}});
    assert.deepEqual(requests,["GET","PATCH","GET"]);
  } finally {
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});
