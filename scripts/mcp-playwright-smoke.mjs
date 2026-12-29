/** Opt-in real upstream Playwright MCP fixture. Only synthetic loopback HTML. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { RoomRole, WorkspaceRole, SessionStatus } from "../dist/platform/models.js";
import { LocalRoomClient } from "../dist/sdk/local-room-client.js";


const configured = process.env.UAP_PLAYWRIGHT_MCP_ENTRY;
const executable = process.env.CHROMIUM_EXECUTABLE_PATH;
if (process.env.UAP_ENABLE_PLAYWRIGHT_MCP_FIXTURE !== "1" || !configured || !isAbsolute(configured) || !executable || !isAbsolute(executable)) {
  throw new Error("Explicit fixture opt-in and absolute verified MCP/Chromium paths required.");
}
const entry = await realpath(configured);
const browser = await realpath(executable);
const root = dirname(entry);
const metadata = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
assert.equal(metadata.name, "@playwright/mcp");
assert.equal(metadata.version, "0.0.88");
assert.equal(metadata.license, "Apache-2.0");
assert.equal(entry, await realpath(join(root, "cli.js")));
const depsRoot = resolve(root, "../..");
for (const dependency of ["playwright", "playwright-core"]) {
  const meta = JSON.parse(await readFile(join(depsRoot, dependency, "package.json"), "utf8"));
  assert.equal(meta.version, "1.67.0-alpha-2026-12-17");
  assert.equal(meta.license, "Apache-2.0");
}
const temp = await mkdtemp(join(tmpdir(), "uap-real-mcp-pw-"));
let server, fixture, managers;
try {
  const home = join(temp, "home");
  await mkdir(home);
  const marker = "Synthetic control " + randomUUID();
  let visits = 0, unexpected = 0;
  fixture = createServer((req, res) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
    if (req.url === "/fixture") {
      visits++;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end('<!doctype html><html lang="en"><title>UAP synthetic fixture</title><h1>Local only</h1><button style="position:absolute;left:40px;top:80px;width:230px;height:36px">' + marker + '</button><input aria-label="Search fixture"></html>');
    } else if (req.url === "/favicon.ico") { res.statusCode=204; res.end(); }
    else { unexpected++; res.statusCode=404; res.end(); }
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const origin = `http://127.0.0.1:${fixture.address().port}`;
  const url = origin + "/fixture";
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
  const owner = "pw-fixture-owner", editor = "pw-fixture-editor", outsider = "pw-fixture-outsider";
  const workspace = store.createWorkspace("Disposable Playwright MCP fixture", owner);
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

  const config = { name: "Pinned Playwright MCP fixture", command: process.execPath, args: [
    entry, "--headless", "--isolated", "--executable-path", browser,
    "--allowed-origins", origin, "--block-service-workers", "--no-webmcp",
    "--image-responses", "omit", "--snapshot-boxes", "--viewport-size", "800x400",
    "--output-dir", join(temp, "output"), "--timeout-navigation", "10000",
    process.env.UAP_ISOLATED_CHROMIUM === "1" ? "--no-sandbox" : "--sandbox",
  ], envKeys: [] };
  await request(editor, "POST", registration, config, 403);
  assert.deepEqual(await ownerSdk.listMcpServers(room.roomId), []);
  const { server: registered } = await request(owner, "POST", registration, config, 201);
  assert.equal(registered.state, "connected");
  const { serverId } = registered;
  let catalog = await agent.readMcpCatalog(room.roomId, serverId);
  const names = new Set(catalog.toolNames);
  for (const n of ["browser_navigate", "browser_snapshot", "browser_close"]) assert.ok(names.has(n), n);
  assert.equal(catalog.executionRequiresGrant, true);
  await assert.rejects(outsiderSdk.readMcpCatalog(room.roomId, serverId), { code: "http", status: 403 });
  await assert.rejects(agent.readMcpCatalog(otherRoom.roomId, serverId), { code: "http", status: 404 });
  const call = (tool, args, key, s = session, roomId = room.roomId) => agent.callMcpTool(roomId, serverId, tool, { sessionId: s.sessionId, expectedCatalogRevision: catalog.catalogRevision, idempotencyKey: key, arguments: args });
  await assert.rejects(call("browser_navigate", {url}, "ungranted"), { code: "http", status: 403 });
  await assert.rejects(call("browser_snapshot", {}, "ungranted-snapshot"), { code: "http", status: 403 });
  assert.equal(visits, 0);
  const grant = async tool => (await request(owner, "POST", `${roomPath}/grants`, { principalType: "session", principalId: session.sessionId, resourceType: "mcp_tool", resourceId: `${serverId}:${tool}`, operation: "call", effect: "allow" }, 201)).grant;
  const nav = await grant("browser_navigate");
  await assert.rejects(call("browser_navigate", {url}, "other-session", secondSession), { code: "http", status: 403 });
  await assert.rejects(call("browser_navigate", {url}, "outside-room", otherSession, otherRoom.roomId), { code: "http", status: 403 });
  await assert.rejects(call("browser_snapshot", {}, "other-tool"), { code: "http", status: 403 });
  assert.equal(visits, 0);
  console.log("Authorized navigation");
  const result = await call("browser_navigate", {url}, "synthetic-nav");
  assert.equal(result.outcome, "unverified");
  assert.equal(result.verified, false);
  assert.equal(visits, 1);
  console.log("Navigation result",result.outcome,visits);
  catalog = await agent.readMcpCatalog(room.roomId, serverId);
  const read = await grant("browser_snapshot");
  console.log("Authorized snapshot revision",catalog.catalogRevision);
  const snapshot = await call("browser_snapshot", {}, "synthetic-structure");
  assert.equal(snapshot.outcome, "unverified");
  assert.equal(snapshot.verified, false);
  const structure = JSON.stringify(snapshot.content);
  assert.ok(structure.includes(marker), "synthetic button missing");
  assert.ok(structure.includes("Search fixture"), "synthetic input missing");
  assert.match(structure, /button[^\n]*Synthetic control/);
  assert.match(structure, /textbox[^\n]*Search fixture/);
  assert.match(structure, /box=40,80,230,36/);
  assert.equal(visits, 1);
  await assert.rejects(call("browser_snapshot", {}, "synthetic-structure"), { code: "http", status: 409 });
  // No grant for arbitrary evaluation, click, close, or write operations.
  await assert.rejects(call("browser_close", {}, "ungranted-close"), { code: "http", status: 403 });
  const processes = () => execFileSync("ps", ["-eo", "pid=,ppid=,pgid=,stat=,args="], {encoding:"utf8"}).trim().split("\n").map(line => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    return m && {pid:Number(m[1]), ppid:Number(m[2]), group:Number(m[3]), state:m[4], args:m[5]};
  }).filter(Boolean);
  const linux = process.platform === "linux";
  const ownedPids = new Set();
  let serverPid;
  if (linux) {
    const list = processes();
    const matches = list.filter(p=>p.args.includes(entry) && p.args.includes(origin) && p.args.includes("--isolated"));
    assert.equal(matches.length, 1);
    serverPid = matches[0].pid;
    ownedPids.add(serverPid);
    let changed;
    do {
      changed = false;
      for (const p of list) if (ownedPids.has(p.ppid) && !ownedPids.has(p.pid)) { ownedPids.add(p.pid); changed=true; }
    } while(changed);
    assert.ok(ownedPids.size>1, "no browser descendant observed");
  }
  await request(owner, "DELETE", `/grants/${read.grantId}`, undefined, 200);
  await assert.rejects(call("browser_snapshot", {}, "revoked"), { code: "http", status: 403 });
  await request(owner, "DELETE", `/grants/${nav.grantId}`, undefined, 200);
  await assert.rejects(call("browser_navigate", {url}, "revoked-nav"), { code: "http", status: 403 });
  await request(owner, "DELETE", `${registration}/${serverId}`, undefined, 200);
  assert.deepEqual(await ownerSdk.listMcpServers(room.roomId), []);
  let live = [];
  if (linux) {
    for(let i=0;i<30;i++) {
      live=processes().filter(p=>ownedPids.has(p.pid) && !p.state.startsWith("Z"));
      if(!live.length) break;
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.equal(live.length,0,"fixture process descendants still live");
  }
  assert.equal(unexpected,0);
  assert.equal(visits,1);
  console.log(JSON.stringify({version:metadata.version,license:metadata.license,chromium:execFileSync(browser,["--version"],{encoding:"utf8"}).trim(),catalogTools:names.size,fixtureVisits:visits,unexpectedFixtureRequests:unexpected,actualSnapshotRoles:["button","textbox"],actualViewportBox:[40,80,230,36],providerOutcome:snapshot.outcome,providerVerified:snapshot.verified,grantDenials:"owner-only registration; no grant; wrong session; wrong room; other tool; revoked",replayBlocked:true,linuxProcessEvidence:linux?{count:ownedPids.size,liveAfterRemoval:live.length}:null,sandboxEnabled:process.env.UAP_ISOLATED_CHROMIUM!=="1"}));
  console.log("PASS: actual pinned Playwright MCP through UAP stdio, local synthetic snapshot and grant lifecycle; no account, personal profile, external navigation or OS isolation claim");
} finally {
  if (managers) await Promise.allSettled([managers.mcpManager.stopAll(), managers.acpManager.stopAll()]);
  for (const s of [server, fixture]) if(s) { s.closeAllConnections(); await new Promise(resolve=>s.close(resolve)); }
  await rm(temp, {recursive:true,force:true});
}
