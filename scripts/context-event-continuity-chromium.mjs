/** Local real Chromium entry-point check for bounded structural event summaries. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { ChromiumCdpBrowserAdapter } from "../dist/adapters/chromium-cdp.js";
import { StructuralContextSession } from "../dist/environment/context.js";

const executable = process.env.CHROMIUM_EXECUTABLE_PATH ?? "/usr/bin/chromium";
const reserve = createServer();
await new Promise((resolve, reject) => { reserve.once("error", reject); reserve.listen(0, "127.0.0.1", resolve); });
const debugPort = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const pageServer = createServer((_req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<!doctype html><button id="target">Private fixture label</button><script>
    setTimeout(() => { document.getElementById("target").disabled = true; }, 1200);
  </script>`);
});
await new Promise((resolve, reject) => { pageServer.once("error", reject); pageServer.listen(0, "127.0.0.1", resolve); });
const pagePort = pageServer.address().port;
const origin = `http://127.0.0.1:${pagePort}`;
const scratch = await mkdtemp(join(tmpdir(), "uap-context-chromium-"));
const browser = spawn(executable, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run",
  "--disable-background-networking", "--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${scratch}`, origin], { stdio: "ignore" });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  const adapter = new ChromiumCdpBrowserAdapter({ endpoint: `http://127.0.0.1:${debugPort}` });
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    try { target = (await adapter.listTargets()).find(item => item.pageOrigin === origin); } catch { /* local browser starting */ }
    if (!target) await wait(100);
  }
  assert.ok(target, "local Chromium did not publish the fixture page target");
  const session = new StructuralContextSession({ adapterId: adapter.descriptor.adapterId, environmentId: target.environmentId });
  const request = { adapterId: adapter.descriptor.adapterId, environmentId: target.environmentId, requestedBy: "fixture-owner" };
  const first = await adapter.observe(request);
  assert.ok(first.elements.some(element => element.role === "button"));
  const firstUpdate = session.accept(first);
  await wait(1500);
  const second = await adapter.observe(request);
  const secondUpdate = session.accept(second);
  assert.ok(secondUpdate.sampleSequence > firstUpdate.sampleSequence);
  assert.equal(secondUpdate.eventSummary.sourceRevision, null);
  assert.equal(secondUpdate.eventSummary.sourceContinuity, "unknown");
  assert.doesNotMatch(JSON.stringify([firstUpdate, secondUpdate]), /Private fixture label|127\.0\.0\.1/);
  assert.equal("actionStatus" in secondUpdate, false);
  console.log(`PASS real Chromium ${process.env.CHROMIUM_EXECUTABLE_PATH ?? executable}: local CDP target observed twice by adapter + StructuralContextSession; bounded public summary retains no label/URL and claims no action result`);
} finally {
  browser.kill("SIGTERM");
  await once(browser, "exit").catch(() => {});
  await new Promise(resolve => pageServer.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}
