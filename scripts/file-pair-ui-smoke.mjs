/**
 * Real two-context UI smoke for /file-pair. Uses actual Chromium RTCPeerConnection
 * and the app's real HTTP-signaling adapter, while Playwright intercepts only
 * the explicit HTTPS signaling fixture origin. SDP/answer mailbox is synthetic;
 * file bytes exist only in two disposable browser contexts.
 *
 * Required: PLAYWRIGHT_MODULE, CHROMIUM_EXECUTABLE_PATH, UAP_FILE_PAIR_SMOKE=1.
 */
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.PLAYWRIGHT_MODULE;
const chromiumPath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (process.env.UAP_FILE_PAIR_SMOKE !== "1" || !modulePath || !chromiumPath ||
    !isAbsolute(modulePath) || !isAbsolute(chromiumPath)) {
  throw new Error("Explicit local two-context file-pair fixture and absolute browser paths required.");
}
const { chromium } = await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV = "test";
process.env.UAP_STORAGE = "memory";
delete process.env.UAP_LOCAL_AUTH_JSON;
const { app, acpManager, mcpManager } = await import("../dist/server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const appOrigin = `http://127.0.0.1:${server.address().port}`;
const fixtureOrigin = "https://signaling.fixture.invalid";
const ownerToken = "uapg1_" + "A".repeat(43);
const payload = Buffer.from([0, 1, 2, 3, 10, 13, 42, 127, 128, 254, 255, 65, 66, 67]);
const fixture = { session: null, requests: [], failure: null };
const pageErrors = [];
const requestFailures = [];
let browser;

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function response(status, body, origin = appOrigin) {
  return {
    status,
    headers: {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-credentials": "false",
      "content-type": "application/json",
      "cache-control": "no-store",
    },
    body: JSON.stringify(body),
  };
}
async function serveSignaling(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== fixtureOrigin) return route.abort();
  const path = url.pathname;
  if (request.method() === "OPTIONS") {
    fixture.requests.push({ path, method: "OPTIONS", fields: [] });
    return route.fulfill(response(200, {}, request.headers().origin));
  }
  let body;
  try { body = request.postDataJSON(); } catch { return route.fulfill(response(400, { error: "bad request" })); }
  const authorization = request.headers().authorization || "";
  fixture.requests.push({ path, method: request.method(), fields: Object.keys(body || {}).sort() });
  const state = fixture.session;
  try {
    if (path === "/v1/signaling/create" && request.method() === "POST") {
      assert.equal(authorization, `Bearer ${ownerToken}`);
      assert.deepEqual(body, {});
      const connectionId = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
      fixture.session = {
        connectionId,
        ownerToken: randomToken(),
        guestTicket: randomToken(),
        guestToken: randomToken(),
        ownerDescription: null,
        guestDescription: null,
      };
      const value = fixture.session;
      return route.fulfill(response(201, {
        owner: { connectionId, token: value.ownerToken },
        join: { connectionId, ticket: value.guestTicket },
        expiresAt: Date.now() + 240000,
      }));
    }
    if (!state) throw new Error("fixture not provisioned");
    if (path === "/v1/signaling/join" && request.method() === "POST") {
      assert.equal(authorization, `Bearer ${state.guestTicket}`);
      assert.deepEqual(body, { connectionId: state.connectionId });
      return route.fulfill(response(200, { connectionId: state.connectionId, token: state.guestToken }));
    }
    const isOwner = authorization === `Bearer ${state.ownerToken}`;
    const isGuest = authorization === `Bearer ${state.guestToken}`;
    if (path === "/v1/signaling/publish" && request.method() === "POST") {
      assert.ok(isOwner || isGuest);
      assert.equal(body.connectionId, state.connectionId);
      if (isOwner) {
        assert.equal(body.description?.type, "offer");
        state.ownerDescription = body.description;
      } else {
        assert.equal(body.description?.type, "answer");
        state.guestDescription = body.description;
      }
      return route.fulfill(response(200, { ok: true }));
    }
    if (path === "/v1/signaling/poll" && request.method() === "POST") {
      assert.ok(isOwner || isGuest);
      assert.deepEqual(body, { connectionId: state.connectionId });
      return route.fulfill(response(200, {
        description: isOwner ? state.guestDescription : state.ownerDescription,
      }));
    }
    if (path === "/v1/signaling/close" && request.method() === "POST") {
      assert.ok(isOwner || isGuest);
      assert.deepEqual(body, { connectionId: state.connectionId });
      return route.fulfill(response(200, { ok: true }));
    }
    throw new Error("unexpected fixture route");
  } catch (error) {
    fixture.failure = error?.message || "fixture assertion failed";
    return route.fulfill(response(400, { error: "fixture rejected" }));
  }
}

