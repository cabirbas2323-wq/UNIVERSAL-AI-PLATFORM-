import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { localBearerFingerprint } from "../platform/local-identity.js";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const sourceEntry = ["--import", "tsx", join(repo, "src/server.ts")];
type ProcRun = { child: ChildProcess; out: () => string; err: () => string; done: Promise<[number | null, NodeJS.Signals | null]> };

// Ephemeral random tokens are never written to disk, output or command line.
const owner = randomBytes(32).toString("base64url");
const guest = randomBytes(32).toString("base64url");
const unknown = randomBytes(32).toString("base64url");
const config = JSON.stringify([
  { actorId: "user_owner", sha256: localBearerFingerprint(owner) },
  { actorId: "user_guest", sha256: localBearerFingerprint(guest) },
]);
function processEnv(directory: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
    TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: "development", HOST: "127.0.0.1", PORT: "0",
    UAP_DB_PATH: join(directory, "data", "identity.sqlite"),
    UAP_WORKSPACE_ROOT: join(directory, "workspaces"),
    UAP_LOCAL_AUTH_JSON: config,
    ...extra,
  };
}
function start(args: string[], env: NodeJS.ProcessEnv): ProcRun {
  const child = spawn(process.execPath, args, { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", data => stdout += String(data));
  child.stderr.on("data", data => stderr += String(data));
  return { child, out: () => stdout, err: () => stderr, done: once(child, "exit") as ProcRun["done"] };
}
async function waitForPort(run: ProcRun) {
  const deadline = Date.now() + 7_000;
  while (Date.now() < deadline) {
    const port = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(run.out())?.[1];
    if (port) return port;
    if (run.child.exitCode !== null || run.child.signalCode !== null) throw new Error("Identity runtime exited before listening.");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("Identity runtime did not listen.");
}
async function stop(run: ProcRun) {
  if (run.child.exitCode === null && run.child.signalCode === null) {
    // On Windows this terminates the child directly; test does not assert shutdown semantics.
    run.child.kill("SIGTERM");
    const timeout = setTimeout(() => run.child.kill("SIGKILL"), 3_000);
    timeout.unref();
    try { await run.done; } finally { clearTimeout(timeout); }
  }
}
async function verifyRuntime(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "uap-auth-runtime-"));
  const run = start(args, processEnv(dir));
  try {
    const base = "http://127.0.0.1:" + await waitForPort(run);
    async function api(path: string, expected: number, options: RequestInit = {}) {
      const result = await fetch(base + path, { ...options, signal: AbortSignal.timeout(5_000) });
      // Do not print token-bearing request headers on failure.
      assert.equal(result.status, expected);
      const body = await result.text();
      return body ? JSON.parse(body) : undefined;
    }
    const auth = (token: string) => ({ Authorization: "Bearer " + token, "content-type": "application/json" });
    await api("/api/workspaces", 401);
    await api("/api/identity", 401);
    assert.deepEqual(await api("/api/identity", 200, { headers: auth(owner) }), { actorId: "user_owner", mode: "local-bearer" });
    assert.deepEqual(await api("/api/identity", 200, { headers: auth(guest) }), { actorId: "user_guest", mode: "local-bearer" });
    await api("/api/workspaces", 401, { headers: auth(unknown) });
    await api("/api/workspaces", 401, { headers: { "x-actor-user-id": "user_owner" } });
    await api("/api/workspaces", 401, { headers: { ...auth(guest), "x-actor-user-id": "user_owner" } });
    const ownerResult = await api("/api/workspaces", 200, { headers: auth(owner) });
    assert.equal(ownerResult.workspaces[0].ownerUserId, "user_owner");
    const guestResult = await api("/api/workspaces", 200, { headers: auth(guest) });
    assert.equal(guestResult.workspaces.length, 0);
    const created = await api("/api/workspaces", 201, {
      method: "POST", headers: auth(guest), body: JSON.stringify({ name: "Guest workspace", workspaceId: "guest_workspace", ownerUserId: "user_owner" }),
    });
    assert.equal(created.workspace.ownerUserId, "user_guest");
    await api("/api/workspaces/ws_default/rooms", 403, { headers: auth(guest) });
    await api("/api/workspaces/guest_workspace/rooms", 403, { headers: auth(owner) });
    await api("/api/workspaces/guest_workspace/rooms", 200, { headers: auth(guest) });
    const resetBody = JSON.stringify({ adapterId: "chromium-cdp-browser", environmentId: "no-driver-needed" });
    await api("/api/environment/context/reset", 403, { method: "POST", headers: auth(guest), body: resetBody });
    assert.deepEqual(await api("/api/environment/context/reset", 200, {
      method: "POST", headers: auth(owner), body: resetBody,
    }), { reset: true, pendingObservation: false });
    const guestRoom = await api("/api/workspaces/guest_workspace/rooms", 201, {
      method: "POST", headers: auth(guest), body: JSON.stringify({ name: "Guest local process scope" }),
    });
    const roomId = guestRoom.room.roomId;
    await api(`/api/rooms/${roomId}/mcp/servers`, 403, {
      method: "POST", headers: auth(guest), body: JSON.stringify({ command: "should-not-spawn", name: "Denied" }),
    });
    await api("/api/acp/sessions", 403, {
      method: "POST", headers: auth(guest), body: JSON.stringify({ roomId, provider: "should-not-spawn" }),
    });
    const guestCreated=await api(`/api/rooms/${roomId}/sessions`,201,{
      method:"POST",headers:auth(guest),body:JSON.stringify({provider:"gemini",label:"Guest config"}),
    });
    // Having an owned configuration and room role cannot authorize use of
    // the host OS account, or let the platform owner impersonate its owner.
    await api(`/api/acp/sessions/${guestCreated.session.sessionId}/start`,403,{
      method:"POST",headers:auth(guest),body:"{}",
    });
    await api(`/api/acp/sessions/${guestCreated.session.sessionId}/start`,403,{
      method:"POST",headers:auth(owner),body:"{}",
    });
    await api("/api/acp/sessions", 400, {
      method: "POST", headers: auth(owner), body: JSON.stringify({ provider: "should-not-spawn" }),
    });
    assert.ok(existsSync(join(dir, "data", "identity.sqlite")));
  } finally {
    await stop(run);
    for (const token of [owner, guest, unknown]) {
      assert.equal(run.out().includes(token), false, "credential printed to stdout");
      assert.equal(run.err().includes(token), false, "credential printed to stderr");
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
test("source server enforces token identity and workspace isolation", { timeout: 20_000 }, async () => {
  await verifyRuntime(sourceEntry);
});
test("compiled server enforces token identity and workspace isolation", { timeout: 30_000 }, async () => {
  // Separate fresh output; works even when npm test runs before npm build.
  const build = mkdtempSync(join(repo, ".identity-test-build-"));
  try {
    const compile = spawnSync(process.execPath, [join(repo, "node_modules/typescript/bin/tsc"), "--outDir", build], {
      cwd: repo, encoding: "utf8", timeout: 20_000,
    });
    assert.equal(compile.status, 0, "isolated TypeScript compile failed");
    await verifyRuntime([join(build, "server.js")]);
  } finally {
    rmSync(build, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test("unsafe runtime configuration aborts before database and workspace creation", { timeout: 20_000 }, async () => {
  for (const extra of [
    { UAP_ENABLE_INSECURE_DEV_AUTH: "true" },
    { HOST: "0.0.0.0" },
    { UAP_LOCAL_AUTH_JSON: "" },
    { NODE_ENV: "production" },
  ]) {
    const dir = mkdtempSync(join(tmpdir(), "uap-bad-auth-"));
    const run = start(sourceEntry, processEnv(dir, extra));
    try {
      const kill = setTimeout(() => run.child.kill("SIGKILL"), 5_000);
      kill.unref();
      try {
        const [code] = await run.done;
        assert.ok(code !== null && code !== 0, "unsafe config did not reject startup");
      } finally { clearTimeout(kill); }
      assert.equal(run.out().includes("listening on"), false);
      assert.equal(existsSync(join(dir, "data")), false);
      assert.equal(existsSync(join(dir, "workspaces")), false);
      assert.equal(run.err().includes(config), false, "configuration echoed in error");
    } finally {
      await stop(run);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

test("dashboard token mode derives identity from real local API and rejects stale responses", { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "uap-auth-ui-"));
  const run = start(sourceEntry, processEnv(dir));
  try {
    const base = "http://127.0.0.1:" + await waitForPort(run);
    const html = await (await fetch(base + "/", { headers: { accept: "text/html" } })).text();
    assert.match(html, /<input id="token" type="password"/);
    assert.match(html, /<label for="auth-mode">/);
    assert.match(html, /id="disconnect"/);
    const script = await (await fetch(base + "/ui/dashboard.js")).text();
    assert.doesNotMatch(script, /localStorage|sessionStorage|document\.cookie|innerHTML|console\./);
    const { runInNewContext } = await import("node:vm");
    class Element {
      value = "";
      textContent = "";
      disabled = false;
      hidden = false;
      children: Element[] = [];
      listeners = new Map<string, () => unknown>();
      attributes = new Map<string, string>();
      setAttribute(name: string, value: string) { this.attributes.set(name, value); }
      constructor(public readonly select = false) {}
      addEventListener(name: string, listener: () => unknown) { this.listeners.set(name, listener); }
      replaceChildren(...children: Element[]) { this.children = children; if (this.select) this.value = ""; }
      add(child: Element) { this.children.push(child); if (this.children.length === 1) this.value = child.value; }
      append(child: Element) { this.children.push(child); }
      querySelectorAll() { return []; }
      async fire(name: string) { await this.listeners.get(name)?.(); }
    }
    class Option extends Element {
      constructor(label: string, value: string) { super(); this.textContent = label; this.value = value; }
    }
    const elements = new Map<string, Element>();
    const get = (id: string) => {
      if (!elements.has(id)) elements.set(id, new Element(["workspace", "room", "session", "recipient", "provider", "catalog-template"].includes(id)));
      return elements.get(id)!;
    };
    get("auth-mode").value = "bearer";
    get("actor").value = "spoofed_owner";
    let calls = 0;
    let hold = false;
    let release: (() => void) | undefined;
    let requested: (() => void) | undefined;
    const requestedPromise = new Promise<void>(resolve => requested = resolve);
    runInNewContext(script, {
      document: { getElementById: get, createElement: () => new Element() },
      Option,
      fetch: async (url: string, options: RequestInit) => {
        calls++;
        assert.ok(url.startsWith("/api/"));
        assert.equal(url.includes(owner) || url.includes(guest), false);
        assert.equal(typeof options.body === "string" && (options.body.includes(owner) || options.body.includes(guest)), false);
        assert.equal(new Headers(options.headers).has("x-actor-user-id"), false);
        const response = await fetch(base + url, options);
        if (hold && url === "/api/identity") {
          requested?.();
          await new Promise<void>(resolve => release = resolve);
        }
        return response;
      }
    });
    assert.equal(calls, 0, "page must not authenticate automatically");
    get("token").value = owner;
    await get("connect").fire("click");
    assert.equal(get("token").value, "");
    assert.match(get("identity-detail").textContent, /user_owner/);
    assert.equal(get("workspace").value, "ws_default");
    assert.equal(get("actor").disabled, true);
    await get("disconnect").fire("click");
    assert.equal(get("workspace").value, "");
    assert.equal(get("create-room").disabled, true);
    assert.match(get("identity-detail").textContent, /Bağlı kimlik yok/);
    get("token").value = guest;
    await get("connect").fire("click");
    assert.match(get("identity-detail").textContent, /user_guest/);
    assert.equal(get("workspace").value, "");
    await get("disconnect").fire("click");
    get("token").value = unknown;
    await get("connect").fire("click");
    assert.match(get("status").textContent, /Bağlantı kurulamadı/);
    assert.equal(get("status").attributes.get("data-error"), "true");
    assert.equal(get("token").value, "");
    hold = true;
    get("token").value = owner;
    const late = get("connect").fire("click");
    await requestedPromise;
    get("auth-mode").value = "dev";
    await get("auth-mode").fire("change");
    release?.();
    await late;
    assert.equal(get("workspace").value, "");
    assert.equal(get("token").value, "");
    assert.match(get("identity-detail").textContent, /Bağlı kimlik yok/);
    assert.match(get("status").textContent, /Kimlik modu değişti/);
    assert.equal(get("status").attributes.get("data-error"), "false");
    for (const element of elements.values()) {
      assert.equal(element.value.includes(owner) || element.value.includes(guest), false);
      assert.equal(element.textContent.includes(owner) || element.textContent.includes(guest), false);
    }
  } finally {
    await stop(run);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
