import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError, type McpPermissionScope } from "../sdk/index.js";
import type { ProviderCommand } from "../adapters/acp.js";
import { RoomRole, ValidationError, WorkspaceRole } from "../platform/models.js";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture did not bind.");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("exact MCP permission decisions authorize only the named live ACP session and tool", async (t) => {
  process.env.NODE_ENV = "test";
  delete process.env.UAP_LOCAL_AUTH_JSON;
  const { app, store, policy, mcpManager, acpManager } = await import("../server.js");
  const server = createServer(app);
  const baseUrl = await listen(server);
  const owner = "permission-fixture-owner";
  const editor = "permission-fixture-editor";
  const workspace = store.createWorkspace("Permission fixture", owner);
  const room = store.createRoom(workspace.workspaceId, owner, "Tool room");
  const otherRoom = store.createRoom(workspace.workspaceId, owner, "Other room");
  store.addWorkspaceMember(workspace.workspaceId, owner, editor, WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, owner, editor, RoomRole.EDITOR);
  const actor = (actorId: string) => new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId } });
  const ownerClient = actor(owner);
  const editorClient = actor(editor);
  const outsider = actor("permission-fixture-outsider");
  const exec = t.mock.method(mcpManager, "callTool");
  try {
    const acpFixture = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
    const acpResolver = acpManager as unknown as { profileForProvider(provider: string): ProviderCommand };
    t.mock.method(acpResolver, "profileForProvider", (provider: string): ProviderCommand => {
      if (provider !== "gemini") throw new ValidationError("Unsupported test provider.");
      return { providerId: "gemini", executable: process.execPath, args: [acpFixture], installHint: "fixture" };
    });
    const session = await editorClient.startAcpSession(room.roomId, "gemini", "Permission target");
    const unrelated = store.createAgentSession(otherRoom.roomId, owner, "gemini", "Other");
    const mcpFixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
    const registered = await mcpManager.registerServer(room.roomId, owner, {
      name: "Permission fixture", command: process.execPath, args: [mcpFixture],
    });
    const catalog = await ownerClient.readMcpCatalog(room.roomId, registered.serverId);
    const scope = { roomId: room.roomId, serverId: registered.serverId, toolName: "echo", sessionId: session.sessionId };
    const choice = { effect: "allow" as const, expiresAt: new Date(Date.now() + 60_000).toISOString(),
      expectedCatalogRevision: catalog.catalogRevision };
    assert.deepEqual(await ownerClient.listMcpPermissions(scope), { scope, operation: "call", grants: [], truncated: false });
    for (const denied of [editorClient, outsider]) {
      await assert.rejects(denied.listMcpPermissions(scope), { code: "http", status: 403 });
      await assert.rejects(denied.decideMcpPermission(scope, choice), { code: "http", status: 403 });
    }
    await assert.rejects(ownerClient.decideMcpPermission({ ...scope, sessionId: unrelated.sessionId }, choice), { code: "http", status: 403 });
    await assert.rejects(ownerClient.decideMcpPermission(scope, { ...choice, expectedCatalogRevision: catalog.catalogRevision + 1 }),
      { code: "http", status: 409 });
    await assert.rejects(ownerClient.decideMcpPermission({ ...scope, toolName: "missing" }, choice), { code: "http", status: 404 });
    assert.equal(exec.mock.callCount(), 0);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId, owner), []);
    // Interleave a real catalog read with a transient downgrade/regrant. A
    // choice that started before the authority change cannot write a grant.
    let entered!:()=>void, release!:()=>void;
    const enteredRead=new Promise<void>(resolve=>{entered=resolve;});
    const releaseRead=new Promise<void>(resolve=>{release=resolve;});
    const actualRead=mcpManager.readCatalog.bind(mcpManager);
    let gate=true;
    const mockRead=t.mock.method(mcpManager,"readCatalog",async (...args:Parameters<typeof actualRead>)=>{
      const result=await actualRead(...args);
      if(gate){gate=false;entered();await releaseRead;}
      return result;
    });
    const oldChoice=ownerClient.decideMcpPermission(scope,choice);
    const rejectedChoice=assert.rejects(oldChoice,{code:"http",status:403});
    try {
      await enteredRead;
      store.addRoomMember(room.roomId,owner,editor,RoomRole.VIEWER);
      store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
    } finally { release(); }
    await rejectedChoice;
    mockRead.mock.restore();
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId,owner),[]);
    const call = (key: string) => editorClient.callMcpTool(room.roomId, registered.serverId, "echo", {
      sessionId: session.sessionId, expectedCatalogRevision: catalog.catalogRevision,
      idempotencyKey: key, arguments: { text: "fixture only" },
    });
    await assert.rejects(call("before-grant"), { code: "http", status: 403 });
    const receipt = await ownerClient.decideMcpPermission(scope, choice);
    assert.equal(receipt.catalogRevision, catalog.catalogRevision);
    assert.equal(receipt.grant.expiresAt, choice.expiresAt);
    assert.deepEqual(Object.keys(receipt.grant).sort(), ["effect", "expiresAt", "grantId", "revokedAt"]);
    assert.doesNotMatch(JSON.stringify(receipt), /grantedBy|createdAt|permission-fixture-owner/);
    assert.deepEqual(await ownerClient.decideMcpPermission(scope, choice), receipt);
    await assert.rejects(ownerClient.decideMcpPermission(scope, {
      ...choice, expiresAt: new Date(Date.now() + 90_000).toISOString(),
    }), { code: "http", status: 409 });
    assert.equal(exec.mock.callCount(), 0);
    await assert.rejects(editorClient.revokeMcpPermission(scope, receipt.grant.grantId), { code: "http", status: 403 });
    await assert.rejects(ownerClient.revokeMcpPermission({ ...scope, toolName: "fail" }, receipt.grant.grantId),
      { code: "http", status: 404 });
    await assert.rejects(ownerClient.revokeMcpPermission({ ...scope, roomId: otherRoom.roomId, sessionId: unrelated.sessionId },
      receipt.grant.grantId), { code: "http", status: 404 });
    assert.equal((await call("explicit-echo")).outcome, "unverified");
    assert.equal(exec.mock.callCount(), 1);

    const deny = await ownerClient.decideMcpPermission(scope, { ...choice, effect: "deny" });
    await assert.rejects(call("explicit-deny"), { code: "http", status: 403 });
    assert.equal(exec.mock.callCount(), 1);
    assert.equal((await ownerClient.revokeMcpPermission(scope, deny.grant.grantId)).revoked, true);
    assert.equal((await ownerClient.revokeMcpPermission(scope, receipt.grant.grantId)).revoked, true);
    assert.equal((await ownerClient.revokeMcpPermission(scope, receipt.grant.grantId)).revoked, false);
    await assert.rejects(call("after-revoke"), { code: "http", status: 403 });

    const changes = await ownerClient.decideMcpPermission({ ...scope, toolName: "add-tool" }, choice);
    await editorClient.callMcpTool(room.roomId, registered.serverId, "add-tool", {
      sessionId: session.sessionId, expectedCatalogRevision: catalog.catalogRevision, idempotencyKey: "fixture-revision-change",
    });
    const fresh = await ownerClient.readMcpCatalog(room.roomId, registered.serverId);
    assert.ok(fresh.catalogRevision > catalog.catalogRevision);
    const beforeStale = policy.listActionPermissionGrants(room.roomId, owner);
    await assert.rejects(ownerClient.decideMcpPermission(scope, choice), { code: "http", status: 409 });
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId, owner), beforeStale);
    await mcpManager.removeServer(room.roomId, registered.serverId, owner);
    const historical = await ownerClient.listMcpPermissions({ ...scope, toolName: "add-tool" });
    assert.deepEqual(historical.grants, [changes.grant]);
    assert.equal((await ownerClient.revokeMcpPermission({ ...scope, toolName: "add-tool" }, changes.grant.grantId)).revoked, true);
  } finally {
    try { await Promise.all([acpManager.stopAll(), mcpManager.stopAll()]); } finally { await close(server); }
  }
});