try {
  browser = await chromium.launch({
    headless: true,
    executablePath: chromiumPath,
    chromiumSandbox: process.env.UAP_ISOLATED_CHROMIUM !== "1",
    args: ["--allow-loopback-in-peer-connection"],
  });
  async function makePage(role) {
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: true });
    await context.route(`${fixtureOrigin}/**`, serveSignaling);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("requestfailed", request => requestFailures.push(`${request.method()} ${new URL(request.url()).pathname}: ${request.failure()?.errorText || "failed"}`));
    await page.goto(appOrigin + "/file-pair");
    if (role === "guest") await page.locator('input[name="role"][value="guest"]').check();
    await page.locator("#origin").fill(fixtureOrigin);
    return { context, page };
  }
  const owner = await makePage("owner");
  await owner.page.locator("#provision").fill(ownerToken);
  await owner.page.locator("#file").setInputFiles({
    name: "synthetic-payload.bin",
    mimeType: "application/octet-stream",
    buffer: payload,
  });
  await owner.page.locator("#connect").click();
  try {
    await owner.page.waitForFunction(() => !!document.querySelector("#owner-invite")?.value ||
      !document.querySelector("#error")?.hidden, undefined, { timeout: 8000 });
  } catch {
    const uiState = await owner.page.evaluate(() => ({
      status: document.querySelector("#status")?.textContent,
      error: document.querySelector("#error")?.textContent,
      errorHidden: document.querySelector("#error")?.hidden,
      connectDisabled: document.querySelector("#connect")?.disabled,
      role: document.querySelector('input[name="role"]:checked')?.value,
      formValid: document.querySelector("#setup")?.checkValidity(),
    }));
    throw new Error(`Owner UI did not start: ${JSON.stringify(uiState)}; pair: ${await owner.page.locator("#pair-status").textContent()}; page errors: ${pageErrors.join(" | ") || "none"}; requests: ${JSON.stringify(fixture.requests)}; failures: ${requestFailures.join(" | ") || "none"}; fixture: ${fixture.failure || "none"}`);
  }
  if (!(await owner.page.locator("#owner-invite").inputValue())) {
    throw new Error(`Owner setup failed: ${await owner.page.locator("#status").textContent()} ${fixture.failure || "signaling fixture did not report an error"}; requests=${JSON.stringify(fixture.requests)}; failures=${requestFailures.join(" | ") || "none"}; pair=${await owner.page.locator("#pair-status").textContent()}`);
  }
  const invite = await owner.page.locator("#owner-invite").inputValue();

  const guest = await makePage("guest");
  await guest.page.locator("#guest-invite").fill(invite);
  await guest.page.locator("#connect").click();
  await owner.page.waitForFunction(() => document.querySelector("#pair-status")?.textContent.includes("Yeni doğrulanmış dosya eşi hazır"));
  await guest.page.waitForFunction(() => document.querySelector("#pair-status")?.textContent.includes("Yeni doğrulanmış dosya eşi hazır"));

  // Receiver opts into the dedicated file mode first; owner then begins the
  // capability handshake. The receiver still has to approve the exact offer.
  await guest.page.locator("#enable").click();
  await owner.page.locator("#enable").click();
  await guest.page.locator("#offer-card").waitFor({ state: "visible" });
  assert.equal(await guest.page.locator("#offer-name").textContent(), "synthetic-payload.bin");
  assert.equal(await guest.page.locator("#offer-size").textContent(), `${payload.length.toLocaleString("tr-TR")} bayt`);
  await guest.page.locator("#accept").click();
  await guest.page.locator("#download").waitFor({ state: "visible" });
  await guest.page.waitForFunction(() => document.querySelector("#transfer-status")?.textContent.includes("SHA-256 doğrulandı"));
  await owner.page.waitForFunction(() => document.querySelector("#transfer-status")?.textContent.includes("Alıcı SHA-256 özetini doğruladı"));

  const downloadPromise = guest.page.waitForEvent("download");
  await guest.page.locator("#download").click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "synthetic-payload.bin");
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), payload);
  assert.equal(await guest.page.locator("#download").isDisabled(), true);

  assert.equal(fixture.failure, null, fixture.failure || "signaling fixture failed");
  assert.deepEqual(pageErrors, []);
  const signalingBodies = fixture.requests.map(item => JSON.stringify(item));
  assert.ok(signalingBodies.every(item => !item.includes(payload.toString("hex"))));
  assert.equal(fixture.requests.some(item => item.path.endsWith("/create")), true);
  assert.equal(fixture.requests.some(item => item.path.endsWith("/join")), true);
  console.log(`PASS /file-pair two Chromium contexts, local HTTPS signaling fixture and real RTC DataChannel; ${payload.length} synthetic bytes; explicit offer acceptance, digest-verified UI and one-time download match; signaling fixture saw no file payload.`);
} finally {
  await browser?.close();
  await Promise.allSettled([acpManager.stopAll(), mcpManager.stopAll()]);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
