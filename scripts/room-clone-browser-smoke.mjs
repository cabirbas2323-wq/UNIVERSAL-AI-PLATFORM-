/** Local Chromium acceptance for the explicit blank-room clone workflow. */
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.PLAYWRIGHT_MODULE;
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
const isolated = process.env.UAP_ISOLATED_CHROMIUM === "1";
if (!modulePath || !isAbsolute(modulePath) || !executablePath || !isAbsolute(executablePath)) {
  throw new Error("Trusted absolute Playwright and Chromium paths are required.");
}
process.env.NODE_ENV = "test";
delete process.env.UAP_LOCAL_AUTH_JSON;
const { chromium } = await import(pathToFileURL(modulePath).href);
const { app, store, policy, mcpManager } = await import("../dist/server.js");
const { WorkspaceRole, RoomRole } = await import("../dist/platform/models.js");

const actor = "room_clone_browser_editor", owner = "room_clone_browser_owner";
const workspace = store.createWorkspace("Synthetic blank clone workspace", owner);
store.addWorkspaceMember(workspace.workspaceId, owner, actor, WorkspaceRole.EDITOR);
const source = store.createRoom(workspace.workspaceId, actor, "Synthetic source room", { templateId: "research@1" });
store.updateRoomProfile(source.roomId, actor, { name: source.name, description: "PRIVATE_SYNTHETIC_DESCRIPTION", expectedRevision: 0 });
store.addRoomRepository(source.roomId, actor, { url: "https://github.com/example/private-fixture", kind: "repo" });
store.createAgentSession(source.roomId, actor, "codex", "PRIVATE_SYNTHETIC_SESSION");
policy.grantActionPermission({ roomId: source.roomId, actorUserId: actor, principalType: "user", principalId: actor,
  resourceType: "synthetic_resource", resourceId: "private-fixture", operation: "use", effect: "allow" });

