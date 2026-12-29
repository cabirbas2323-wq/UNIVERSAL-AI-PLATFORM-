#!/usr/bin/env node
/** Explicit native GUI diagnostic. No browser or screen capture. The child
 * Python process creates and reads ONLY its own synthetic WinForms window. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const mode = argv.length === 1 && ["--probe", "--run"].includes(argv[0]) ? argv[0] : null;
let lastDiagnostic;
function status(kind, reason) {
  console.log(JSON.stringify({ status: kind, reason, nativeVerified: kind === "passed",
    ...(lastDiagnostic ? { diagnostic: lastDiagnostic } : {}) }));
  process.exitCode = kind === "failed" ? 1 : kind === "blocked" ? 2 : 0;
}
function require(condition) {
  if (!condition) throw new Error("fixture contract violation");
}
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exactKeys(value, fields) {
  return record(value) && Object.keys(value).sort().join("/") === [...fields].sort().join("/");
}
function finitePair(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}

function validatedDiagnostic(value) {
  const keys = ["fixtureBackend", "compilerStatus", "compilerStarted", "compilerExitCode", "compilerErrorCodes",
    "processLaunched", "processExitCode", "stageFilePresent", "stage", "assemblyLoaded",
    "handleCreated", "managedVisible", "nativeVisible", "readyFilePresent", "readyFileValid",
    "startupError", "stderrCategory", "workerStage", "childCleaned"];
  require(exactKeys(value, keys));
  require(value.fixtureBackend === "netfx_csc" &&
    ["not_started", "unavailable", "launch_unavailable", "timeout", "failed", "compiled"].includes(value.compilerStatus));
  require(Array.isArray(value.compilerErrorCodes) && value.compilerErrorCodes.length <= 8 &&
    new Set(value.compilerErrorCodes).size === value.compilerErrorCodes.length &&
    value.compilerErrorCodes.every(code => typeof code === "string" && /^CS[0-9]{4}$/.test(code)));
  require(["compilerStarted", "processLaunched", "stageFilePresent", "readyFilePresent", "readyFileValid", "childCleaned"]
    .every(key => typeof value[key] === "boolean"));
  require(["assemblyLoaded", "handleCreated", "managedVisible", "nativeVisible"]
    .every(key => value[key] === null || typeof value[key] === "boolean"));
  require(["compilerExitCode", "processExitCode"].every(key => value[key] === null ||
    (Number.isInteger(value[key]) && value[key] >= -2147483648 && value[key] <= 4294967295)));
  require(["unreported", "script_started", "program_started", "assemblies_loaded", "form_created", "controls_created",
    "handle_created", "window_shown", "handshake_written", "message_loop_entered",
    "message_loop_exited"].includes(value.stage));
  require(["unreported", "none", "status_write_failed", "assembly_load_failed", "form_creation_failed",
    "control_creation_failed", "handle_creation_failed", "window_show_failed", "managed_window_not_visible",
    "timer_creation_failed", "handshake_write_failed", "message_loop_failed"].includes(value.startupError));
  require(["none", "execution_policy", "script_parse_or_arguments", "access_denied", "unclassified"]
    .includes(value.stderrCategory));
  require(["not_started", "launching", "desktop_gate", "handle_check", "backend_init", "uia_root",
    "selected_traversal", "projection_check", "completed", "timeout", "invalid_response"].includes(value.workerStage));
  return Object.fromEntries(keys.map(key => [key, value[key]]));
}

async function main() {
  if (!mode) { status("failed", "explicit_probe_or_run_required"); return; }
  if (process.platform !== "win32") { status("blocked", "not_windows"); return; }
  const python = process.env.UAP_TOUCHPOINT_TEST_PYTHON;
  // Require a chosen interpreter (normally a disposable venv). Never install
  // packages, discover devices, or fall back to a different Python here.
  if (!python) { status("blocked", "isolated_python_required"); return; }
  let TouchpointDesktopAdapter;
  if (mode === "--run") {
    try {
      ({ TouchpointDesktopAdapter } = await import("../dist/adapters/touchpoint-desktop.js"));
    } catch {
      status("blocked", "adapter_build_required");
      return;
    }
  }
  const env = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "USERPROFILE", "APPDATA",
    "LOCALAPPDATA", "TEMP", "TMP", "HOME", "TMPDIR", "LANG", "LC_ALL", "COMSPEC"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.PYTHONNOUSERSITE = "1";
  env.PYTHONDONTWRITEBYTECODE = "1";
  const py = fileURLToPath(new URL("./touchpoint-windows-native-smoke.py", import.meta.url));
  const launched = spawnSync(python, [py, mode === "--probe" ? "--probe" : "--fixture-json"], {
    env, windowsHide: true, shell: false, encoding: "utf8",
    timeout: 65_000, maxBuffer: 1_500_000, stdio: ["ignore", "pipe", "pipe"],
  });
  if (launched.error) {
    status("blocked", launched.error.code === "ETIMEDOUT" ? "controller_timeout" : "python_controller_unavailable");
    return;
  }
  const result = JSON.parse(launched.stdout);
  require(record(result) && /^[a-z_]{1,64}$/.test(result.reason) &&
    ["ready", "passed", "blocked", "failed"].includes(result.status));
  if (mode === "--run") lastDiagnostic = validatedDiagnostic(result.diagnostic);
  else require(!Object.hasOwn(result, "diagnostic"));
  if (result.status !== "passed") {
    require(!Object.hasOwn(result, "projection") && result.nativeVerified === false);
    if (result.status === "ready") require(mode === "--probe" && launched.status === 0);
    else require(launched.status === (result.status === "blocked" ? 2 : 1));
    status(result.status, result.reason);
    return;
  }
  require(mode === "--run" && launched.status === 0 && result.reason === "native_fixture_observed" && result.nativeVerified === true);
  require(lastDiagnostic.fixtureBackend === "netfx_csc" && lastDiagnostic.compilerStatus === "compiled" &&
    lastDiagnostic.compilerStarted && lastDiagnostic.compilerExitCode === 0 &&
    lastDiagnostic.processLaunched && lastDiagnostic.readyFileValid && lastDiagnostic.nativeVisible === true &&
    lastDiagnostic.workerStage === "completed" && lastDiagnostic.childCleaned);
  const payload = result.projection;
  require(exactKeys(payload, ["ok", "windows", "elements", "truncated"]) && payload.ok === true &&
    typeof payload.truncated === "boolean" && Array.isArray(payload.windows) && payload.windows.length === 1 &&
    Array.isArray(payload.elements) && payload.elements.length > 0 && payload.elements.length <= 120);
  const window = payload.windows[0];
  require(exactKeys(window, ["id", "size", "position", "is_active", "is_visible"]) &&
    typeof window.id === "string" && window.id.startsWith("uia:") && finitePair(window.position) &&
    finitePair(window.size) && window.size.every(v => v > 0) && window.is_visible === true);
  // Feed the genuine native projection through UAP's normal Node adapter
  // transformation. The injected runner is fixture-only, never an HTTP route.
  let calls = 0;
  const adapter = new TouchpointDesktopAdapter({ runner: async request => {
    calls++;
    require(exactKeys(request, ["operation", "environmentId", "includeLabels"]) &&
      request.operation === "observe" && request.environmentId === window.id && request.includeLabels === false);
    return payload;
  } });
  const observed = await adapter.observe({ environmentId: window.id, requestedBy: "synthetic-fixture-owner" });
  require(calls === 1 && observed.environmentId === window.id && observed.adapterId === "touchpoint-native-desktop" &&
    observed.frames.length === 1 && observed.frames[0].space === "window" && observed.frames[0].unit === "pixel" &&
    observed.frames[0].screenOffsetX === window.position[0] && observed.frames[0].screenOffsetY === window.position[1] &&
    observed.frames[0].width === window.size[0] && observed.frames[0].height === window.size[1] &&
    observed.elements.length === payload.elements.length && observed.events.length === 0);
  const actualRoles = new Set();
  for (const [index, element] of observed.elements.entries()) {
    const raw = payload.elements[index];
    require(exactKeys(raw, ["id", "role", "bounds", "states"]) &&
      element.elementId === "touchpoint:" + raw.id && element.role === raw.role &&
      element.frameId === observed.frames[0].frameId && element.label === undefined &&
      element.bounds.x === raw.bounds[0] - window.position[0] &&
      element.bounds.y === raw.bounds[1] - window.position[1] &&
      element.bounds.width === raw.bounds[2] && element.bounds.height === raw.bounds[3] &&
      Object.keys(element).every(k => ["elementId", "role", "bounds", "frameId", "visible", "enabled", "attributes"].includes(k)));
    if (element.visible === true && element.bounds.width > 0 && element.bounds.height > 0 &&
        element.bounds.x < observed.frames[0].width && element.bounds.y < observed.frames[0].height &&
        element.bounds.x + element.bounds.width > 0 && element.bounds.y + element.bounds.height > 0) {
      actualRoles.add(element.role);
    }
  }
  require(["button", "text_field", "check_box"].every(role => actualRoles.has(role)));
  require(observed.metadata.windowVisible === true && observed.metadata.screenshotsCollected === false &&
    observed.metadata.valuesCollected === false && observed.metadata.descriptionsCollected === false &&
    observed.metadata.actionsSupported === false && !Object.hasOwn(observed.metadata, "windowTitle") &&
    !Object.hasOwn(observed.metadata, "application") && !JSON.stringify(observed).includes("UAP-FIXTURE-"));
  status("passed", "native_fixture_and_adapter_verified");
}

try {
  await main();
} catch {
  // Never print upstream stdout/stderr, stack traces, raw IDs or window data.
  status("failed", "native_fixture_contract_failed");
}
