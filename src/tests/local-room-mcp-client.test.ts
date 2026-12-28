import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/local-room-client.js";
import { RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";
import { PrincipalType } from "../platform/security.js";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test listener did not bind.");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("MCP SDK reads safe summaries and calls only a revision-pinned tool with existing session authorization", async () => {
  process.env.NODE_ENV = "test";
  const { app, mcpManager, policy, store } = await import("../server.js");
  const host = createServer(app);
  const baseUrl = await listen(host);
  let workingDirectory: string | undefined;
  try {
    const owner = "mcp-sdk-owner";
    const actor = "mcp-sdk-editor";
    const workspace = store.createWorkspace("MCP SDK", owner);
    const room = store.createRoom(workspace.workspaceId, owner, "Catalog and tools");
    const otherRoom = store.createRoom(workspace.workspaceId, owner, "Other room");
    store.addWorkspaceMember(workspace.workspaceId, owner, actor, WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId, owner, actor, RoomRole.EDITOR);
    store.addRoomMember(otherRoom.roomId, owner, actor, RoomRole.EDITOR);
    const sdk = (actorId: string) => new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId } });
    const editor = sdk(actor);
    const ownerClient = sdk(owner);
    const outsider = sdk("mcp-sdk-outsider");
    assert.deepEqual(await ownerClient.listMcpServers(room.roomId), []);

    // Operator fixture setup outside the SDK. No real accounts or tool credentials.
    const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
    const registered = await mcpManager.registerServer(room.roomId, owner, {
      name: "SDK fixture", command: process.execPath, args: [fixture], envKeys: ["UAP_FIXTURE_UNUSED"],
    });
    workingDirectory = registered.workingDirectory;
    assert.ok(mcpManager.listServers(room.roomId, owner).some((server) => Object.hasOwn(server, "workingDirectory")));
    const visible = await ownerClient.listMcpServers(room.roomId);
    assert.deepEqual(visible, await editor.listMcpServers(room.roomId));
    assert.deepEqual(Object.keys(visible[0]).sort(), ["createdAt", "name", "protocolVersion", "roomId", "serverId", "state", "toolCount"]);
    await assert.rejects(outsider.listMcpServers(room.roomId), { code: "http", status: 403 });
    await assert.rejects(outsider.readMcpCatalog(room.roomId, registered.serverId), { code: "http", status: 403 });
    await assert.rejects(editor.readMcpCatalog(otherRoom.roomId, registered.serverId), { code: "http", status: 404 });
    const catalog = await editor.readMcpCatalog(room.roomId, registered.serverId);
    assert.deepEqual(catalog.toolNames, ["echo", "fail", "add-tool"]);
    assert.equal(catalog.executionRequiresGrant, true);
    assert.deepEqual(Object.keys(catalog).sort(), ["catalogRevision", "executionRequiresGrant", "toolNames"]);

    const session = store.createAgentSession(room.roomId, actor, "local", "Synthetic MCP session");
    store.updateAgentSessionStatus(session.sessionId, actor, SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId, actor, SessionStatus.READY);
    const call = {
      sessionId: session.sessionId, expectedCatalogRevision: catalog.catalogRevision,
      idempotencyKey: "explicit-echo", arguments: { text: "synthetic input" },
    };
    const denied = { ...call, idempotencyKey: "no-grant" };
    const originalGrants = policy.listActionPermissionGrants(room.roomId, owner);
    await assert.rejects(editor.callMcpTool(room.roomId, registered.serverId, "echo", denied), { code: "http", status: 403 });
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId, owner), originalGrants);
    const grant = (tool: string) => policy.grantActionPermission({
      roomId: room.roomId, actorUserId: owner, principalType: PrincipalType.SESSION, principalId: session.sessionId,
      resourceType: "mcp_tool", resourceId: `${registered.serverId}:${tool}`, operation: "call",
    });
    const echoGrant = grant("echo");
    grant("fail");
    grant("add-tool");

    await assert.rejects(ownerClient.callMcpTool(room.roomId, registered.serverId, "echo", call), { code: "http", status: 403 });
    await assert.rejects(editor.callMcpTool(otherRoom.roomId, registered.serverId, "echo", call), { code: "http", status: 403 });
    const outcome = await editor.callMcpTool(room.roomId, registered.serverId, "echo", call);
    assert.equal(outcome.outcome, "unverified");
    assert.equal(outcome.verified, false);
    if (outcome.outcome === "unverified") assert.deepEqual(outcome.content, [{ type: "text", text: "echo: synthetic input" }]);
    await assert.rejects(editor.callMcpTool(room.roomId, registered.serverId, "echo", {
      ...call, arguments: { text: "malformed-rpc-null" },
    }), { code: "http", status: 409 });

    const failed = await editor.callMcpTool(room.roomId, registered.serverId, "fail", { ...call, idempotencyKey: "explicit-fail" });
    assert.deepEqual(Object.keys(failed).sort(), ["actionId", "outcome", "verified"]);
    assert.equal(failed.outcome, "failed");
    await editor.callMcpTool(room.roomId, registered.serverId, "add-tool", { ...call, idempotencyKey: "change-fixture-catalog" });
    const staleSummary = (await editor.listMcpServers(room.roomId))[0];
    assert.equal(staleSummary.catalogStale, true);
    assert.equal(staleSummary.toolCount, 3);
    const refreshed = await editor.readMcpCatalog(room.roomId, registered.serverId);
    assert.equal((await editor.listMcpServers(room.roomId))[0].catalogStale, undefined);
    assert.ok(refreshed.catalogRevision > catalog.catalogRevision);
    assert.ok(refreshed.toolNames.includes("new-tool"));
    await assert.rejects(editor.callMcpTool(room.roomId, registered.serverId, "echo", {
      ...call, idempotencyKey: "stale-catalog",
    }), { code: "http", status: 409 });

    const disputed = editor.callMcpTool(room.roomId, registered.serverId, "echo", {
      ...call, idempotencyKey: "withheld-output", expectedCatalogRevision: refreshed.catalogRevision,
      arguments: { text: "delayed-private-result" },
    });
    const deniedOutput = assert.rejects(disputed, (error) =>
      error instanceof LocalRoomClientError && error.code === "http" && error.status === 403 &&
      !error.message.includes("private fixture result")
    );
    const marker = join(workingDirectory, "delayed-result.started");
    for (let i = 0; !existsSync(marker) && i < 150; i++) await delay(10);
    assert.ok(existsSync(marker), "fixture should have received the tool request");
    policy.revokeActionPermission(echoGrant.grantId, owner);
    writeFileSync(join(workingDirectory, "delayed-result.release"), "release");
    await deniedOutput;
    assert.ok(policy.exportSnapshot().actions.some((action) =>
      action.idempotencyKey === "withheld-output" && action.status === "unverified" && action.errorCode === "mcp_result_access_denied"
    ));
  } finally {
    if (workingDirectory) writeFileSync(join(workingDirectory, "delayed-result.release"), "release");
    await mcpManager.stopAll();
    await close(host);
  }
});