let server, browser, stage = "startup", report;
const summary = { postCount: 0, canceledWithoutRequest: false, firstCloneVerified: false, lostResponseVerified: false, downgradeDidNotSelectNewRoom: false };
let loseNextResponse = false, downgradeAfterCommit = false, lostOperationId = "", downgradedOperationId = "";
try {
  stage = "localhost_server";
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const port = server.address().port, origin = "http://127.0.0.1:" + port;
  stage = "chromium";
  browser = await chromium.launch({ headless: true, chromiumSandbox: !isolated, executablePath, timeout: 15_000,
    args: ["--disable-background-networking", "--disable-component-update"] });
  const context = await browser.newContext({ viewport: { width: 1120, height: 800 }, serviceWorkers: "block", acceptDownloads: false });
  await context.route("**/*", async route => {
    const request = route.request(), url = request.url();
    if (!url.startsWith(origin + "/")) { await route.abort("blockedbyclient"); return; }
    const clonePath = origin + "/api/rooms/" + encodeURIComponent(source.roomId) + "/clone-empty";
    if (request.method() !== "POST" || url !== clonePath) { await route.continue(); return; }
    summary.postCount++;
    const body = request.postDataJSON();
    assert.deepEqual(Object.keys(body).sort(), ["name", "operationId"]);
    assert.match(body.operationId, /^room_[a-f0-9]{32}$/);
    if (loseNextResponse) {
      loseNextResponse = false; lostOperationId = body.operationId;
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      await response.dispose();
      await route.abort("failed");
      return;
    }
    if (downgradeAfterCommit) {
      downgradeAfterCommit = false; downgradedOperationId = body.operationId;
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      store.addWorkspaceMember(workspace.workspaceId, owner, actor, WorkspaceRole.VIEWER);
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });

  stage = "dashboard_owner_flow";
  const page = await context.newPage();
  page.on("pageerror", () => { throw new Error("Synthetic dashboard page error"); });
  await page.goto(origin + "/#settings", { timeout: 10_000 });
  stage = "dashboard_connect";
  await page.locator("#actor").fill(actor);
  await page.locator("#connect").click();
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  stage = "dashboard_rooms_page";
  await page.locator("#rooms-page").click();
  stage = "dashboard_workspace_select";
  await page.waitForFunction(() => document.querySelector("#workspace") && !document.querySelector("#workspace").disabled, null, { timeout: 5_000 });
  assert.equal(await page.locator("#workspace").isDisabled(), false, "workspace selector must be enabled after connect");
  const workspaceOptions = await page.locator("#workspace option").evaluateAll(options => options.map(option => option.value));
  assert.ok(workspaceOptions.includes(workspace.workspaceId), "synthetic workspace must be listed in the dashboard selector");
  const workspaceSelect = page.locator("#workspace");
  await workspaceSelect.focus(); await workspaceSelect.press("Home"); await workspaceSelect.press("ArrowDown"); await workspaceSelect.press("Enter");
  await page.waitForFunction(() => !document.querySelector("#navigation").disabled);
  await page.waitForFunction(() => [...document.querySelector("#room").options].some(option => option.value));
  const roomOptions = await page.locator("#room option").evaluateAll(options => options.map(option => option.value));
  assert.ok(roomOptions.includes(source.roomId), "synthetic source room must be listed in the dashboard selector");
  const roomSelect = page.locator("#room");
  await page.locator(`#screen [data-room-focus-id="${source.roomId}"][data-room-focus-action="open"]`).click();
  await page.waitForFunction(() => document.body.dataset.view === "detail");
  const openMenu = async () => {
    await page.locator("details.menu summary[aria-label='Oda işlemleri']").click();
    return page.getByRole("button", { name: "Boş oda şablonu olarak kopyala" });
  };
  let copy = await openMenu();
  assert.equal(await copy.count(), 1);
  await copy.click();
  const dialog = page.getByRole("dialog", { name: "Boş oda şablonu olarak kopyala" });
  await dialog.waitFor();
  const name = dialog.getByLabel("Yeni oda adı"), consent = dialog.locator("#room-clone-consent");
  const submit = dialog.getByRole("button", { name: "Boş şablon olarak oluştur" });
  await name.fill("Boş araştırma kopyası");
  assert.equal(await submit.isDisabled(), true);
  await dialog.getByRole("button", { name: "Vazgeç" }).click();
  assert.equal(summary.postCount, 0);
  summary.canceledWithoutRequest = true;

  copy = await openMenu(); await copy.click();
  await dialog.getByLabel("Yeni oda adı").fill("Boş araştırma kopyası");
  await dialog.locator("#room-clone-consent").check();
  await dialog.getByRole("button", { name: "Boş şablon olarak oluştur" }).click();
  await page.waitForFunction(sourceId => document.querySelector("#room").value !== sourceId, source.roomId);
  const firstId = await page.locator("#room").inputValue();
  assert.notEqual(firstId, source.roomId);
  assert.equal(store.getRoom(firstId, actor).templateId, "research@1");
  assert.deepEqual(store.listRoomSessions(firstId, actor), []);
  assert.deepEqual(store.getRoomProfile(firstId, actor).description, "");
  assert.deepEqual(store.listRoomRepositories(firstId, actor), []);
  assert.deepEqual(policy.listActionPermissionGrants(firstId, actor), []);
  assert.equal(store.isRoomMember(firstId, owner), false);
  summary.firstCloneVerified = true;

  stage = "lost_post_readback";
  await page.locator(`#screen [data-room-focus-id="${source.roomId}"][data-room-focus-action="open"]`).click();
  await page.waitForFunction(() => document.body.dataset.view === "detail");
  copy = await openMenu(); await copy.click();
  await page.getByRole("dialog", { name: "Boş oda şablonu olarak kopyala" }).getByLabel("Yeni oda adı").fill("Yanıtı kayıp kopya");
  await page.locator("#room-clone-consent").check();
  loseNextResponse = true;
  await page.getByRole("button", { name: "Boş şablon olarak oluştur" }).click();
  while (summary.postCount < 2) await new Promise(resolve => setTimeout(resolve, 20));
  await page.waitForFunction(id => document.querySelector("#room").value === id, lostOperationId);
  assert.equal(await page.locator("#room").inputValue(), lostOperationId);
  assert.equal(summary.postCount, 2, "lost response must not replay the create POST");
  assert.equal(store.listRooms(workspace.workspaceId, actor).filter(item => item.roomId === lostOperationId).length, 1);
  summary.lostResponseVerified = true;

  stage = "delayed_response_after_downgrade";
  await page.locator(`#screen [data-room-focus-id="${source.roomId}"][data-room-focus-action="open"]`).click();
  await page.waitForFunction(() => !document.querySelector("#navigation").disabled);
  copy = await openMenu(); await copy.click();
  await page.getByRole("dialog", { name: "Boş oda şablonu olarak kopyala" }).getByLabel("Yeni oda adı").fill("Yetki değişimi kopyası");
  await page.locator("#room-clone-consent").check();
  downgradeAfterCommit = true;
  await page.getByRole("button", { name: "Boş şablon olarak oluştur" }).click();
  while (summary.postCount < 3) await new Promise(resolve => setTimeout(resolve, 20));
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("yetki değişti"));
  assert.equal(await page.locator("#room").inputValue(), source.roomId, "delayed success after downgrade must keep source selected");
  assert.equal(summary.postCount, 3);
  assert.equal(store.listRooms(workspace.workspaceId, actor).filter(item => item.roomId === downgradedOperationId).length, 1);
  await page.locator("details.menu summary[aria-label='Oda işlemleri']").click();
  assert.equal(await page.getByRole("button", { name: "Boş oda şablonu olarak kopyala" }).count(), 0);
  assert.equal(store.requireWorkspaceRole(workspace.workspaceId, actor, new Set([WorkspaceRole.VIEWER])), WorkspaceRole.VIEWER);
  summary.downgradeDidNotSelectNewRoom = true;

  report = { status: "passed", syntheticFixture: true, noExternalRequests: true, sandboxRequired: !isolated,
    isolatedDisposableOptIn: isolated, outcomes: summary };
} catch (error) {
  report = { status: "failed_or_blocked", stage, error: error instanceof Error ? error.message.slice(0, 240) : "unknown", outcomes: summary };
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch { report = { status: "failed_or_blocked", stage: "browser_cleanup" }; process.exitCode = 1; }
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await mcpManager.stopAll();
}
console.log(JSON.stringify(report, null, 2));
