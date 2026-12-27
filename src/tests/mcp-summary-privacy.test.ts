import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.NODE_ENV = "test";
delete process.env.UAP_LOCAL_AUTH_JSON;
const directory = mkdtempSync(join(tmpdir(), "uap-mcp-summary-"));
process.env.UAP_WORKSPACE_ROOT = directory;
process.env.UAP_TEST_PRIVATE_ENV_NAME = "SYNTHETIC-ENV-VALUE";
const { app, store, mcpManager } = await import("../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
if (!address || typeof address === "string") throw new Error("listener failed");
const base = "http://127.0.0.1:" + address.port;
const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
after(async () => {
  await mcpManager.stopAll();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  delete process.env.UAP_TEST_PRIVATE_ENV_NAME;
  rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
test("MCP listing keeps owner launch config private from editor and viewer over real HTTP", async () => {
  const ws = store.createWorkspace("Catalog privacy", "alice");
  const room = store.createRoom(ws.workspaceId, "alice", "Shared");
  for (const [member, workspaceRole, roomRole] of [
    ["bob", WorkspaceRole.VIEWER, RoomRole.VIEWER],
    ["carol", WorkspaceRole.EDITOR, RoomRole.EDITOR],
  ] as const) {
    store.addWorkspaceMember(ws.workspaceId, "alice", member, workspaceRole);
    store.addRoomMember(room.roomId, "alice", member, roomRole);
  }
  const baseEndpoint = base + "/api/rooms/" + room.roomId + "/mcp/servers";
  const registration = await fetch(baseEndpoint, {
    method: "POST", headers: { "content-type": "application/json", "x-actor-user-id": "alice" },
    body: JSON.stringify({ name: "Local fixture", command: process.execPath,
      args: [fixture, "--test-marker=SECRET-ARG-MARKER"], envKeys: ["UAP_TEST_PRIVATE_ENV_NAME"],
      workingDirectory: "private-local-workdir" }),
  });
  assert.equal(registration.status, 201);
  const registered = (await registration.json() as { server: Record<string, unknown> }).server;
  assert.equal(registered.command, process.execPath);
  assert.ok((registered.args as string[]).includes("--test-marker=SECRET-ARG-MARKER"));
  assert.deepEqual(registered.envKeys, ["UAP_TEST_PRIVATE_ENV_NAME"]);
  assert.match(registered.workingDirectory as string, /private-local-workdir/);
  assert.deepEqual(registered.serverInfo, { name: "fake-mcp-server", version: "1.0.0" });
  const get = (actor: string) => fetch(baseEndpoint, { headers: { "x-actor-user-id": actor } });
  const owner = await get("alice");
  assert.equal(owner.status, 200);
  assert.deepEqual((await owner.json() as { servers: unknown[] }).servers, [registered]);
  assert.equal((await get("uninvited")).status, 403);
  for (const actor of ["bob", "carol"]) {
    const response = await get(actor);
    assert.equal(response.status, 200);
    const body = await response.text();
    for (const marker of ["SECRET-ARG-MARKER", "private-local-workdir", "UAP_TEST_PRIVATE_ENV_NAME",
      "SYNTHETIC-ENV-VALUE", "fake-mcp-server", fixture]) assert.equal(body.includes(marker), false);
    const summary = (JSON.parse(body) as { servers: Record<string, unknown>[] }).servers[0];
    assert.deepEqual(Object.keys(summary).sort(), [
      "serverId", "roomId", "name", "state", "protocolVersion", "toolCount", "createdAt",
    ].sort());
    assert.equal(summary.serverId, registered.serverId);
    assert.equal(summary.state, "connected");
    assert.equal(summary.name, "Local fixture");
    // Authorized catalog read still works; no MCP tool invocation in this test.
    const tools = await fetch(baseEndpoint + "/" + registered.serverId + "/tools", { headers: { "x-actor-user-id": actor } });
    assert.equal(tools.status, 200);
  }
});
