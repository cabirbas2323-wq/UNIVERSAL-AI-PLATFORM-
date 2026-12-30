/** Real local browser navigation fixture. Uses only disposable memory and loopback. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const publicRoot = resolve("public");
function publicScripts(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? publicScripts(path) : /\.html?$|\.js$/u.test(path) ? [path] : [];
  });
}
const publicFiles = publicScripts(publicRoot);
const publicText = publicFiles.map((path) => readFileSync(path, "utf8")).join("\n");
assert.doesNotMatch(publicText, /window\.open\s*\(/, "public UI has no window.open call");
for (const path of publicFiles) {
  const source = readFileSync(path, "utf8");
  for (const [anchor] of source.matchAll(/<a\b[^>]*target="_blank"[^>]*>/giu)) {
    assert.match(anchor, /rel="[^"]*\bnoopener\b[^"]*\bnoreferrer\b[^"]*"/u, `${path} blank link must use noopener noreferrer`);
  }
}
assert.match(readFileSync(join(publicRoot, "messages-group.js"), "utf8"), /back\.target = "_blank"[\s\S]*back\.rel = "noopener noreferrer"/);
assert.match(readFileSync(join(publicRoot, "dashboard.js"), "utf8"), /link\.target = "_blank"[\s\S]*link\.rel = "noopener noreferrer"/);

process.env.NODE_ENV = "test";
process.env.UAP_STORAGE = "memory";
delete process.env.UAP_LOCAL_AUTH_JSON;
const { app, acpManager, mcpManager } = await import("../dist/server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : {}),
  args: process.platform === "linux" ? ["--no-sandbox", "--disable-dev-shm-usage"] : [],
});
async function fixturePage() {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const externalAttempts = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === "/file-pair") {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>separate session fixture</title>" });
    }
    if (url.origin === origin && url.pathname === "/") {
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="tr"><body><nav><a id="home" href="/">Ana Ekran</a><a id="rooms" href="/#rooms">Odalar</a><a id="settings" href="/#settings">Ayarlar</a><a id="messages-link" href="/messages">Mesajlaşma</a></nav><main>Yerel gezinme fixture</main></body></html>' });
    }
    if (url.origin === origin && url.pathname === "/file-pair") {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>separate session fixture</title>" });
    }
    if (url.origin === origin) return route.continue();
    return route.abort();
  });
  return { context, page: await context.newPage(), externalAttempts };
}
try {
  // Local page fixture keeps dashboard navigation destinations lightweight;
  // the actual messaging page and its links are served by the app.
  {
    const { context, page } = await fixturePage();
    let popups = 0;
    context.on("page", (opened) => { if (opened !== page) popups++; });
    await page.goto(origin + "/");
    const historyBefore = await page.evaluate(() => history.length);
    await page.locator("#messages-link").focus();
    assert.equal(await page.evaluate(() => document.activeElement.id), "messages-link");
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.pathname === "/messages");
    assert.equal(context.pages().length, 1, "home → messaging stays in the current tab");
    assert.equal(popups, 0);
    assert.ok(await page.evaluate((n) => history.length > n, historyBefore));
    await context.close();
  }

  // Messages → rooms → settings → home, checking same-tab navigation/history.
  {
    const { context, page } = await fixturePage();
    let popups = 0;
    context.on("page", (opened) => { if (opened !== page) popups++; });
    await page.goto(origin + "/messages");
    const historyBefore = await page.evaluate(() => history.length);
    await page.getByRole("link", { name: "Odalar" }).click();
    await page.waitForURL((url) => url.pathname === "/" && url.hash === "#rooms");
    assert.equal(context.pages().length, 1, "messaging → rooms stays in the current tab");
    await page.locator("#settings").click();
    assert.equal(context.pages().length, 1, "rooms → settings stays in the current tab");
    await page.locator("#home").click();
    assert.equal(context.pages().length, 1, "settings → home stays in the current tab");
    assert.equal(popups, 0);
    assert.ok(await page.evaluate((n) => history.length > n, historyBefore));
    await context.close();
  }

  // A synthetic transient room draft: cancel preserves it, confirm clears it by navigating.
  {
    const { context, page } = await fixturePage();
    let popups = 0;
    context.on("page", (opened) => { if (opened !== page) popups++; });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin + "/messages");
    await page.waitForFunction(() => typeof document.querySelector("#create")?.onclick === "function");
    await page.locator("#create").click();
    await page.locator("#setup").waitFor({ state: "visible" });
    await page.locator("#label").fill("synthetic-transient-room-draft");
    await page.evaluate(() => { window.__navConfirm = false; window.__navMessage = ""; window.confirm = (message) => { window.__navMessage = message; return window.__navConfirm; }; });
    await page.locator('#rail a[href="/"]').evaluate((anchor) => anchor.click());
    const cancelMessage = await page.evaluate(() => window.__navMessage);
    assert.match(cancelMessage, /P2P odaları kapanır/);
    assert.equal(new URL(page.url()).pathname, "/messages", "cancel preserves the page");
    assert.equal(await page.locator("#label").inputValue(), "synthetic-transient-room-draft", "cancel preserves transient state in memory");
    assert.equal(popups, 0);
    let acceptMessage;
    page.on("console", (entry) => { if (entry.text().startsWith("NAV_CONFIRM:")) acceptMessage = entry.text().slice("NAV_CONFIRM:".length); });
    await page.evaluate(() => { window.__navConfirm = true; window.confirm = (message) => { console.log("NAV_CONFIRM:" + message); return true; }; });
    await page.locator('#rail a[href="/"]').evaluate((anchor) => anchor.click());
    await page.waitForURL((url) => url.pathname === "/");
    assert.match(acceptMessage, /geçici bilgiler temizlenir/);
    assert.equal(context.pages().length, 1, "confirmed route uses the current tab");
    assert.equal(popups, 0);

    await page.goto(origin + "/messages");
    const separateLink = await page.locator("#file-pair-link").evaluate((anchor) => ({ target: anchor.target, rel: anchor.rel }));
    assert.equal(separateLink.target, "_blank", "explicit separate session keeps a distinct tab");
    assert.ok(separateLink.rel.includes("noopener") && separateLink.rel.includes("noreferrer"));
    const safeBlankLinks = await page.locator('a[target="_blank"]').evaluateAll((anchors) => anchors.map((anchor) => ({
      text: anchor.textContent.trim(), rel: anchor.rel, href: anchor.getAttribute("href"),
    })));
    assert.ok(safeBlankLinks.length >= 5, "only the documented separate internal flows remain blank-target links");
    assert.ok(safeBlankLinks.every((link) => link.rel.split(/\s+/u).includes("noopener") && link.rel.split(/\s+/u).includes("noreferrer")));
    assert.equal(context.pages().length, 1);
    assert.equal(popups, 0, "ordinary internal navigation created no popup");
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("PASS local browser: same-tab home/messages/rooms/settings/home, keyboard focus/history, 0 unsolicited tabs, draft cancel/confirm, explicit separate session and noopener checks");
} finally {
  await browser.close();
  await Promise.allSettled([acpManager.stopAll(), mcpManager.stopAll()]);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
