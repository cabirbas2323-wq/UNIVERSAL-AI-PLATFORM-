/** Opt-in real upstream Filesystem MCP integration smoke. No account, network
 * service, personal filesystem, automatic install or user selected data. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { RoomRole, WorkspaceRole, SessionStatus } from "../dist/platform/models.js";
import { LocalRoomClient } from "../dist/sdk/local-room-client.js";

const configured = process.env.UAP_FILESYSTEM_MCP_ENTRY;
if (process.env.UAP_ENABLE_FILESYSTEM_FIXTURE !== "1" || !configured || !isAbsolute(configured)) {
  throw new Error("Explicit local fixture opt-in and absolute installed MCP entrypoint required.");
}
if (Number(process.versions.node.split(".")[0]) < 24) {
  throw new Error("Filesystem MCP 2.4.3 requires Node 24 or newer; UAP itself still tests on Node 22.");
}
const entry = await realpath(configured);
const packageRoot = dirname(dirname(entry));
const metadata = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
assert.equal(metadata.name, "@modelcontextprotocol/server-filesystem");
assert.equal(metadata.version, "2.4.3");
assert.equal(entry, await realpath(join(packageRoot, "dist/index.js")));
// The caller must install and verify the pinned package independently. These
// metadata assertions don't establish supply-chain trust or OS isolation.
const temp = await mkdtemp(join(tmpdir(), "uap-real-mcp-fs-"));
let server, managers;
const allowed = join(temp, "allowed"), outside = join(temp, "outside"), home = join(temp, "home");
try {
  await Promise.all([mkdir(allowed), mkdir(outside), mkdir(home)]);
  const publicMarker = "fixture-readable-" + randomUUID();
  const privateMarker = "fixture-outside-" + randomUUID();
  const permittedFile = join(allowed, "notes.txt"), forbiddenFile = join(outside, "outside.txt");
  await writeFile(permittedFile, publicMarker);
  await writeFile(forbiddenFile, privateMarker);
  // Explicitly remove the ambient identity and choose disposable local state.
  // Manager's envKeys remains empty, no provider or actual account is started.
  delete process.env.UAP_LOCAL_AUTH_JSON;
  process.env.NODE_ENV = "test";
  process.env.UAP_STORAGE = "memory";
  process.env.UAP_WORKSPACE_ROOT = join(temp, "workspaces");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.TMPDIR = temp;
  const { app, mcpManager, acpManager, store } = await import("../dist/server.js");
  managers = { mcpManager, acpManager };
  server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const owner = "fs-fixture-owner", editor = "fs-fixture-editor", outsider = "fs-fixture-outsider";
  const workspace = store.createWorkspace("Disposable Filesystem MCP fixture", owner);
  const room = store.createRoom(workspace.workspaceId, owner, "Read-only fixtures");
  const otherRoom = store.createRoom(workspace.workspaceId, owner, "Separate room");
  store.addWorkspaceMember(workspace.workspaceId, owner, editor, WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, owner, editor, RoomRole.EDITOR);
  store.addRoomMember(otherRoom.roomId, owner, editor, RoomRole.EDITOR);
  const mkSession = roomId => {
    const item = store.createAgentSession(roomId, editor, "local", "Synthetic authorized session");
    store.updateAgentSessionStatus(item.sessionId, editor, SessionStatus.CONNECTING);
    return store.updateAgentSessionStatus(item.sessionId, editor, SessionStatus.READY);
  };
  const session = mkSession(room.roomId), secondSession = mkSession(room.roomId), otherSession = mkSession(otherRoom.roomId);
  const sdk = actorId => new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId } });
  const agent = sdk(editor), ownerSdk = sdk(owner), outsiderSdk = sdk(outsider);
  async function request(actor, method, path, body, expected) {
    const r = await fetch(baseUrl + "/api" + path, { method, headers: { "x-actor-user-id": actor, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
    const value = await r.json();
    assert.equal(r.status, expected, `${method} ${path}: expected status ${expected}, got ${r.status}`);
    return value;
  }
  const roomPath = `/rooms/${room.roomId}`, registration = `${roomPath}/mcp/servers`;
  const config = { name: "Pinned read-only filesystem fixture", command: process.execPath, args: [entry, "--read-only", "--confine-roots", allowed], envKeys: [] };
  await request(editor, "POST", registration, config, 403);
  await assert.rejects(agent.registerMcpServer(room.roomId, { ...config, confirmLocalProcessStart: true }), { code: "http", status: 403 });
  assert.deepEqual(await ownerSdk.listMcpServers(room.roomId), []);
  const registered = await ownerSdk.registerMcpServer(room.roomId, { ...config, confirmLocalProcessStart: true });
  assert.equal(registered.status, "verified");
  const { serverId } = registered;
  assert.match(serverId, /^mcp_[a-f0-9]{32}$/);
  assert.deepEqual(Object.keys(registered).sort(), ["roomId", "serverId", "status", "toolCount"]);
  const connected = await ownerSdk.listMcpServers(room.roomId);
  assert.ok(connected.some(item => item.serverId === serverId && item.state === "connected"));
  const catalog = await agent.readMcpCatalog(room.roomId, serverId);
  const names = new Set(catalog.toolNames);
  for (const n of ["read_text_file", "list_directory"]) assert.ok(names.has(n));
  for (const n of ["write_file", "edit_file", "append_file", "create_directory", "move_file", "copy_file", "delete_file"]) assert.ok(!names.has(n), n);
  assert.equal(catalog.executionRequiresGrant, true);
  await assert.rejects(outsiderSdk.readMcpCatalog(room.roomId, serverId), { code: "http", status: 403 });
  await assert.rejects(agent.readMcpCatalog(otherRoom.roomId, serverId), { code: "http", status: 404 });
  console.log("PASS real pinned Filesystem MCP process, verified typed SDK registration/readback, legacy catalog, owner-only registration, no write tools, room isolation");
  const legacy = await agent.recommendMcpTemplates(room.roomId, serverId, {expectedCatalogRevision:catalog.catalogRevision});
  assert.equal(legacy.rulesetVersion, 1);
  const recommendation = await agent.recommendMcpTemplates(room.roomId, serverId, {rulesetVersion:2,expectedCatalogRevision:catalog.catalogRevision});
  assert.equal(recommendation.rulesetVersion, 2);
  assert.equal(recommendation.verified,false);
  assert.ok(recommendation.candidates.some(c=>c.capability === "document.read" && c.source === "exact-known-alias"));
  assert.ok(recommendation.recommendations.some(r=>r.templateVersionId === "research@1"));
  assert.ok(recommendation.permissionReview.every(c=>c.requiresSeparateAuthorization===true && c.verified===false));
  assert.deepEqual([recommendation.toolsExecuted,recommendation.permissionsGranted,recommendation.roomsCreated,recommendation.resourcesBound,recommendation.agentSessionsCreated],[false,false,false,false,false]);
  assert.equal(store.listRooms(workspace.workspaceId,owner).length,2);
  await assert.rejects(outsiderSdk.recommendMcpTemplates(room.roomId,serverId,{rulesetVersion:2}),{code:"http",status:403});
  console.log("PASS v1 backward compatibility, real Filesystem catalog v2 candidate room recommendation, no tool execution/grant/room creation");
  const call = (tool, pathname, key, s = session, roomId = room.roomId) => agent.callMcpTool(roomId, serverId, tool, { sessionId: s.sessionId, expectedCatalogRevision: catalog.catalogRevision, idempotencyKey: key, arguments: { path: pathname } });
  await assert.rejects(call("read_text_file", permittedFile, "ungranted"), { code: "http", status: 403 });
  const { grant } = await request(owner, "POST", `${roomPath}/grants`, { principalType: "session", principalId: session.sessionId, resourceType: "mcp_tool", resourceId: `${serverId}:read_text_file`, operation: "call", effect: "allow" }, 201);
  await assert.rejects(call("read_text_file", permittedFile, "other-session", secondSession), { code: "http", status: 403 });
  await assert.rejects(call("read_text_file", permittedFile, "outside-room", otherSession, otherRoom.roomId), { code: "http", status: 403 });
  await assert.rejects(call("list_directory", allowed, "other-tool"), { code: "http", status: 403 });
  const allowedResult = await call("read_text_file", permittedFile, "permitted-new");
  assert.equal(allowedResult.outcome, "unverified");
  assert.equal(allowedResult.verified, false);
  assert.ok(JSON.stringify(allowedResult.content).includes(publicMarker));
  await assert.rejects(call("read_text_file", permittedFile, "permitted-new"), { code: "http", status: 409 });
  console.log("PASS exact session/tool grant only, valid synthetic text read, unverified action result and replay blocked");
  async function expectBoundary(pathname, key) {
    // A transport failure or generic HTTP error is not proof that the real
    // upstream filesystem server enforced its path boundary. Require its
    // tool-level error to be projected as a failed action by the SDK.
    const result = await call("read_text_file", pathname, key);
    assert.equal(result.outcome, "failed");
    assert.equal(result.verified, false);
    assert.ok(!JSON.stringify(result).includes(privateMarker));
  }
  await expectBoundary(forbiddenFile, "absolute-outside");
  // Do not normalize the traversal before it reaches the third-party server.
  await expectBoundary(allowed + "/../outside/outside.txt", "traversal-outside");
  let linkSupported = true;
  try { await symlink(forbiddenFile, join(allowed, "escape.txt"), "file"); }
  catch (error) { if (!['EPERM','EACCES','ENOTSUP'].includes(error.code)) throw error; linkSupported = false; }
  if (linkSupported) await expectBoundary(join(allowed, "escape.txt"), "symlink-outside");
  console.log("PASS outside absolute and traversal denial; symlink escape", linkSupported ? "denied" : "not tested: symlink unavailable");
  await request(owner, "DELETE", `/grants/${grant.grantId}`, undefined, 200);
  await assert.rejects(call("read_text_file", permittedFile, "revoked"), { code: "http", status: 403 });
  await request(owner, "DELETE", `${registration}/${serverId}`, undefined, 200);
  assert.deepEqual(await ownerSdk.listMcpServers(room.roomId), []);
  assert.equal(await readFile(permittedFile, "utf8"), publicMarker);
  assert.equal(await readFile(forbiddenFile, "utf8"), privateMarker);
  assert.deepEqual((await readdir(outside)).sort(), ["outside.txt"]);
  assert.deepEqual((await readdir(allowed)).sort(), linkSupported ? ["escape.txt", "notes.txt"] : ["notes.txt"]);
  console.log("PASS revoke and registration removal, synthetic fixture unchanged; actual filesystem server only, no real account or OS sandbox guarantee");
} finally {
  if (managers) await Promise.allSettled([managers.mcpManager.stopAll(), managers.acpManager.stopAll()]);
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await rm(temp, { recursive: true, force: true });
}
