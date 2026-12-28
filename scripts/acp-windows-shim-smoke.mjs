/**
 * Windows-only synthetic npm-style ACP shim smoke, separate from the
 * portable trusted-node fixture tests. Build first. No provider accounts,
 * no external network, no runtime overrides, and no raw process diagnostics.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.error("This standalone smoke requires native Windows; the portable ACP suite runs separately.");
  process.exit(2);
}

const temp = mkdtempSync(join(tmpdir(), "uap-windows-shim-"));
const bin = join(temp, "bin with spaces");
const home = join(temp, "home");
const workspaceRoot = join(temp, "workspaces");
const shimMarker = join(bin, "shim-invoked.marker");
const nodeMarker = join(bin, "node-invoked.marker");
let manager;
let stage = "fixture-setup";
let failed = false;
let expectedRoomDirectory;
const result = {
  platform: "win32",
  probeExtensionless: false,
  probeExplicitCmd: false,
  probeFullEnv: null,
  probeProviderEnv: null,
  probeProviderEnvExplicitCmd: null,
  roomDirectoryCreated: false,
  errorCategory: null,
  providerExitCode: null,
  shimInvoked: false,
  nodeInvoked: false,
  acpReady: false,
  promptVerified: false,
  stopVerified: false,
  cleanupVerified: false,
  failedStage: null,
  statusCode: null,
};
try {
  for (const dir of [bin, home, workspaceRoot]) mkdirSync(dir, { recursive: true });
  // Explicit clean child environment. Never pass any provider credentials
  // or real profile directories, even when invoked outside GitHub CI.
  const allowed = new Set(["SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE"]);
  for (const name of Object.keys(process.env)) {
    if (!allowed.has(name.toUpperCase())) delete process.env[name];
  }
  const cmd = process.env.ComSpec || join(process.env.SystemRoot ?? "", "System32", "cmd.exe");
  assert.ok(isAbsolute(cmd) && existsSync(cmd), "Windows command interpreter unavailable");
  process.env.ComSpec = cmd;
  process.env.PATH = [bin, dirname(process.execPath)].join(delimiter);
  process.env.PATHEXT = ".EXE;.CMD";
  for (const name of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "HOMEPATH"]) {
    process.env[name] = home;
  }

  copyFileSync(fileURLToPath(new URL("../src/tests/fixtures/fake-acp-agent.mjs", import.meta.url)), join(bin, "fake-acp-agent.mjs"));
  writeFileSync(join(bin, "fixture-entry.mjs"),
    'import { writeFileSync } from "node:fs";\n' +
    'writeFileSync(new URL("./node-invoked.marker", import.meta.url),"fixture");\n' +
    'await import("./fake-acp-agent.mjs");\n');
  // The trusted absolute Node path avoids a second, unrelated PATH lookup.
  // Reject metacharacters rather than interpolate an unsafe host path.
  assert.ok(isAbsolute(process.execPath) && !/[%!\r\n"]/u.test(process.execPath), "Unsupported fixture Node executable path");
  writeFileSync(join(bin, "gemini.cmd"),
    '@echo off\r\nsetlocal DisableDelayedExpansion\r\n' +
    'echo fixture>"%~dp0shim-invoked.marker"\r\n' +
    'if not "%~1"=="--acp" exit /b 23\r\n' +
    `"${process.execPath}" "%~dp0fixture-entry.mjs"\r\n`);
  writeFileSync(join(bin, "uap-probe.cmd"),
    '@echo off\r\nif not "%~1"=="--acp" exit /b 24\r\necho UAP_SYNTHETIC_PROBE\r\n');

  stage = "cmd-probe";
  // Independently distinguish cmd resolution/quoting from Node/ACP boot.
  // Keep only the bounded boolean; do not print stdout/stderr or host paths.
  const probe = (command) => {
    const ran = spawnSync(cmd, ["/d", "/s", "/c", `""${command}" "--acp""`], {
      cwd: workspaceRoot, env: process.env, encoding: "utf8",
      windowsHide: true, windowsVerbatimArguments: true, shell: false,
      timeout: 3_000, maxBuffer: 4_096,
    });
    return ran.status === 0 && ran.stdout?.trim() === "UAP_SYNTHETIC_PROBE";
  };
  result.probeExtensionless = probe("uap-probe");
  result.probeExplicitCmd = probe("uap-probe.cmd");

  stage = "gemini-preflight";
  // Mirror exactly the manager's trusted common allowlist (all provider
  // credentials are absent from this deliberately synthetic environment).
  // Probe the actual shim with pipes and a single initialize frame, not only
  // a separate echo script. Keep all stdout/stderr private and bounded.
  const commonKeys = [
    "PATH", "Path", "PATHEXT", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "SYSTEMROOT", "WINDIR",
    "ComSpec", "LANG", "LC_ALL", "TERM", "NO_COLOR", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS",
  ];
  const projectedEnv = {};
  for (const name of commonKeys) {
    if (process.env[name] !== undefined) projectedEnv[name] = process.env[name];
  }
  const probeDirectory = join(workspaceRoot, "room-probe");
  mkdirSync(probeDirectory);
  const classifySpawn = (error) => {
    const code = error?.code;
    return ["ENOENT","EINVAL","EACCES","EPERM","ETIMEDOUT","EPIPE","ENOBUFS","UNKNOWN"].includes(code) ? code : error ? "other" : null;
  };
  const clearMarkers = () => {
    rmSync(shimMarker,{force:true});
    rmSync(nodeMarker,{force:true});
  };
  const rawProviderProbe = (command, env) => {
    clearMarkers();
    const ran = spawnSync(cmd, ["/d","/s","/c",`""${command}" "--acp""`], {
      cwd: probeDirectory, env,
      input: JSON.stringify({jsonrpc:"2.0",id:1,method:"initialize",
        params:{protocolVersion:1,clientCapabilities:{}}})+"\n",
      encoding:"utf8",windowsHide:true,windowsVerbatimArguments:true,shell:false,
      timeout:5_000,maxBuffer:8_192,
    });
    let initializeVerified=false;
    try {
      initializeVerified = ran.stdout?.split(/\r?\n/).some(line=>{
        if (!line.trim()) return false;
        const item=JSON.parse(line);
        return item.id===1 && item.result?.protocolVersion===1;
      }) ?? false;
    } catch {}
    const facts = {
      status: Number.isSafeInteger(ran.status) ? ran.status : null,
      error: classifySpawn(ran.error),
      shimInvoked: existsSync(shimMarker),
      nodeInvoked: existsSync(nodeMarker),
      initializeVerified,
    };
    clearMarkers();
    return facts;
  };
  result.probeFullEnv=rawProviderProbe("gemini", process.env);
  result.probeProviderEnv=rawProviderProbe("gemini", projectedEnv);
  result.probeProviderEnvExplicitCmd=rawProviderProbe("gemini.cmd", projectedEnv);

  stage = "acp-start";
  const { ACPPlatformSessionManager } = await import("../dist/adapters/acp.js");
  const { InMemoryPlatformStore } = await import("../dist/platform/store.js");
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("Synthetic Windows ACP", "owner");
  const room = store.createRoom(workspace.workspaceId, "owner", "Fixture");
  expectedRoomDirectory = join(workspaceRoot,"room-"+createHash("sha256").update(room.roomId).digest("hex").slice(0,24));
  manager = new ACPPlatformSessionManager(store, { workspaceRoot, startupTimeoutMs: 5_000, promptTimeoutMs: 5_000 });
  // No providerCommands override: exactly the built-in Gemini profile, which
  // must resolve to our isolated synthetic gemini.cmd and never a real CLI.
  const started = await manager.startSession({ roomId: room.roomId, actorUserId: "owner", provider: "gemini", label: "Synthetic shim" });
  result.shimInvoked = existsSync(shimMarker);
  result.nodeInvoked = existsSync(nodeMarker);
  assert.ok(result.shimInvoked && result.nodeInvoked && started.session.status === "ready");
  result.acpReady = true;

  stage = "acp-prompt";
  const reply = await manager.prompt(started.session.sessionId, "owner", "windows-shim-fixture");
  assert.equal(reply.response, "fake reply: windows-shim-fixture");
  assert.equal(reply.stopReason, "end_turn");
  result.promptVerified = true;

  stage = "acp-stop";
  const stopped = await manager.stopSession(started.session.sessionId, "owner");
  assert.equal(stopped.status, "stopped");
  assert.deepEqual(manager.managedSessionIds("owner"), []);
  result.stopVerified = true;
} catch (error) {
  failed = true;
  result.failedStage = stage;
  if (typeof error?.statusCode === "number" && Number.isSafeInteger(error.statusCode)) result.statusCode = error.statusCode;
  // Map only known diagnostic classes to literals. Never print raw error
  // messages, paths or child output, even in this synthetic test.
  const message = error instanceof Error ? error.message : "";
  const exit = /ACP process exited \(code=(-?\d+), signal=(?:null|SIG[A-Z]+)\)/.exec(message);
  if (exit && Number.isSafeInteger(Number(exit[1]))) {
    result.errorCategory="provider-exit";
    result.providerExitCode=Number(exit[1]);
  } else if (/\b(?:ENOENT|EINVAL|EACCES|EPERM)\b/.test(message)) {
    result.errorCategory="spawn-or-filesystem";
    const match=/\b(ENOENT|EINVAL|EACCES|EPERM)\b/.exec(message);
    result.errorCategory=match?.[1] ?? "spawn-or-filesystem";
  } else if (/working directory|workspace root/i.test(message)) result.errorCategory="working-directory";
  else if (/timed out/i.test(message)) result.errorCategory="timeout";
  else if (/authorization changed|stopped during startup/i.test(message)) result.errorCategory="authority";
  else if (/protocol|JSON-RPC|invalid session\/new/i.test(message)) result.errorCategory="protocol";
  else result.errorCategory="other";
} finally {
  result.roomDirectoryCreated = !!expectedRoomDirectory && existsSync(expectedRoomDirectory);
  result.shimInvoked ||= existsSync(shimMarker);
  result.nodeInvoked ||= existsSync(nodeMarker);
  try {
    if (manager) await manager.stopAll();
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    result.cleanupVerified = true;
  } catch {
    failed = true;
    result.failedStage ??= "cleanup";
  }
}
console.log(JSON.stringify(result));
if (failed) process.exitCode = 1;
else console.log("PASS native Windows synthetic ACP npm shim, prompt and stop");
