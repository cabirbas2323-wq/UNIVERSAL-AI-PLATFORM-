/** Optional local acceptance: actual Chromium CDP before/after evidence for
 * a fixed host-owned synthetic fixture. No arbitrary UI executor/API. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { ChromiumCdpBrowserAdapter } from "../dist/adapters/chromium-cdp.js";
import { runVerifiedStructuralAction, structuralActionResourceId, STRUCTURAL_ACTION_RESOURCE_TYPE } from "../dist/environment/verified-action-runner.js";
import { InMemoryPlatformStore } from "../dist/platform/store.js";
import { ActionPolicy, ActionStatus, PermissionEffect, PrincipalType } from "../dist/platform/security.js";

const module = process.env.PLAYWRIGHT_MODULE;
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
const isolatedChromium = process.env.UAP_ISOLATED_CHROMIUM === "1";
let versions;
const listen = async server => {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return server.address().port;
};
const close = async server => {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
};
const noPrivate = value => assert.doesNotMatch(JSON.stringify(value), /PRIVATE_SYNTHETIC_(?:TITLE|LABEL)|data:image|screenshotData/i);
const noRawPolicy = value => {
  noPrivate(value);
  assert.doesNotMatch(JSON.stringify(value), /127\.0\.0\.1|documentIdentity|pageOrigin|raw screenshot/i);
};

let browser, server, reservation, report;
let stage = "configuration";
try {
  assert.ok(module && isAbsolute(module) && executablePath && isAbsolute(executablePath), "Trusted absolute paths required");
  const moduleVersion = JSON.parse(await readFile(join(dirname(module), "package.json"), "utf8")).version;
  const version = execFileSync(executablePath, ["--version"], { timeout: 5_000, encoding: "utf8", maxBuffer: 16_384 }).trim();
  const versionMatch = version.match(/^Chromium ([0-9]+(?:\.[0-9]+){2,3})\b/);
  assert.ok(versionMatch, "Chromium version could not be identified");
  versions = { playwright: moduleVersion, chromium: versionMatch[1] };
  const { chromium } = await import(pathToFileURL(module).href);

  stage = "loopback_setup";
  reservation = createServer();
  const debugPort = await listen(reservation);
  await close(reservation);
  server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/") { res.writeHead(404); res.end(); return; }
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("content-security-policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    res.setHeader("cache-control", "no-store");
    res.end('<!doctype html><title>PRIVATE_SYNTHETIC_TITLE</title><style>body{margin:0}button{position:absolute;left:50px;top:30px;width:100px;height:28px}</style><button id="fixture-target">PRIVATE_SYNTHETIC_LABEL</button><script>let n=0;const target=document.getElementById("fixture-target");target.addEventListener("click",()=>{n++;if(n===4){target.remove();return;}target.style.left=["220px","230px","300px"][n-1];});</script>');
  });
  const port = await listen(server);
  const origin = "http://127.0.0.1:" + port;
  stage = isolatedChromium ? "isolated_disposable_browser" : "sandboxed_browser";
  browser = await chromium.launch({ headless: true, chromiumSandbox: !isolatedChromium, executablePath, timeout: 15_000,
    args: ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + debugPort,
      "--disable-background-networking", "--disable-component-update"] });
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1,
    serviceWorkers: "block", acceptDownloads: false });
  await context.route("**/*", route => route.request().url() === origin + "/" ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(origin + "/", { timeout: 10_000 });
  const cdp = new ChromiumCdpBrowserAdapter({ endpoint: "http://127.0.0.1:" + debugPort });

  stage = "selected_native_structure";
  const targets = (await cdp.listTargets()).filter(t => t.pageOrigin === origin);
  assert.equal(targets.length, 1);
  const environmentId = targets[0].environmentId;
  const actor = "fixture-owner";
  const request = { environmentId, requestedBy: actor, includeLabels: false, includePageTitle: false, includeVisualEvidence: false };
  async function readStructure(req) {
    assert.deepEqual(req, request);
    // Genuine timestamps, separated by waits to avoid equal millisecond ticks.
    await delay(4);
    const observation = await cdp.observe(req);
    await delay(4);
    assert.equal(observation.environmentId, environmentId);
    assert.equal(observation.adapterId, cdp.descriptor.adapterId);
    assert.equal(observation.metadata.screenshotsCollected, false);
    assert.equal(observation.metadata.labelsIncluded, false);
    assert.equal(observation.metadata.pageTitleIncluded, false);
    assert.ok(observation.elements.every(e => e.label === undefined));
    assert.ok(observation.evidence.some(e => e.source === "structural" && e.capturedAt === observation.capturedAt));
    noPrivate(observation);
    return observation;
  }
  // Host explicitly selects its own synthetic target by structure; no action
  // authorization is implied by this separate initial read.
  const initial = await readStructure(request);
  const buttons = initial.elements.filter(e => e.role === "button");
  assert.equal(buttons.length, 1);
  const elementId = buttons[0].elementId;
  assert.deepEqual(buttons[0].bounds, { x: 50, y: 30, width: 100, height: 28 });

  function createCase(operation, minDistance, callback, revokeAfter = false) {
    const store = new InMemoryPlatformStore();
    const workspace = store.createWorkspace("Synthetic local fixture", actor);
    const room = store.createRoom(workspace.workspaceId, actor, "Own fixture");
    const policy = new ActionPolicy(store);
    const input = { roomId: room.roomId, actorUserId: actor, principalType: PrincipalType.USER, principalId: actor,
      adapterId: cdp.descriptor.adapterId, environmentId, operation, idempotencyKey: "fixture-" + operation,
      expectation: { kind: "position_changed", elementId, minDistance }, timeoutMs: 10_000 };
    let grant, dispatches = 0;
    const observations = [];
    const adapter = {
      adapterId: cdp.descriptor.adapterId,
      async observe(req, signal) {
        assert.equal(signal.aborted, false);
        const observed = await readStructure(req);
        observations.push(observed);
        return observed;
      },
      async dispatch(target, signal) {
        assert.equal(signal.aborted, false);
        assert.equal(target.operation, operation);
        assert.equal(structuralActionResourceId(target), structuralActionResourceId(input));
        dispatches++;
        // Fixed host closure; no caller-supplied selector, JS, URL, or command.
        await callback();
        if (revokeAfter) policy.revokeActionPermission(grant.grantId, actor);
      },
    };
    return {
      input, observations, dispatchCount: () => dispatches,
      grant() {
        grant = policy.grantActionPermission({ ...input,
          resourceType: STRUCTURAL_ACTION_RESOURCE_TYPE, resourceId: structuralActionResourceId(input),
          effect: PermissionEffect.ALLOW });
      },
      async run(otherInput = input) {
        const result = await runVerifiedStructuralAction(policy, adapter, otherInput);
        const recorded = policy.exportSnapshot();
        assert.equal(recorded.actions.find(x => x.actionId === result.action.actionId)?.status, result.action.status);
        noRawPolicy(result);
        noRawPolicy(recorded);
        return result;
      },
    };
  }
  function evidenceDigest(result) {
    assert.match(result.action.evidenceRef, /^structural:v1:sha256:[0-9a-f]{64}$/);
    return true;
  }
  function observedX(observation) {
    return observation.elements.find(e => e.elementId === elementId)?.bounds?.x;
  }
  function observedDisplacement(caseResult, from, to) {
    assert.equal(caseResult.dispatchCount(), 1);
    assert.equal(caseResult.observations.length, 2);
    const [before, after] = caseResult.observations;
    assert.notEqual(before.observationId, after.observationId);
    assert.ok(Date.parse(before.capturedAt) < Date.parse(after.capturedAt));
    assert.equal(before.metadata.documentIdentity, after.metadata.documentIdentity);
    assert.equal(observedX(before), from);
    assert.equal(observedX(after), to);
    return Math.abs(to - from);
  }
  const summary = {};
  stage = "exact_grant_and_success";
  const clickFixture = async () => { await page.locator("#fixture-target").click(); };
  const success = createCase("fixture.move", 100, clickFixture);
  const denied = await success.run();
  assert.equal(denied.action.status, ActionStatus.DENIED);
  assert.equal(denied.dispatchAttempted, false);
  assert.equal(success.observations.length, 0);
  assert.equal(success.dispatchCount(), 0);
  success.grant();
  const wrongGrant = await success.run({ ...success.input, idempotencyKey: "different-expectation",
    expectation: { ...success.input.expectation, minDistance: 101 } });
  assert.equal(wrongGrant.action.status, ActionStatus.DENIED);
  assert.equal(wrongGrant.dispatchAttempted, false);
  assert.equal(success.observations.length, 0);
  assert.equal(success.dispatchCount(), 0);
  summary.defaultDeny = { status: denied.action.status, captures: 0, dispatches: 0 };
  summary.wrongGrant = { status: wrongGrant.action.status, captures: 0, dispatches: 0 };
  const moved = await success.run({ ...success.input, idempotencyKey: "authorized-move" });
  assert.equal(moved.action.status, ActionStatus.SUCCEEDED);
  assert.equal(moved.dispatchAttempted, true);
  assert.equal(moved.action.errorCode, null);
  summary.move = { status: moved.action.status, captures: 2, dispatches: 1,
    observedDisplacementCssPx: observedDisplacement(success, 50, 220), minimumCssPx: 100,
    evidenceDigest: evidenceDigest(moved) };
  const replay = await success.run({ ...success.input, idempotencyKey: "authorized-move" });
  assert.equal(replay.replayed, true);
  assert.equal(replay.dispatchAttempted, false);
  assert.equal(success.observations.length, 2);
  assert.equal(success.dispatchCount(), 1);
  summary.replay = { status: replay.action.status, replayed: true, additionalCaptures: 0, additionalDispatches: 0 };

  stage = "wrong_postcondition";
  const short = createCase("fixture.short_move", 100, clickFixture);
  short.grant();
  const failed = await short.run();
  assert.equal(failed.action.status, ActionStatus.FAILED);
  assert.equal(failed.action.errorCode, "structural_postcondition_not_met");
  assert.equal(failed.dispatchAttempted, true);
  summary.wrongPostcondition = { status: failed.action.status, captures: 2, dispatches: 1,
    observedDisplacementCssPx: observedDisplacement(short, 220, 230), minimumCssPx: 100,
    evidenceDigest: evidenceDigest(failed) };

  stage = "permission_revoked_after_dispatch";
  const revoked = createCase("fixture.revoke_move", 50, clickFixture, true);
  revoked.grant();
  const deniedAfter = await revoked.run();
  assert.equal(deniedAfter.action.status, ActionStatus.UNVERIFIED);
  assert.equal(deniedAfter.action.errorCode, "structural_verification_denied");
  assert.equal(deniedAfter.action.evidenceRef, null);
  assert.equal(revoked.observations.length, 1);
  assert.equal(revoked.dispatchCount(), 1);
  assert.equal(observedX(revoked.observations[0]), 230);
  summary.revocation = { status: deniedAfter.action.status, captures: 1, dispatches: 1, evidenceDigest: false };

  stage = "target_unavailable_after_dispatch";
  const gone = createCase("fixture.remove_target", 20, clickFixture);
  gone.grant();
  const missing = await gone.run();
  assert.equal(missing.action.status, ActionStatus.UNVERIFIED);
  assert.equal(missing.action.errorCode, "structural_target_missing_or_ambiguous");
  assert.equal(missing.action.evidenceRef, null);
  assert.equal(gone.observations.length, 2);
  assert.equal(gone.dispatchCount(), 1);
  assert.equal(gone.observations[0].elements.some(e => e.elementId === elementId), true);
  assert.equal(gone.observations[1].elements.some(e => e.elementId === elementId), false);
  summary.unavailable = { status: missing.action.status, captures: 2, dispatches: 1, evidenceDigest: false, targetObservedAfter: false };

  report = { status: "passed", structuralEvidenceVerified: true, syntheticFixture: true,
    sandboxRequired: !isolatedChromium, isolatedDisposableOptIn: isolatedChromium, versions,
    observationMethod: "actual_cdp_structure", executor: "fixed_host_playwright_mouse_click", noScreenshotOrPrivateLabelOutput: true,
    outcomes: summary };
} catch {
  // Never print raw CDP URLs, identifiers, payloads, or exception details.
  report = { status: "failed_or_blocked", stage, structuralEvidenceVerified: false };
  process.exitCode = 1;
} finally {
  let cleanupCompleted = true;
  try { await browser?.close(); } catch { cleanupCompleted = false; }
  try { await close(server); } catch { cleanupCompleted = false; }
  try { await close(reservation); } catch { cleanupCompleted = false; }
  if (!cleanupCompleted) {
    report = { status: "failed_or_blocked", stage: "fixture_cleanup", structuralEvidenceVerified: false };
    process.exitCode = 1;
  }
  report.fixtureCleanupCompleted = cleanupCompleted;
}
console.log(JSON.stringify(report, null, 2));
