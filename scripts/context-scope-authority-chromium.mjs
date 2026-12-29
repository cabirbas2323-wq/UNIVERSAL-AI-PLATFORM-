/** Real local Chromium + HTTP context scope authority fence regression. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import express from "express";
import { ChromiumCdpBrowserAdapter } from "../dist/adapters/chromium-cdp.js";
import { registerStructuralContextRoutes } from "../dist/environment/context-api.js";
import { createStructuralContextClient } from "../dist/environment/context-client.js";
import { PlatformError, NotFoundError } from "../dist/platform/models.js";

const executable = process.env.CHROMIUM_EXECUTABLE_PATH ?? "/usr/bin/chromium";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const listen = async server => {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return "http://127.0.0.1:" + server.address().port;
};
const close = async server => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
};
const reserve = createServer();
const debugOrigin = await listen(reserve);
const debugPort = reserve.address().port;
await close(reserve);
const pageServer = createServer((_req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end('<!doctype html><title>Fixture-private-title</title><button id="target" style="position:absolute; left:35px; top:70px;width:110px;height:40px">Fixture-private-button</button>');
});
const pageOrigin = await listen(pageServer);
const scratch = await mkdtemp(join(tmpdir(), "uap-context-authority-chromium-"));
const browser = spawn(executable, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run",
  "--disable-background-networking", "--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${scratch}`, pageOrigin], { stdio: "ignore" });
let apiServer, control, releaseHeld;
try {
  const chromium = new ChromiumCdpBrowserAdapter({ endpoint: debugOrigin });
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    try { target = (await chromium.listTargets()).find(x => x.pageOrigin === pageOrigin); } catch { /* startup */ }
    if (!target) await wait(100);
  }
  assert.ok(target, "own loopback page target required");
  const scope = { adapterId: chromium.descriptor.adapterId, environmentId: target.environmentId };
  await wait(150);
  const discovery = await chromium.observe({ environmentId: target.environmentId, requestedBy: "fixture-owner",
    includeLabels: false, includePageTitle: false, includeVisualEvidence: false });
  const button = discovery.elements.find(x => x.role === "button");
  assert.ok(button && button.bounds.width > 0 && button.bounds.height > 0);
  let enabled = true, shouldHold = false, enteredHeld;
  const held = new Promise(resolve => { enteredHeld = resolve; });
  const hold = new Promise(resolve => { releaseHeld = resolve; });
  const adapter = {
    descriptor: chromium.descriptor,
    async observe(request) {
      const sample = await chromium.observe(request); // actual browser sample only
      if (shouldHold) { enteredHeld(); await hold; }
      return sample;
    },
  };
  const app = express();
  app.use(express.json());
  control = registerStructuralContextRoutes(app, {
    authorizeOwner(req) {
      if (req.header("x-actor-user-id") !== "fixture-owner") throw new PlatformError("Owner required", 403);
      return "fixture-owner";
    },
    resolveAdapter(id) {
      if (!enabled || id !== adapter.descriptor.adapterId) throw new NotFoundError("Adapter unavailable");
      return adapter;
    },
    maxInFlight: 1,
  });
  app.use((error, _req, res, _next) => res.status(error instanceof PlatformError ? error.statusCode : 500).json({ error: error.message }));
  apiServer = createServer(app);
  const origin = await listen(apiServer);
  const client = createStructuralContextClient({ origin, auth: { kind: "development", actorId: "fixture-owner" } });
  const selection = { ...scope, geometryElementIds: [button.elementId], deltaElementIds: [button.elementId] };
  const first = await client.observe(selection);
  assert.equal(first.sampleSequence, 1);
  assert.equal(first.geometry[0].local2D.bounds.width, 110);
  shouldHold = true;
  const late = client.observe(selection).then(() => null, error => error);
  let heldTimer;
  try {
    await Promise.race([held, new Promise((_resolve, reject) => {
      heldTimer = setTimeout(() => reject(new Error("No actual held Chromium sample")), 15_000);
    })]);
  } finally { clearTimeout(heldTimer); }
  enabled = false;
  const disabled = await fetch(origin + "/api/environment/context/observe", { method: "POST",
    headers: { "content-type": "application/json", "x-actor-user-id": "fixture-owner" }, body: JSON.stringify(scope) });
  assert.equal(disabled.status, 404);
  enabled = true;
  releaseHeld();
  assert.equal((await late)?.status, 409);
  shouldHold = false;
  const next = await client.observe(selection);
  assert.equal(next.sampleSequence, 1);
  assert.equal(next.delta, null);
  assert.equal(next.geometry[0].local2D.bounds.width, 110);
  assert.doesNotMatch(JSON.stringify([first, next]), /Fixture-private|127\.0\.0\.1/);
  console.log(JSON.stringify({ passed: true, realChromium: true, loopbackOnly: true, actualButtonWidth: 110,
    deniedStatus: 404, staleResponseStatus: 409, newSampleSequence: 1, newDelta: null, privateLabelsOmitted: true }));
} finally {
  releaseHeld?.();
  control?.close();
  if (apiServer) await close(apiServer);
  if (browser.exitCode === null) {
    const exited = once(browser, "exit");
    browser.kill("SIGTERM");
    await exited.catch(() => {});
  }
  await close(pageServer);
  await rm(scratch, { recursive: true, force: true });
}
