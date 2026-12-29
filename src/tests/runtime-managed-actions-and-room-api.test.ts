import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ActionStatus, PrincipalType } from "../platform/security.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { structuralActionResourceId, STRUCTURAL_ACTION_RESOURCE_TYPE } from "../environment/verified-action-runner.js";

process.env.NODE_ENV = "test";
delete process.env.UAP_LOCAL_AUTH_JSON;
delete process.env.UAP_TOUCHPOINT_ENABLED;
const { app, policy, store, mcpManager } = await import("../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
if (!address || typeof address === "string") throw new Error("listener failed");
const base = "http://127.0.0.1:" + address.port;
const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
function post(path: string, body: unknown, actor?: string) {
  return fetch(base + path, { method: "POST", headers: {
    "content-type": "application/json", ...(actor ? { "x-actor-user-id": actor } : {}),
  }, body: JSON.stringify(body) });
}
after(async () => {
  await mcpManager.stopAll();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test("runtime structural permissions can be granted by owner but generic begin and authorize cannot fabricate host actions", async () => {
  const target = {
    adapterId: "fake", environmentId: "env-1", operation: "activate",
    expectation: { kind: "visibility", elementId: "target-1", expected: true },
  } as const;
  const grantInput = {
    principalType: PrincipalType.USER, principalId: "user_owner",
    resourceType: STRUCTURAL_ACTION_RESOURCE_TYPE,
    resourceId: structuralActionResourceId(target), operation: target.operation,
  };
  const path = "/api/rooms/room_default";
  assert.equal((await post(path + "/grants", grantInput, "uninvited")).status, 403);
  assert.equal((await post(path + "/grants", grantInput, "user_owner")).status, 201);
  const prior = policy.exportSnapshot();
  for (const resourceType of [STRUCTURAL_ACTION_RESOURCE_TYPE, " structural_action "]) {
    const body = { ...grantInput, resourceType, idempotencyKey: "forge-host-action" };
    assert.equal((await post(path + "/actions/authorize", body)).status, 401);
    assert.equal((await post(path + "/actions/authorize", body, "user_owner")).status, 400);
    assert.equal((await post(path + "/actions/begin", body, "user_owner")).status, 400);
  }
  assert.deepEqual(policy.exportSnapshot(), prior);
  // Host path can still authorize and reserve; untrusted client cannot finalize it.
  const params = { ...grantInput, actorUserId: "user_owner", roomId: "room_default" };
  assert.equal(policy.authorizeAction(params).allowed, true);
  const reserved = policy.beginActionOnce({ ...params, idempotencyKey: "real-host-reservation" });
  assert.equal(reserved.action.status, ActionStatus.RUNNING);
  const finishPath = "/api/actions/" + reserved.action.actionId + "/finish";
  for (const status of ["succeeded", "failed", "unverified", "cancelled"]) {
    const forged = await post(finishPath, { status, evidenceRef: "made-up" }, "user_owner");
    assert.equal(forged.status, 403);
    assert.equal(policy.exportSnapshot().actions.find(a => a.actionId === reserved.action.actionId)?.status, ActionStatus.RUNNING);
  }
  assert.equal(policy.finishAction({ actionId: reserved.action.actionId, actorUserId: "user_owner",
    status: ActionStatus.UNVERIFIED }).status, ActionStatus.UNVERIFIED);
  assert.equal((await post(finishPath, { status: "unverified" }, "user_owner")).status, 403);
});

test("MCP generic begin and finish restrictions are preserved while ordinary authorize works", async () => {
  const params = { principalType: PrincipalType.USER, principalId: "user_owner", resourceType: "mcp_tool",
    resourceId: "fixture:echo", operation: "call" };
  const path = "/api/rooms/room_default";
  assert.equal((await post(path + "/grants", params, "user_owner")).status, 201);
  const decision = await post(path + "/actions/authorize", params, "user_owner");
  assert.equal(decision.status, 200);
  assert.equal((await decision.json() as { decision: { allowed: boolean } }).decision.allowed, true);
  assert.equal((await post(path + "/actions/begin", { ...params, resourceType: " mcp_tool ", idempotencyKey: "forged-mcp" }, "user_owner")).status, 400);
  const action = policy.beginAction({ ...params, roomId: "room_default", actorUserId: "user_owner", idempotencyKey: "host-mcp" });
  assert.equal((await post("/api/actions/" + action.actionId + "/finish", { status: "succeeded", evidenceRef: "fake" }, "user_owner")).status, 403);
  policy.finishAction({ actionId: action.actionId, actorUserId: "user_owner", status: ActionStatus.UNVERIFIED });
  // Non-runtime action flow remains unchanged.
  const ordinary = { ...params, resourceType: "local_resource", resourceId: "demo", operation: "review" };
  assert.equal((await post(path + "/grants", ordinary, "user_owner")).status, 201);
  const begin = await post(path + "/actions/begin", { ...ordinary, idempotencyKey: "ordinary" }, "user_owner");
  assert.equal(begin.status, 201);
  const record = await begin.json() as { action: { actionId: string } };
  assert.equal((await post("/api/actions/" + record.action.actionId + "/finish",
    { status: "succeeded", evidenceRef: "client-reported-ordinary" }, "user_owner")).status, 200);
});

test("actual server route reads registered fake MCP catalog with membership gate and no tool invocation", async () => {
  const rootResponse = await fetch(base + "/", { headers: { accept: "application/json" } });
  const root = await rootResponse.json() as { endpoints: string[] };
  assert.ok(root.endpoints.includes("POST /api/rooms/:roomId/mcp/servers/:serverId/room-template-recommendations"));

  const workspace = store.createWorkspace("Integration recommendations", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "Catalog");
  const otherRoom = store.createRoom(workspace.workspaceId, "alice", "Other");
  store.addWorkspaceMember(workspace.workspaceId, "alice", "bob", WorkspaceRole.VIEWER);
  store.addRoomMember(room.roomId, "alice", "bob", RoomRole.VIEWER);
  const prefix = "/api/rooms/" + room.roomId + "/mcp/servers";
  const registered = await post(prefix, { name: "fixture", command: process.execPath, args: [fixture] }, "alice");
  assert.equal(registered.status, 201);
  const serverId = (await registered.json() as { server: { serverId: string } }).server.serverId;
  const endpoint = prefix + "/" + serverId + "/room-template-recommendations";
  const prior = policy.exportSnapshot();
  const priorRooms = store.listRooms(workspace.workspaceId, "alice");
  const originalCall = mcpManager.callTool;
  let invoked = 0;
  mcpManager.callTool = async () => { invoked++; throw new Error("tool invocation forbidden by test"); };
  try {
    assert.equal((await post(endpoint, {})).status, 401);
    assert.equal((await post(endpoint, {}, "uninvited")).status, 403);
    assert.equal((await post("/api/rooms/" + otherRoom.roomId + "/mcp/servers/" + serverId + "/room-template-recommendations", {}, "alice")).status, 404);
    assert.equal((await post(endpoint, { toolsExecuted: true }, "alice")).status, 400);
    const body = { declarations: [{ toolName: "echo", capabilities: ["document.read"] }] };
    for (const actor of ["alice", "bob"]) {
      const response = await post(endpoint, body, actor);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const result = await response.json() as Record<string, unknown>;
      assert.equal(result.source, "mcp-tools-list-metadata");
      assert.equal(result.catalogRevision, 0);
      assert.ok(Array.isArray(result.permissionReview) && result.permissionReview.every(item => item.requiresSeparateAuthorization === true && item.verified === false));
      assert.equal((await post(endpoint, {...body, expectedCatalogRevision: 1}, actor)).status, 409);
      assert.equal(result.verified, false);
      assert.ok(Array.isArray(result.candidates) && result.candidates.length > 0);
      for (const key of ["toolsExecuted", "permissionsGranted", "roomsCreated", "resourcesBound", "agentSessionsCreated"]) assert.equal(result[key], false);
      assert.equal(JSON.stringify(result).includes("echo"), false, "raw tool names must not be returned");
    }
    assert.equal(invoked, 0);
    assert.deepEqual(policy.exportSnapshot(), prior);
    assert.deepEqual(store.listRooms(workspace.workspaceId, "alice"), priorRooms);
  } finally {
    mcpManager.callTool = originalCall;
    await mcpManager.removeServer(room.roomId, serverId, "alice");
  }
});

test("a downgraded requester cannot finalize an ordinary action, and audit limits select recent entries", () => {
  const workspace = store.createWorkspace("Action scope", "owner");
  const room = store.createRoom(workspace.workspaceId, "owner", "Action scope");
  store.addWorkspaceMember(workspace.workspaceId, "owner", "editor", WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, "owner", "editor", RoomRole.EDITOR);
  const scope = { roomId: room.roomId, principalType: PrincipalType.USER, principalId: "editor",
    resourceType: "local_resource", resourceId: "fixture", operation: "review" };
  policy.grantActionPermission({ ...scope, actorUserId: "owner" });
  const action = policy.beginAction({ ...scope, actorUserId: "editor", idempotencyKey: "isolated" });
  assert.equal(action.status, ActionStatus.RUNNING);
  store.addRoomMember(room.roomId, "owner", "editor", RoomRole.VIEWER);
  assert.throws(() => policy.finishAction({ actionId: action.actionId, actorUserId: "editor",
    status: ActionStatus.UNVERIFIED, clientReported: true }), { statusCode: 403 });
  policy.finishAction({ actionId: action.actionId, actorUserId: "owner", status: ActionStatus.CANCELLED, clientReported: true });
  const audit = policy.listAuditEvents(room.roomId, "owner");
  assert.ok(audit.length > 1);
  assert.deepEqual(policy.listAuditEvents(room.roomId, "owner", 1), audit.slice(-1));
});
