/** Real local Chromium UI + encrypted WebRTC + native local workerd.
 * Explicit fixture only. No real DNS, TLS, account, WAN, TURN or external fetch.
 * Playwright intercepts the synthetic HTTPS origin and dispatches into workerd. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";
const output = process.env.UAP_MESSAGES_OUTPUT;
if (!output || !isAbsolute(output))
  throw Error("Set UAP_MESSAGES_OUTPUT to an isolated absolute fixture output directory.");
const modulePath = process.env.PLAYWRIGHT_MODULE,
  executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (
  !modulePath ||
  !isAbsolute(modulePath) ||
  !executablePath ||
  !isAbsolute(executablePath) ||
  process.env.UAP_RTC_LOOPBACK !== "1"
)
  throw Error("Trusted absolute paths and isolated loopback opt-in required.");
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
const local = "http://127.0.0.1:" + server.address().port;
let browser, fixture;
const contexts = [],
  posts = [],
  errors = [];
try {
  fixture = await createLocalWorkerFixture(local);
  browser = await chromium.launch({
    headless: true,
    chromiumSandbox: process.env.UAP_ISOLATED_CHROMIUM !== "1",
    executablePath,
    args: ["--use-fake-device-for-media-stream", "--allow-loopback-in-peer-connection"],
  });
  async function newPage(path) {
    const context = await browser.newContext({
      permissions: ["microphone"],
      viewport: { width: 1600, height: 900 },
    });
    contexts.push(context);
    context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
    const page = await context.newPage();
    await context.route("**/*", async (route) => {
      const req = route.request(),
        url = req.url();
      if (url.startsWith(local + "/")) {
        if (req.method() !== "GET" || url.startsWith(local + "/api/"))
          errors.push("Unexpected local request");
        return route.continue();
      }
      if (!url.startsWith(fixture.origin + "/v1/signaling/")) {
        errors.push("Unexpected destination");
        return route.abort();
      }
      const method = req.method(),
        headers = await req.allHeaders();
      const body = req.postData();
      if (method === "POST") posts.push({ path: new URL(url).pathname, body });
      const resp = await fixture.worker.dispatchFetch(url, { method, headers, ...(body ? { body } : {}) });
      await route.fulfill({
        status: resp.status,
        headers: Object.fromEntries(resp.headers),
        body: Buffer.from(await resp.arrayBuffer()),
      });
    });
    await page.goto(local + path);
    const popup = context.waitForEvent("page");
    await page.locator("#messages-link").click();
    const chat = await popup;
    await chat.waitForURL(local + "/messages");
    await chat.locator("#create").waitFor();
    return chat;
  }
  const owner = await newPage("/"),
    guest = await newPage("/");
  const name = "Oyun Geliştirme Odası";
  console.log("Chromium", browser.version(), "Node", process.version, "synthetic loopback fixture");
  assert.equal(posts.length, 0);
  await owner.screenshot({ path: join(output, "messages-empty.png") });
  for (const p of [owner, guest]) p.setDefaultTimeout(15000);
  assert.ok(await owner.locator("#send").isDisabled());
  await owner.click("#create");
  await owner.fill("#label", name);
  await owner.fill("#origin", fixture.origin);
  await owner.fill("#token", fixture.operator);
  await owner.click("#start");
  await owner.locator("#code").waitFor({ state: "visible" });
  const raw = await owner.inputValue("#code");
  assert.ok(raw.length);
  await guest.click("#join");
  await guest.fill("#label", name);
  await guest.fill("#origin", fixture.origin);
  await guest.fill("#guest-code", raw);
  await guest.click("#start");
  for (const p of [owner, guest]) {
    await p.waitForFunction(() => document.querySelector("#connection").textContent === "P2P bağlı", null, {
      timeout: 22000,
    });
    assert.equal(await p.locator(".member").count(), 2);
    for (const field of ["#token", "#guest-code", "#code"]) assert.equal(await p.inputValue(field), "");
  }
  console.log(
    "PASS dashboard -> two isolated messaging pages, owner invite and guest join, real WebRTC encrypted ready",
  );
  const messages = [
    "Bugün hangi bölümü test edelim?",
    "Önce geçiş animasyonlarını kontrol edelim.",
    "Klavye ile gezinmeyi de kontrol edeceğim.",
    "Tamam, ben de mobil görünümü incelerim.",
  ];
  for (const [index, text] of messages.entries()) {
    const [from, to] = index % 2 ? [guest, owner] : [owner, guest];
    await from.fill("#message", text);
    if (index % 2) await from.press("#message", "Enter");
    else await from.click("#send");
    await to.getByText(text, { exact: true }).first().waitFor();
  }
  await owner.locator(".pin-action").first().press("Enter");
  assert.equal(await owner.textContent("#pinned"), messages[0]);
  assert.equal(await guest.textContent("#pinned"), "");
  await owner.screenshot({ path: join(output, "messages-dark.png") });
  await owner.click("#theme");
  await owner.screenshot({ path: join(output, "messages-light.png") });
  await guest.fill("#message", "<img src=x> Sadece metin");
  await guest.click("#send");
  await owner.getByText("<img src=x> Sadece metin", { exact: true }).waitFor();
  assert.equal(await owner.locator("#log img").count(), 0);
  await owner.click("#preview");
  const png = await guest.locator(".chat-head").screenshot();
  await owner.setInputFiles("#file", { name: "private-preview.png", mimeType: "image/png", buffer: png });
  await owner.locator("#image").waitFor({ state: "visible" });
  await owner.screenshot({ path: join(output, "messages-preview.png") });
  await owner.setInputFiles("#file", {
    name: "local-notes.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"title":"secret-preview-only"}'),
  });
  await owner.getByText(/secret-preview-only/).waitFor();
  assert.ok(!(await guest.textContent("body")).includes("secret-preview-only"));
  await owner.keyboard.press("Escape");
  await owner.waitForFunction(() => !document.querySelector("#file").files.length);
  assert.equal(await owner.textContent("#snippet"), "");
  console.log("PASS local PNG and JSON previews, Escape removed file and contents");
  for (const width of [320, 390, 768, 1024, 1280, 1600]) {
    await owner.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    assert.equal(await owner.evaluate(() => document.documentElement.scrollWidth), width);
    if (width === 390) await owner.screenshot({ path: join(output, "messages-mobile.png"), fullPage: true });
  }
  console.log("PASS responsive layouts 320, 390, 768, 1024, 1280, 1600");
  const guest2 = await newPage("/");
  await owner.fill("#message", "only-draft-one");
  await owner.click("#create");
  await owner.fill("#label", "Araştırma");
  await owner.fill("#origin", fixture.origin);
  await owner.fill("#token", fixture.operator);
  await owner.click("#start");
  await owner.locator("#code").waitFor({ state: "visible" });
  const raw2 = await owner.inputValue("#code");
  assert.ok(raw !== raw2);
  await guest2.click("#join");
  await guest2.fill("#origin", "https://wrong-fixture.invalid");
  await guest2.fill("#guest-code", raw2);
  await guest2.click("#start");
  await guest2.getByText(/eşleşmiyor/).waitFor();
  assert.equal(await guest2.inputValue("#guest-code"), "");
  assert.ok(await guest2.locator("#send").isDisabled());
  guest2.once("dialog", (dialog) => dialog.accept());
  await guest2.click("#leave");
  await guest2.click("#join");
  await guest2.fill("#origin", fixture.origin);
  await guest2.fill("#guest-code", raw2);
  await guest2.click("#start");
  for (const p of [owner, guest2])
    await p.waitForFunction(() => document.querySelector("#connection").textContent === "P2P bağlı", null, {
      timeout: 22000,
    });
  assert.equal(await owner.inputValue("#message"), "");
  assert.equal(await owner.textContent("#pinned"), "");
  await guest.fill("#message", "first-room-unread");
  await guest.press("#message", "Enter");
  await owner.locator(".unread").waitFor();
  await owner.fill("#message", "second-room-only");
  await owner.press("#message", "Enter");
  await guest2.getByText("second-room-only", { exact: true }).waitFor();
  assert.ok(!(await guest.textContent("#log")).includes("second-room-only"));
  assert.ok(!(await owner.textContent("#log")).includes("first-room-unread"));
  await owner.click("#filter");
  assert.equal(await owner.getAttribute("#filter", "aria-pressed"), "true");
  await owner.fill("#search", "Oyun");
  assert.equal(await owner.locator(".room").count(), 1);
  await owner.locator(".room").press("Enter");
  assert.equal(await owner.inputValue("#message"), "only-draft-one");
  assert.equal(await owner.textContent("#pinned"), messages[0]);
  assert.ok((await owner.textContent("#log")).includes("first-room-unread"));
  await owner.click("#mine");
  assert.equal(await owner.locator(".room").count(), 2);
  await owner.screenshot({ path: join(output, "messages-pairs.png") });
  await owner.locator(".room").last().click();
  owner.once("dialog", (dialog) => dialog.accept());
  await owner.click("#leave");
  await guest2.waitForFunction(() => document.querySelector("#connection").textContent === "Oda kapandı");
  assert.equal(await owner.locator(".room").count(), 1);
  assert.ok(!(await owner.textContent("#log")).includes("second-room-only"));
  console.log(
    "PASS origin mismatch rejected, two independent WebRTC rooms, private transcripts, drafts, unread, filter, pins, independent close",
  );
  assert.deepEqual(errors, []);
  const descriptions = posts
    .filter((p) => p.path.endsWith("/publish"))
    .map((p) => JSON.parse(p.body).description);
  assert.equal(descriptions.length, 4);
  for (const d of descriptions) {
    const ips = [...d.sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) /gm)].map((m) => m[1]);
    assert.ok(
      ips.length && ips.every((ip) => ip === "127.0.0.1" || ip === "::1" || /^[a-f0-9-]+\.local$/i.test(ip)),
    );
  }
  const wire = JSON.stringify(posts);
  for (const value of [
    ...messages,
    "Sadece metin",
    "secret-preview-only",
    "private-preview.png",
    "first-room-unread",
    "only-draft-one",
    "second-room-only",
    JSON.parse(raw2).invite.invitation,
    fixture.operator,
    JSON.parse(raw).invite.invitation,
    name,
  ])
    assert.ok(!wire.includes(value));
  console.log(
    "PASS bidirectional text, literal markup, local pin, no message, operator secret, local title or invitation secret in signaling POST bodies",
  );
  owner.once("dialog", (dialog) => dialog.accept());
  await owner.click("#leave");
  await guest.waitForFunction(() => document.querySelector("#connection").textContent === "Oda kapandı");
  for (const p of [owner, guest]) assert.equal(await p.locator(".bubble").count(), 0);
  assert.deepEqual(errors, []);
  assert.equal(await owner.textContent("#pinned"), "");
  assert.equal(await owner.inputValue("#message"), "");
  console.log("PASS close cleared both transcripts, pin and draft");
} finally {
  await Promise.allSettled(contexts.map((c) => c.close()));
  await browser?.close();
  await fixture?.dispose();
  await Promise.allSettled([acpManager.stopAll(), mcpManager.stopAll()]);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