test("MCP SDK rejects mis-scoped or unverified-looking fake successes and bounds arguments locally", async () => {
  const token = "B".repeat(43);
  let reply: unknown;
  let calls = 0;
  const host = createServer((req, res) => {
    calls++;
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(reply));
  });
  const baseUrl = await listen(host);
  try {
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token } });
    reply = { servers: [{ serverId: "mcp_server", roomId: "wrong", name: "fixture", state: "connected",
      toolCount: 1, createdAt: "fixture", command: "/secret/fixture" }] };
    await assert.rejects(client.listMcpServers("room_expected"), { code: "response" });
    const catalogReply = { tools: [{ name: "a", description: "secret fixture", inputSchema: { description: "hidden" } }],
      catalogRevision: 4, executionRequiresGrant: true };
    reply = catalogReply;
    assert.deepEqual(await client.readMcpCatalog("room_expected", "mcp_server"), {
      toolNames: ["a"], catalogRevision: 4, executionRequiresGrant: true,
    });
    reply = { ...catalogReply, executionRequiresGrant: false };
    await assert.rejects(client.readMcpCatalog("room_expected", "mcp_server"), { code: "response" });

    const input = { sessionId: "session_expected", expectedCatalogRevision: 4, idempotencyKey: "fixture" };
    const action = { actionId: "act_fixture", roomId: "room_expected", requestedByUserId: "owner", principalType: "session",
      principalId: input.sessionId, resourceType: "mcp_tool", resourceId: "mcp_server:echo", operation: "call",
      idempotencyKey: input.idempotencyKey, status: "unverified", createdAt: "timestamp", updatedAt: "timestamp",
      evidenceRef: null, errorCode: null };
    const valid = { action, verified: false, result: { content: [{ type: "text", text: "fixture" }] } };
    for (const invalid of [
      { ...valid, action: { ...action, principalId: "wrong" } },
      { ...valid, action: { ...action, resourceId: "mcp_server:wrong" } },
      { ...valid, action: { ...action, idempotencyKey: "wrong" } },
      { ...valid, action: { ...action, status: "succeeded" }, verified: true },
      { ...valid, result: { content: [{ type: "text", text: token }] } },
      { ...valid, result: { content: [{ type: "text", text: "x".repeat(128_000) }] } },
      { ...valid, unexpected: "secret fixture" },
    ]) {
      reply = invalid;
      await assert.rejects(client.callMcpTool("room_expected", "mcp_server", "echo", input), (error) =>
        error instanceof LocalRoomClientError && error.code === "response" &&
        !error.message.includes(token) && !error.message.includes("secret fixture")
      );
    }
    const before = calls;
    await assert.rejects(client.callMcpTool("room_expected", "mcp_server", "echo", { ...input, idempotencyKey: "" }), { code: "input" });
    await assert.rejects(client.callMcpTool("room_expected", "mcp_server", "echo", { ...input, expectedCatalogRevision: -1 }), { code: "input" });
    await assert.rejects(client.callMcpTool("room_expected", "mcp_server", "echo", { ...input, arguments: { text: "x".repeat(64_000) } }),
      { code: "input" });
    const altered = Object.defineProperty({}, "toJSON", { value: () => ({ text: "unsafe" }) });
    await assert.rejects(client.callMcpTool("room_expected", "mcp_server", "echo", { ...input, arguments: altered }), { code: "input" });
    assert.equal(calls, before);
  } finally {
    await close(host);
  }
});