test("MCP permission SDK rejects mixed scopes, altered effects and ambiguous summaries", async () => {
  const token = "A".repeat(43);
  const scope: McpPermissionScope = {
    roomId: "room_expected", serverId: `mcp_${"1".repeat(32)}`, toolName: "echo", sessionId: "session_expected",
  };
  const grant = { grantId: `grant_${"2".repeat(32)}`, effect: "allow", expiresAt: new Date(Date.now() + 60_000).toISOString(), revokedAt: null };
  const choice = { effect: "allow" as const, expiresAt: grant.expiresAt, expectedCatalogRevision: 1 };
  let requests = 0;
  let reply: unknown;
  const server = createServer((_req, res) => {
    requests++;
    res.setHeader("content-type", "application/json").end(JSON.stringify(reply));
  });
  const baseUrl = await listen(server);
  try {
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token } });
    reply = { scope, operation: "call", grant, catalogRevision: 1 };
    assert.deepEqual(await client.decideMcpPermission(scope, choice), reply);
    for (const altered of [
      { scope: { ...scope, sessionId: "other" }, operation: "call", grant, catalogRevision: 1 },
      { scope, operation: "call", grant, catalogRevision: 2 },
      { scope, operation: "call", grant: { ...grant, effect: "deny" }, catalogRevision: 1 },
      { scope, operation: "call", grant: { ...grant, expiresAt: null }, catalogRevision: 1 },
      { scope, operation: "call", grant: { ...grant, grantedByUserId: token }, catalogRevision: 1 },
    ]) {
      reply = altered;
      await assert.rejects(client.decideMcpPermission(scope, choice), (error) =>
        error instanceof LocalRoomClientError && error.code === "response" && !error.message.includes(token));
    }
    reply = { scope, operation: "call", grants: [grant, grant], truncated: false };
    await assert.rejects(client.listMcpPermissions(scope), { code: "response" });
    reply = { scope, operation: "call", grantId: `grant_${"3".repeat(32)}`, revoked: true };
    await assert.rejects(client.revokeMcpPermission(scope, grant.grantId), { code: "response" });
    const before = requests;
    await assert.rejects(client.listMcpPermissions({ ...scope, toolName: "*" }), { code: "input" });
    await assert.rejects(client.decideMcpPermission(scope, {
      ...choice, expiresAt: new Date(Date.now() + 25 * 60 * 60_000).toISOString(),
    }), { code: "input" });
    await assert.rejects(client.revokeMcpPermission(scope, "ambiguous"), { code: "input" });
    assert.equal(requests, before);
  } finally {
    await close(server);
  }
});
