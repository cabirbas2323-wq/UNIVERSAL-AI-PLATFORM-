/** Real Chromium and local manifest API proof; hostile response cases use explicit synthetic mocks. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

if (process.env.UAP_MANIFEST_PREVIEW_UI_SMOKE !== "1") throw new Error("Explicit synthetic local fixture opt-in required.");
const modulePath = process.env.PLAYWRIGHT_MODULE || "";
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || "";
if (!isAbsolute(modulePath) || !isAbsolute(executablePath)) throw new Error("Absolute Chromium and Playwright paths required.");
const { chromium } = await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV = "test"; process.env.UAP_STORAGE = "memory"; delete process.env.UAP_LOCAL_AUTH_JSON;
const { app, store } = await import("../dist/server.js");
const { WorkspaceRole, RoomRole } = await import("../dist/platform/models.js");
const { createPluginDescriptorRegistry, parsePluginDescriptorManifest, MAX_PLUGIN_MANIFEST_BYTES } = await import("../dist/platform/plugin-descriptors.js");
const owner = "manifest_preview_ui_owner", viewerEditor = "manifest_preview_ui_viewer_editor";
const workspace = store.createWorkspace("Synthetic manifest preview workspace", owner);
const room = store.createRoom(workspace.workspaceId, owner, "Synthetic manifest preview room");
const otherRoom = store.createRoom(workspace.workspaceId, owner, "Synthetic second room");
store.addWorkspaceMember(workspace.workspaceId, owner, viewerEditor, WorkspaceRole.VIEWER);
store.addRoomMember(room.roomId, owner, viewerEditor, RoomRole.EDITOR);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
const origin = "http://127.0.0.1:" + server.address().port;
const previewPath = "/api/rooms/" + encodeURIComponent(room.roomId) + "/plugin-manifest-preview";
const bytes = Buffer.from(JSON.stringify({ format: "uap-plugin-descriptor", schemaVersion: 1,
  descriptor: { pluginId: "video-editor", tools: [{ toolId: "read_z", capabilities: ["media.read"] }, { toolId: "read-a", capabilities: ["media.read"] }], resources: ["editing-brief"] } }));
const requests = [], errors = [];
let browser, behavior = "valid", releaseHeld, heldRequest;
const held = new Promise(resolve => { heldRequest = resolve; });
const retained = process.env.UAP_MANIFEST_PREVIEW_SCREEN_DIR;
if (retained && !isAbsolute(retained)) throw new Error("Absolute screenshot output required.");
const outputDirectory = retained || await mkdtemp(join(tmpdir(), "uap-manifest-preview-ui-"));
if (retained) await mkdir(retained, { recursive: true });
const beforeRooms = store.listRooms(workspace.workspaceId, owner);
const beforeSessions = store.listRoomSessions(room.roomId, owner);
let validActual = 0;
try {
  browser = await chromium.launch({ headless: true, chromiumSandbox: process.env.UAP_ISOLATED_CHROMIUM !== "1", executablePath });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) { errors.push("external request"); return route.abort(); }
    if (url.pathname === previewPath && request.method() === "POST") {
      const body = request.postDataJSON(); requests.push({ body, method: request.method(), url: url.pathname });
      assert.deepEqual(Object.keys(body).sort(), ["manifestBase64url", "pluginId"]);
      assert.equal(body.pluginId, "video-editor");
      assert.equal(body.manifestBase64url, bytes.toString("base64url"));
      if (behavior === "hold") { heldRequest(); await new Promise(resolve => { releaseHeld = resolve; }); }
      if (behavior === "denied") return route.fulfill({ status: 403, json: { error: "private authorization detail" } });
      const parsed = parsePluginDescriptorManifest(bytes), registry = createPluginDescriptorRegistry();
      registry.register(parsed.descriptor, 0);
      if (behavior === "valid" || behavior === "valid-light") {
        const response = await route.fetch({maxRedirects: 0});
        assert.equal(response.status(), 200);
        assert.equal(response.headers()["cache-control"], "no-store");
        assert.deepEqual(await response.json(), {roomId: room.roomId, pluginId: "video-editor", manifest: parsed,
          recommendations: registry.reader.recommend({pluginIds: ["video-editor"], expectedCatalogRevision: 1})});
        validActual++;
        return route.fulfill({response});
      }
      const returnedManifest = behavior === "descriptor-mismatch" ? { ...parsed,
        descriptor: { ...parsed.descriptor, tools: [{ toolId: "read", capabilities: ["media.write"] }] } } : parsed;
      return route.fulfill({ json: { roomId: behavior === "mismatch" ? otherRoom.roomId : room.roomId, pluginId: "video-editor", manifest: returnedManifest,
        recommendations: registry.reader.recommend({ pluginIds: ["video-editor"], expectedCatalogRevision: 1 }) } });
    }
    return route.continue();
  });
  const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/#settings");
  async function connect(actor, target = page) {
    if (await target.locator("#disconnect").isEnabled().catch(() => false)) await target.locator("#disconnect").click();
    await target.locator("#actor").fill(actor); await target.locator("#connect").click();
    await target.waitForFunction(() => document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  }
  async function openRoom(target = page) {
    await target.locator("#rooms-page").click();
    await target.locator("#screen").getByRole("button", { name: /Synthetic manifest preview workspace/ }).click();
    await target.locator("#screen").getByRole("button", { name: /Synthetic manifest preview room/ }).first().click();
    await target.getByRole("main", { name: "Oda yönetimi" }).waitFor();
  }
  const opener = () => page.getByRole("button", { name: "Manifest önizle", exact: true });
  const dialog = () => page.locator("dialog.room-plugin-preview");
  const choose = () => dialog().getByRole("button", { name: "Manifest dosyası seç" });
  const fileInput = () => dialog().locator("input[type=file]");
  const consent = () => dialog().getByRole("checkbox");
  const submit = () => dialog().getByRole("button", { name: "Önizleme iste" });
  const inputFile = { name: "manifest-private-fixture.json", mimeType: "application/json", buffer: bytes };
  await connect(owner); await openRoom();
  assert.equal(await opener().isEnabled(), true);
  await opener().focus(); await page.keyboard.press("Enter"); await dialog().waitFor();
  await dialog().getByLabel("Seçilen eklenti kimliği").fill("video-editor");
  await choose().focus(); await page.keyboard.press("Enter");
  await fileInput().setInputFiles({ name: "oversized-fixture.json", mimeType: "application/json", buffer: Buffer.alloc(MAX_PLUGIN_MANIFEST_BYTES) });
  await dialog().getByRole("status").getByText("boyut sınırının üzerinde").waitFor();
  assert.equal(requests.length, 0); assert.equal(await submit().isDisabled(), true);
  await choose().click(); await fileInput().setInputFiles(inputFile);
  assert.equal(requests.length, 0, "file selection must not read/send the manifest before consent");
  assert.equal(await submit().isDisabled(), true);
  assert.doesNotMatch(await dialog().innerText(), /manifest-private-fixture|private-fixture/);
  await consent().focus(); await page.keyboard.press("Space");
  assert.equal(await submit().isEnabled(), true);
  assert.equal(requests.length, 0, "consent alone does not send; the separate preview action does");
  await submit().focus(); await page.keyboard.press("Enter");
  await dialog().getByRole("status").getByText("Önizleme doğrulandı").waitFor();
  assert.equal(requests.length, 1);
  assert.equal(await dialog().getByText("video-editing@1").count(), 1);
  assert.equal(await dialog().locator("a").count(), 0);
  const shape = await dialog().evaluate(node => ({ width: node.getBoundingClientRect().width, scroll: node.scrollWidth, client: node.clientWidth }));
  assert.ok(shape.scroll <= shape.client + 1);
  await page.screenshot({ path: join(outputDirectory, "preview-dark.png") });
  const dark = await dialog().evaluate(node => getComputedStyle(node).backgroundColor);
  await dialog().getByRole("button", { name: "Kapat" }).click();

  await page.locator("#settings").click();
  await page.getByLabel("Tema · bu sayfa").selectOption("light");
  await openRoom(); await opener().click(); await dialog().waitFor();
  const light = await dialog().evaluate(node => getComputedStyle(node).backgroundColor);
  assert.notEqual(light, dark, "dialog follows the dashboard theme variables");
  await page.screenshot({ path: join(outputDirectory, "preview-light.png") });
  await dialog().getByRole("button", { name: "Kapat" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await opener().click(); await dialog().waitFor();
  const narrow = await dialog().evaluate(node => ({ width: node.getBoundingClientRect().width, scroll: node.scrollWidth, client: node.clientWidth }));
  assert.ok(narrow.width <= 390 && narrow.scroll <= narrow.client + 1);
  await dialog().getByRole("button", { name: "Kapat" }).click();
  console.log("PASS Chromium keyboard open/consent/submit, no pre-consent request, theme adaptation, narrow layout");

  const viewerPage = await context.newPage(); viewerPage.on("pageerror", error => errors.push(error.message));
  await viewerPage.goto(origin + "/#settings"); await connect(viewerEditor, viewerPage); await openRoom(viewerPage);
  assert.equal(await viewerPage.getByRole("button", { name: "Manifest önizle", exact: true }).isDisabled(), true,
    "workspace viewer must not get room manifest preview access even with room editor role");
  await viewerPage.close();
  console.log("PASS role mismatch leaves preview unavailable");

  await opener().click(); await dialog().waitFor();
  await dialog().getByLabel("Seçilen eklenti kimliği").fill("video-editor");
  await choose().click(); await fileInput().setInputFiles({ name: "unknown-fixture.json", mimeType: "application/json", buffer: Buffer.from('{"private":"raw-private-fixture"}') });
  await consent().check(); await submit().click();
  await dialog().getByRole("status").getByText("doğrulanamadı veya erişim reddedildi").waitFor();
  assert.equal(requests.length, 1, "invalid manifest must be rejected before HTTP");
  assert.equal(await dialog().innerText().then(text => text.includes("raw-private-fixture")), false);
  await dialog().getByRole("button", { name: "Kapat" }).click();

  await opener().click(); await dialog().waitFor();
  await dialog().getByLabel("Seçilen eklenti kimliği").fill("video-editor");
  await choose().click(); await fileInput().setInputFiles(inputFile); await consent().check(); behavior = "descriptor-mismatch";
  await submit().click(); await dialog().getByRole("status").getByText("doğrulanamadı veya erişim reddedildi").waitFor();
  assert.equal(await dialog().locator(".plugin-preview-result").innerText(), "");
  assert.equal(requests.length, 2, "same-hash descriptor tampering must produce no result");
  await dialog().getByRole("button", { name: "Kapat" }).click();

  await opener().click(); await dialog().waitFor();
  await dialog().getByLabel("Seçilen eklenti kimliği").fill("video-editor");
  await choose().click(); await fileInput().setInputFiles(inputFile); await consent().check(); behavior = "mismatch";
  await submit().click(); await dialog().getByRole("status").getByText("doğrulanamadı veya erişim reddedildi").waitFor();
  assert.equal(await dialog().locator(".plugin-preview-result").innerText(), "");
  assert.equal(requests.length, 3, "scope mismatch must produce one request and no result");
  await dialog().getByRole("button", { name: "Kapat" }).click();
  console.log("PASS invalid local bytes never reach HTTP; mismatched room reply shows no result");

  await opener().click(); await dialog().waitFor();
  await dialog().getByLabel("Seçilen eklenti kimliği").fill("video-editor");
  await choose().click(); await fileInput().setInputFiles(inputFile); await consent().check(); behavior = "denied";
  await submit().click(); await dialog().getByRole("status").getByText("doğrulanamadı veya erişim reddedildi").waitFor();
  assert.equal(await dialog().locator(".plugin-preview-result").innerText(), "");
  assert.equal(requests.length, 4);
  await dialog().getByRole("button", { name: "Kapat" }).click();
  console.log("PASS denied response yields no result and is not retried");

  behavior = "hold"; await opener().click(); await dialog().waitFor();
  await dialog().getByLabel("Seçilen eklenti kimliği").fill("video-editor");
  await choose().click(); await fileInput().setInputFiles(inputFile); await consent().check(); await submit().click();
  await held;
  await page.locator("#room").evaluate((node, id) => { node.value = id; node.dispatchEvent(new Event("change", { bubbles: true })); }, otherRoom.roomId);
  await dialog().getByRole("status").getByText("kimlik değişti").waitFor();
  releaseHeld?.();
  await page.waitForTimeout(100);
  assert.equal(await dialog().locator(".plugin-preview-result").innerText(), "");
  assert.equal(requests.length, 5, "stale result must not trigger an automatic replay");
  assert.equal(await dialog().locator("input[type=file]").inputValue(), "");
  await dialog().getByRole("button", { name: "Kapat" }).click();
  console.log("PASS stale result clears selected file/result and prevents replay");
  assert.deepEqual(errors, []);
  assert.equal(validActual, 1);
  assert.deepEqual(store.listRooms(workspace.workspaceId, owner), beforeRooms);
  assert.deepEqual(store.listRoomSessions(room.roomId, owner), beforeSessions);
  console.log("PASS real local HTTP 200 + no-store + exact declared descriptor/recommendations, no room/session mutation; adversarial response cases synthetic mocks.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  if (!retained) await rm(outputDirectory, { recursive: true, force: true });
}
