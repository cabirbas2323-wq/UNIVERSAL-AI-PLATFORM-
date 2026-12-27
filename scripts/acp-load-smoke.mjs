/**
 * Opt-in, bounded Linux-only fake ACP integration/load smoke. Build first.
 * No account credentials, no real provider executable, no external network.
 * This validates simultaneous process/session lifecycle, not AI throughput.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const allowed = new Set([4, 12, 25, 50]);
const arg = process.argv.slice(2);
const requested = arg.length === 0 ? 12 : arg.length === 1 && /^--sessions=\d+$/.test(arg[0]) ? Number(arg[0].slice(11)) : NaN;
if (!allowed.has(requested)) {
  console.error("Usage: node scripts/acp-load-smoke.mjs [--sessions=4|12|25|50]");
  process.exit(2);
}
if (process.platform !== "linux") {
  console.error("This load smoke requires Linux /proc and POSIX fixture execution; native Windows/macOS unverified.");
  process.exit(2);
}
const root = fileURLToPath(new URL("../", import.meta.url));
const compiled = resolve(root, "dist/server.js");
if (!existsSync(compiled)) {
  console.error("Run npm run build first.");
  process.exit(2);
}
const temp = mkdtempSync(join(tmpdir(), "uap-load-smoke-"));
const bin = join(temp, "bin"), home = join(temp, "home");
const paths = ["gemini", "codex-acp", "claude-agent-acp"].map(name => join(bin, name));
const pidDir = join(temp, "fixture-pids");
let runtime;
const sessions = [];
const measurements = { requested, livePeak: 0, promptCount: 0, stoppedCount: 0, timingsMs: {}, memory: {},
  perRoomCapDenied: false, totalCapDenied: false, orphanCount: null, success: false };
const batches = 4;
const roomCap = Math.min(6, requested);
const started = performance.now();
let signalName;
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    signalName = signal;
    if (runtime && !runtime.outcome) runtime.child.kill("SIGTERM");
  });
}
const stopIfInterrupted = () => {
  if (signalName) throw new Error("Interrupted: " + signalName);
};

function mib(kb) { return Math.round(kb / 1024 * 10) / 10; }
function readKB(path, name) {
  try {
    const match = new RegExp("^" + name + ":\\s+(\\d+) kB$", "m").exec(readFileSync(path, "utf8"));
    return match ? Number(match[1]) : null;
  } catch { return null; }
}
function rss(pid) { return readKB("/proc/" + pid + "/status", "VmRSS"); }
function memory() {
  const available = readKB("/proc/meminfo", "MemAvailable");
  let cgroupRemaining = null;
  try {
    const max = readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim();
    const current = Number(readFileSync("/sys/fs/cgroup/memory.current", "utf8").trim());
    if (max !== "max" && Number.isSafeInteger(Number(max)) && Number.isSafeInteger(current)) {
      cgroupRemaining = Math.max(0, Number(max) - current) / 1024;
    }
  } catch { /* cgroup v2 memory controller may not be mounted */ }
  return { available, cgroupRemaining };
}
function ensureCapacity() {
  stopIfInterrupted();
  const { available, cgroupRemaining } = memory();
  // Deliberately conservative. Do not start another batch if memory cannot
  // be checked or less than 1.5 GiB remains.
  const minKB = 1.5 * 1024 * 1024;
  if (available === null || available < minKB ||
      (cgroupRemaining !== null && cgroupRemaining < minKB)) {
    throw new Error("Stopped before next batch: available memory below 1.5 GiB or unavailable.");
  }
}
function isKnownFixture(pid) {
  try {
    const command = readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\0");
    return paths.some(path => command.includes(path));
  } catch { return false; }
}
function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}
function fixturePids() {
  // Only our instrumented fixture wrappers register PIDs; never enumerate
  // unrelated processes. Validate the recorded PID still runs our unique path.
  if (!existsSync(pidDir)) return [];
  return readdirSync(pidDir).filter(name => /^\d+$/.test(name)).map(Number)
    .filter(pid => isKnownFixture(pid));
}
async function until(check, description, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("Timed out: " + description);
}
async function startRuntime() {
  const child = spawn(process.execPath, [compiled], {
    cwd: root,
    env: {
      PATH: bin, HOME: home, TMPDIR: temp,
      NODE_ENV: "development", HOST: "127.0.0.1", PORT: "0",
      UAP_ENABLE_INSECURE_DEV_AUTH: "true",
      UAP_DB_PATH: join(temp, "smoke.sqlite"), UAP_WORKSPACE_ROOT: join(temp, "workspaces"),
      // The 12-session total and 6-per-room defaults are exercised unchanged.
      ...(requested !== 12 ? { UAP_ACP_MAX_SESSIONS: String(requested) } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "", outcome;
  const ended = new Promise(resolve => {
    child.once("error", error => { outcome = { error }; resolve(outcome); });
    child.once("exit", (code, signal) => { outcome = { code, signal }; resolve(outcome); });
  });
  child.stdout.on("data", chunk => { if (stdout.length < 65536) stdout += String(chunk); });
  child.stderr.on("data", chunk => { if (stderr.length < 65536) stderr += String(chunk); });
  runtime = { child, ended, get outcome() { return outcome; } };
  let port;
  await until(() => {
    stopIfInterrupted();
    if (outcome) throw new Error("Server exited before startup.");
    port = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];
    return Boolean(port);
  }, "compiled server startup");
  return "http://127.0.0.1:" + port;
}
async function stopRuntime() {
  if (!runtime) return;
  if (!runtime.outcome) runtime.child.kill("SIGTERM");
  let timer;
  try {
    const result = await Promise.race([runtime.ended, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Server failed clean shutdown.")), 8000);
    })]);
    assert.equal(result.code, 0, "Compiled server did not exit cleanly");
  } finally {
    clearTimeout(timer);
    if (!runtime.outcome) {
      runtime.child.kill("SIGKILL");
      await runtime.ended;
    }
    runtime = undefined;
  }
}
function client(base, actor) {
  return async (method, path, body, expected = 200) => {
    stopIfInterrupted();
    const response = await fetch(base + "/api" + path, {
      method, headers: { "x-actor-user-id": actor, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    assert.equal(response.status, expected, method + " " + path);
    return data;
  };
}
async function batch(items, fn) {
  for (let i = 0; i < items.length; i += batches) {
    ensureCapacity();
    const results = await Promise.allSettled(items.slice(i, i + batches).map(fn));
    const failed = results.find(result => result.status === "rejected");
    // Wait for all in-flight starts before unwinding so cleanup knows what ran.
    if (failed) throw failed.reason;
  }
}
const elapsed = start => Math.round((performance.now() - start) * 10) / 10;

try {
  ensureCapacity();
  const initialMemory = memory();
  measurements.memory.initialAvailableMiB = mib(initialMemory.available);
  mkdirSync(bin); mkdirSync(home); mkdirSync(pidDir);
  writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  // PATH includes only fixture names and exact current Node executable.
  symlinkSync(process.execPath, join(bin, "node"));
  copyFileSync(join(root, "src/tests/fixtures/fake-acp-agent.mjs"), join(bin, "fake-acp-agent.mjs"));
  for (const file of paths) {
    // A tiny local wrapper registers the PID then imports the unchanged mock.
    // This allows cleanup even if an HTTP start fails before returning its PID.
    writeFileSync(file, [
      "#!/usr/bin/env node",
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      "writeFileSync(join(" + JSON.stringify(pidDir) + ', String(process.pid)), "", { mode: 0o600 });',
      'await import("./fake-acp-agent.mjs");',
      "",
    ].join("\n"), { mode: 0o700 });
    chmodSync(file, 0o700);
  }
  const base = await startRuntime();
  const api = client(base, "load-smoke-owner");
  const { workspace } = await api("POST", "/workspaces", { name: "Disposable fake ACP load" }, 201);
  const rooms = [];
  // Extra empty room allows global-cap denial independently of per-room cap.
  for (let i = 0; i <= Math.ceil(requested / roomCap); i++) {
    const { room } = await api("POST", "/workspaces/" + workspace.workspaceId + "/rooms", { name: "Fake load room " + i }, 201);
    rooms.push(room.roomId);
  }
  const providers = ["gemini", "codex", "claude"];
  const schedule = Array.from({ length: requested }, (_, i) => i);
  const beginStarts = performance.now();
  async function startOne(i) {
    const provider = providers[i % providers.length];
    const roomId = rooms[Math.floor(i / roomCap)];
    const result = await api("POST", "/acp/sessions", { roomId, provider, label: "Synthetic load session " + i }, 201);
    assert.equal(result.session.status, "ready");
    assert.equal(result.simulated, false); // Real stdio subprocess, but fixture only.
    assert.equal(result.provider, provider);
    assert.ok(Number.isInteger(result.processId) && isKnownFixture(result.processId));
    assert.ok(!sessions.some(s => s.processId === result.processId || s.id === result.session.sessionId ||
      s.acpSessionId === result.acpSessionId), "Shared process/session identity");
    sessions.push({ index: i, id: result.session.sessionId, processId: result.processId,
      acpSessionId: result.acpSessionId, roomId });
    measurements.livePeak = Math.max(measurements.livePeak, sessions.length);
  }
  await batch(schedule.slice(0, roomCap), startOne);
  if (requested > roomCap) {
    const denial = await api("POST", "/acp/sessions", { roomId: rooms[0], provider: "gemini", label: "Room cap probe" }, 429);
    assert.match(denial.error, /room ACP session limit/);
    measurements.perRoomCapDenied = true;
  }
  await batch(schedule.slice(roomCap), startOne);
  measurements.timingsMs.startAll = elapsed(beginStarts);
  assert.equal(sessions.length, requested);
  let live = 0;
  for (const roomId of rooms) {
    const result = await api("GET", "/rooms/" + roomId + "/sessions");
    live += result.sessions.filter(session => session.status === "ready").length;
  }
  assert.equal(live, requested);
  for (const session of sessions) assert.ok(isAlive(session.processId) && isKnownFixture(session.processId));
  measurements.livePeak = live;
  const observed = fixturePids();
  assert.equal(observed.length, requested);
  console.log("PASS simultaneously live independent mock processes/sessions: " + live);
  const rssValues = sessions.map(s => rss(s.processId));
  measurements.memory.providerRssSumMiB = rssValues.every(n => n !== null) ? mib(rssValues.reduce((a, b) => a + b, 0)) : null;
  const serverRss = rss(runtime.child.pid);
  measurements.memory.serverRssMiB = serverRss === null ? null : mib(serverRss);
  const loadedMemory = memory();
  measurements.memory.loadedAvailableMiB = loadedMemory.available === null ? null : mib(loadedMemory.available);
  if (loadedMemory.cgroupRemaining !== null) measurements.memory.loadedCgroupRemainingMiB = mib(loadedMemory.cgroupRemaining);
  const globalDenial = await api("POST", "/acp/sessions", { roomId: rooms.at(-1), provider: "gemini", label: "Global cap probe" }, 429);
  assert.match(globalDenial.error, /local ACP session limit/);
  measurements.totalCapDenied = true;
  const promptBegin = performance.now();
  await batch(sessions, async session => {
    const text = "synthetic round trip " + session.index;
    const result = await api("POST", "/acp/sessions/" + session.id + "/prompt", { text });
    assert.equal(result.response, "fake reply: " + text);
    measurements.promptCount++;
  });
  measurements.timingsMs.promptAll = elapsed(promptBegin);
  const stopBegin = performance.now();
  await batch(sessions, async session => {
    const result = await api("POST", "/acp/sessions/" + session.id + "/stop", {});
    assert.equal(result.session.status, "stopped");
    await until(() => !isAlive(session.processId), "fixture exit");
    measurements.stoppedCount++;
  });
  measurements.timingsMs.stopAll = elapsed(stopBegin);
  await stopRuntime();
  assert.ok(sessions.every(session => !isAlive(session.processId)), "Known PID did not exit");
  assert.equal(fixturePids().length, 0);
  measurements.success = true;
} catch (error) {
  console.error("ACP load smoke failed:", error.message);
  process.exitCode = 1;
} finally {
  try { await stopRuntime(); } catch (error) {
    console.error("Runtime shutdown failed:", error.message);
    process.exitCode = 1;
    measurements.success = false;
  }
  const orphans = fixturePids();
  measurements.orphanCount = orphans.length;
  if (orphans.length) {
    // Only kill an executable path belonging to our unique temp directory.
    measurements.success = false;
    process.exitCode = 1;
    for (const pid of orphans) if (isKnownFixture(pid)) {
      try { process.kill(pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
    try { await until(() => fixturePids().length === 0, "orphan fallback cleanup", 2000); }
    catch {
      for (const pid of fixturePids()) if (isKnownFixture(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
      }
    }
    measurements.remainingOrphanCount = fixturePids().length;
  }
  measurements.timingsMs.total = elapsed(started);
  console.log(JSON.stringify(measurements, null, 2));
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
