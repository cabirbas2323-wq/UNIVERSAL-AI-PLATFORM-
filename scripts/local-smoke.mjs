/** Offline end-to-end smoke against the compiled local server and disposable SQLite. */
import assert from "node:assert/strict";
import { LocalRoomClient } from "../dist/sdk/local-room-client.js";
import { spawn } from "node:child_process";
import { copyFileSync, chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "win32") {
  console.error("The offline smoke currently uses POSIX executable fixtures and SIGTERM. Run inside Linux/WSL; native Windows smoke is not yet verified.");
  process.exit(1);
}
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "uap-local-smoke-"));
const bin = join(temp, "bin");
const home = join(temp, "home");
const db = join(temp, "smoke.sqlite");
let runtime;

function stage(message) {
  console.log("PASS " + message);
}

async function until(check, description, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("Timed out: " + description);
}

async function start() {
  const child = spawn(process.execPath, [resolve(root, "dist/server.js")], {
    cwd: root,
    // Deliberately do not inherit account credentials, user home or any live
    // provider executable. These names are supplied only by the test fixtures.
    env: {
      PATH: [bin, dirname(process.execPath)].join(delimiter),
      HOME: home, TMPDIR: temp, NODE_ENV: "development",
      HOST: "127.0.0.1", PORT: "0", UAP_ENABLE_INSECURE_DEV_AUTH: "true",
      UAP_DB_PATH: db, UAP_WORKSPACE_ROOT: join(temp, "workspaces"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "", outcome;
  const ended = new Promise(resolve => {
    child.once("error", error => { outcome = { error }; resolve(outcome); });
    child.once("exit", (code, signal) => { outcome = { code, signal }; resolve(outcome); });
  });
  child.stdout.on("data", chunk => { stdout += String(chunk); });
  child.stderr.on("data", chunk => { stderr += String(chunk); });
  runtime = { child, ended, get outcome() { return outcome; }, get stderr() { return stderr; } };
  const port = await until(() => {
    if (outcome) throw new Error("Server exited during startup: " + stderr);
    return /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];
  }, "local server startup");
  return "http://127.0.0.1:" + port;
}

async function stop() {
  if (!runtime) return;
  const current = runtime;
  if (!current.outcome) current.child.kill("SIGTERM");
  let timer;
  try {
    const outcome = await Promise.race([
      current.ended,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Server did not stop in 8 seconds.")), 8000);
      }),
    ]);
    assert.equal(outcome.code, 0, current.stderr);
  } finally {
    clearTimeout(timer);
    if (!current.outcome) {
      current.child.kill("SIGKILL");
      await current.ended;
    }
    runtime = undefined;
  }
}

function client(base, actor) {
  return async (method, path, body, expected = 200) => {
    const response = await fetch(base + "/api" + path, {
      method, headers: { "x-actor-user-id": actor, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const text = await response.text();
    assert.equal(response.status, expected, method + " " + path + ": " + text);
    return text ? JSON.parse(text) : null;
  };
}

try {
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  for (const executable of ["gemini", "codex-acp", "claude-agent-acp"]) {
    // Never fall back to a real provider command.
    const target = join(bin, executable);
    copyFileSync(join(root, "src/tests/fixtures/fake-acp-agent.mjs"), target);
    chmodSync(target, 0o700);
  }
  let base = await start();
  let alice = client(base, "smoke_alice");
  let bob = client(base, "smoke_bob");
  const guest = client(base, "smoke_guest");
  const health = await alice("GET", "/health");
  assert.equal(health.storage, "sqlite");
  const dashboard = await fetch(base + "/", { headers: { accept: "text/html" } });
  assert.equal(dashboard.status, 200);
  assert.match(await dashboard.text(), /\/ui\/dashboard.js/);
  for (const asset of ["dashboard.js", "dashboard.css"]) {
    const response = await fetch(base + "/ui/" + asset);
    assert.equal(response.status, 200);
    await response.text();
  }
  const { workspace } = await alice("POST", "/workspaces", { name: "Offline smoke" }, 201);
  const ws = "/workspaces/" + workspace.workspaceId;
  await alice("POST", ws + "/members", { memberUserId: "smoke_bob", role: "editor" }, 204);
  const templatePath = ws + "/room-templates/software-development/instantiate";
  const templateKey = { idempotencyKey: "offline-smoke-template" };
  const template = await alice("POST", templatePath, templateKey, 201);
  assert.equal(template.rooms.length, 3);
  assert.equal(template.permissionsGranted, false);
  const roomId = template.rooms[0].roomId;
  const room = "/rooms/" + roomId;
  await alice("POST", room + "/members", { memberUserId: "smoke_bob", role: "editor" }, 204);
  await guest("GET", ws + "/rooms", undefined, 403);
  stage("workspace, three template rooms, membership boundaries (no implicit permissions)");

  const first = await alice("POST", "/acp/sessions", { roomId, provider: "gemini", label: "Mock Gemini" }, 201);
  const second = await bob("POST", "/acp/sessions", { roomId, provider: "codex", label: "Mock Codex" }, 201);
  const otherRoom = template.rooms[1].roomId;
  const third = await alice("POST", "/acp/sessions", { roomId: otherRoom, provider: "claude", label: "Mock Claude" }, 201);
  const a = first.session.sessionId, b = second.session.sessionId, c = third.session.sessionId;
  assert.notEqual(first.acpSessionId, second.acpSessionId);
  assert.equal(new Set([first.processId, second.processId, third.processId]).size, 3);
  assert.equal(new Set([first.acpSessionId, second.acpSessionId, third.acpSessionId]).size, 3);
  assert.equal(first.session.status, "ready");
  assert.equal(second.session.status, "ready");
  const prompt = await alice("POST", "/acp/sessions/" + a + "/prompt", { text: "offline smoke" });
  assert.equal(prompt.response, "fake reply: offline smoke");
  const bobReply = await bob("POST", "/acp/sessions/" + b + "/prompt", { text: "review offline" });
  assert.equal(bobReply.response, "fake reply: review offline");
  await bob("GET", "/acp/sessions/" + a + "/events", undefined, 403);
  const thirdReply = await alice("POST", "/acp/sessions/" + c + "/prompt", { text: "separate room" });
  assert.equal(thirdReply.response, "fake reply: separate room");
  await bob("GET", "/rooms/" + otherRoom + "/sessions", undefined, 403);
  stage("three independent fake ACP provider processes, prompts and private event access");
  const promptPath = "/acp/sessions/" + a;
  const outstanding = alice("POST", promptPath + "/prompt", {text:"hold-cancel"});
  let pending;
  for (let attempt=0; attempt < 100 && !pending; attempt++) {
    pending = (await alice("GET", promptPath + "/active-prompt")).activePrompt;
    if (!pending) await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.ok(pending?.promptRunId);
  await bob("GET", promptPath + "/active-prompt", undefined, 403);
  await bob("POST", promptPath + "/cancel-prompt",{promptRunId:pending.promptRunId},403);
  await alice("POST", promptPath + "/cancel-prompt",{promptRunId:"old-id"},409);
  const queued = await alice("POST", promptPath + "/cancel-prompt",{promptRunId:pending.promptRunId},202);
  assert.equal(queued.verifiedCancelled,false);
  const cancelled=await outstanding;
  assert.equal(cancelled.stopReason,"cancelled");
  assert.equal(cancelled.promptRunId,pending.promptRunId);
  assert.equal(cancelled.session.status,"ready");
  assert.equal((await alice("GET",promptPath+"/active-prompt")).activePrompt,null);
  assert.equal((await alice("POST",promptPath+"/prompt",{text:"after cancel"})).response,"fake reply: after cancel");
  stage("owner-only prompt cancellation, stale run rejection, provider confirmation and session reuse");


  const msg = { senderSessionId: a, recipientSessionId: b, body: "Synthetic review message" };
  await alice("POST", "/messages", msg, 403);
  await alice("PATCH", "/sessions/" + a + "/messaging", { enabled: true });
  await alice("POST", "/messages", msg, 403);
  await bob("PATCH", "/sessions/" + b + "/messaging", { enabled: true });
  await alice("POST", "/messages", msg, 201);
  const received = await bob("GET", "/sessions/" + b + "/messages");
  assert.equal(received.messages[0].body, msg.body);
  await alice("GET", "/sessions/" + b + "/messages", undefined, 403);
  await alice("PATCH", "/sessions/" + c + "/messaging", { enabled: true });
  await alice("POST", "/messages", { ...msg, recipientSessionId: c }, 403);
  stage("explicit two-party messaging consent, room isolation, private message history");

  const registered = await alice("POST", room + "/mcp/servers", {
    name: "Offline fake MCP", command: process.execPath, args: [join(root, "src/tests/fixtures/fake-mcp-server.mjs")],
  }, 201);
  const serverId = registered.server.serverId;
  const call = room + "/mcp/servers/" + serverId + "/tools/echo/call";
  const args = { sessionId: a, arguments: { text: "smoke" } };
  await alice("POST", call, { ...args, idempotencyKey: "denied" }, 403);
  const { grant } = await alice("POST", room + "/grants", {
    principalType: "session", principalId: a, resourceType: "mcp_tool",
    resourceId: serverId + ":echo", operation: "call", effect: "allow",
  }, 201);
  const invoked = await alice("POST", call, { ...args, idempotencyKey: "allowed" });
  assert.equal(invoked.result.content[0].text, "echo: smoke");
  assert.equal(invoked.action.status, "unverified");
  const replay = await alice("POST", call, { ...args, idempotencyKey: "allowed" }, 409);
  assert.equal(replay.action.actionId, invoked.action.actionId);
  await alice("DELETE", "/grants/" + grant.grantId);
  await alice("POST", call, { ...args, idempotencyKey: "revoked" }, 403);
  stage("default-deny MCP, exact grant, unverified result, replay prevention, revocation");

  await bob("PATCH", "/sessions/" + a + "/status", { status: "stopped" }, 403);
  await bob("PATCH", "/sessions/" + b + "/status", { status: "failed" }, 409);
  const stoppedBob = await alice("PATCH", "/sessions/" + b + "/status", { status: "stopped" });
  assert.equal(stoppedBob.session.status, "stopped");
  assert.equal(stoppedBob.session.messagingEnabled, false);
  assert.throws(() => process.kill(second.processId, 0), { code: "ESRCH" });
  await bob("POST", "/acp/sessions/" + b + "/prompt", { text: "must not resume" }, 404);
  stage("room owner can stop managed ACP and process really exits; metadata forgery rejected");

  const demoted = await bob("POST", "/acp/sessions", {roomId,provider:"codex",label:"Role downgrade fixture"},201);
  await bob("PATCH","/sessions/"+demoted.session.sessionId+"/messaging",{enabled:true});
  const membership = new LocalRoomClient({ baseUrl: base, auth: { mode: "development", actorId: "smoke_alice" } });
  assert.equal((await membership.setMembershipRole({ kind: "room", id: roomId }, "smoke_bob", "viewer")).status, "verified");
  assert.throws(()=>process.kill(demoted.processId,0),{code:"ESRCH"});
  const remaining=await alice("GET",room+"/sessions");
  assert.equal(remaining.sessions.find(s=>s.sessionId===demoted.session.sessionId).status,"stopped");
  assert.equal(remaining.sessions.find(s=>s.sessionId===a).status,"ready");
  await bob("POST","/acp/sessions/"+demoted.session.sessionId+"/prompt",{text:"not allowed"},403);
  await bob("PATCH","/sessions/"+demoted.session.sessionId+"/messaging",{enabled:true},403);
  await bob("GET","/sessions/"+b+"/messages");
  stage("room viewer downgrade withdraws messaging and terminates only affected live mock ACP process");

  await stop();
  base = await start();
  alice = client(base, "smoke_alice");
  bob = client(base, "smoke_bob");
  const persistedRooms = await alice("GET", ws + "/rooms");
  assert.equal(persistedRooms.rooms.length, 3);
  const replayedTemplate = await alice("POST", templatePath, templateKey, 200);
  assert.deepEqual(replayedTemplate, template);
  assert.equal((await alice("GET", ws + "/rooms")).rooms.length, 3);
  const sessions = await alice("GET", room + "/sessions");
  for (const id of [a, b]) {
    const session = sessions.sessions.find(item => item.sessionId === id);
    assert.ok(session && ["stopped", "failed"].includes(session.status));
    assert.equal(session.messagingEnabled, false);
  }
  const afterRestart = await bob("GET", "/sessions/" + b + "/messages");
  assert.equal(afterRestart.messages[0].body, msg.body);
  const audit = await alice("GET", room + "/audit");
  assert.ok(audit.events.some(event => event.details.action_id === invoked.action.actionId && event.eventType === "action.unverified"));
  const mcp = await alice("GET", room + "/mcp/servers");
  assert.equal(mcp.servers.length, 0);
  await alice("POST", "/acp/sessions/" + a + "/prompt", { text: "must not resume" }, 404);
  await stop();
  stage("clean shutdown/restart, persisted template retry/rooms/messages/audit, no phantom live agents or MCP");
  console.log("Offline MVP smoke passed (mock providers only; no real accounts, remote services, or production auth).");
} catch (error) {
  console.error("Offline MVP smoke FAILED:", error);
  process.exitCode = 1;
} finally {
  try { await stop(); } catch (error) {
    console.error("Runtime cleanup failed:", error);
    process.exitCode = 1;
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
