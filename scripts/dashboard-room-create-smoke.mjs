/** Actual main room navigation, native dialogs and compiled local HTTP. No AI,
 * remote network, personal profile, external accounts or persistent storage. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
const modulePath = process.env.PLAYWRIGHT_MODULE, executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (!modulePath || !executablePath || !isAbsolute(modulePath) || !isAbsolute(executablePath) || process.env.UAP_RTC_LOOPBACK !== "1") {
  throw Error("Trusted browser paths and explicit isolated loopback fixture required.");
}
const output = process.env.UAP_ROOM_CREATE_OUTPUT;
if (output && !isAbsolute(output)) throw Error("Optional output directory must be absolute.");
const { chromium } = await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV = "test"; process.env.UAP_STORAGE = "memory"; delete process.env.UAP_LOCAL_AUTH_JSON;
const { app, store, acpManager, mcpManager } = await import("../dist/server.js");
const { WorkspaceRole, RoomRole } = await import("../dist/platform/models.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
const requests = [], errors = [];
let dropResponse = "";
try {
  browser = await chromium.launch({headless:true, chromiumSandbox: process.env.UAP_ISOLATED_CHROMIUM !== "1", executablePath});
  const context = await browser.newContext({ viewport:{width:1280,height:900}, serviceWorkers:"block" });
  await context.route("**/*", async route => {
    const r = route.request();
    if (!r.url().startsWith(origin + "/")) { errors.push("unexpected network destination"); return route.abort(); }
    requests.push([r.method(), new URL(r.url()).pathname]);
    if (dropResponse && r.method() === "POST" && new URL(r.url()).pathname === "/api/workspaces") {
      const disposition = dropResponse;
      dropResponse = "";
      const response = await route.fetch();
      assert.equal(response.status(), 201, "server really created the local fixture before response loss");
      await response.dispose();
      if (disposition === "hang") return; // browser deadline must release the modal
      return route.abort("failed");
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/#settings");
  async function connect(actor) {
    if (await page.locator("#disconnect").isEnabled()) await page.locator("#disconnect").click();
    await page.locator("#actor").fill(actor);
    await page.locator("#connect").click();
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    await page.locator("#rooms-page").click();
  }
  const postCount = path => requests.filter(([method,p]) => method === "POST" && p === path).length;
  const create = page.locator("#screen").getByRole("button", {name:"Oda oluştur",exact:true});
  const dialog = page.locator("dialog.room-create");
  const name = dialog.locator("#room-create-name");
  const save = dialog.locator("button[type=submit]");
  const owner = "room_dialog_owner";
  await connect(owner);
  await create.click();
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), "room-create-name");
  assert.equal(await save.isDisabled(), true);
  await name.fill("    "); assert.equal(await save.isDisabled(), true);
  await name.fill("Cancelled local draft");
  await page.keyboard.press("Escape"); await dialog.waitFor({state:"detached"});
  assert.equal(postCount("/api/workspaces"),0);
  console.log("PASS keyboard focus, whitespace rejected, Escape cancelled without POST");

  await create.click(); await name.fill("Demo çalışma odası");
  if(output) await page.screenshot({path:join(output,"workspace-create.png")});
  // Double submissions still reserve one request in the real UI controller.
  await dialog.locator("form").evaluate(form => { form.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true})); form.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true})); });
  await dialog.waitFor({state:"detached"});
  const ws = await page.locator("#workspace").inputValue();
  assert.ok(ws && postCount("/api/workspaces") === 1);
  assert.equal(store.listWorkspacesForUser(owner).find(item=>item.workspaceId===ws).name,"Demo çalışma odası");
  const addRoom = page.locator("#screen").getByRole("button",{name:"Alt Oda Ekle",exact:true});
  await addRoom.click(); await name.fill("Test odası");
  if(output) await page.screenshot({path:join(output,"child-room-create.png")});
  await name.press("Enter"); await dialog.waitFor({state:"detached"});
  const room = await page.locator("#room").inputValue();
  assert.ok(room && postCount(`/api/workspaces/${ws}/rooms`)===1);
  assert.equal(store.listRooms(ws,owner).find(item=>item.roomId===room).name,"Test odası");
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  assert.equal(store.listRoomSessions(room,owner).length,0);
  console.log("PASS normal rooms view creates workspace and child room, real read-back, no duplicate or agent process");

  await page.locator("#rooms-page").click();
  const research = page.locator("#screen").getByRole("button", {name:"Araştırma",exact:true});
  const template = page.locator("dialog.room-template-create");
  const researchPath = `/api/workspaces/${ws}/room-templates/research%401/instantiate`;
  await research.click();
  await template.locator("input[type=checkbox]").first().waitFor();
  assert.equal(await template.locator("input[type=checkbox]").count(),2);
  await page.keyboard.press("Escape"); await template.waitFor({state:"detached"});
  assert.equal(postCount(researchPath),0);
  await research.click(); await template.locator("input[type=checkbox]").first().waitFor();
  const review = template.locator('input[value="synthesis"]');
  await review.uncheck();
  if(output) await page.screenshot({path:join(output,"template-selection.png")});
  await page.setViewportSize({width:390,height:844});
  const dialogWidth = await template.evaluate(el=>({width:el.getBoundingClientRect().width, scrollWidth:el.scrollWidth, clientWidth:el.clientWidth}));
  assert.ok(dialogWidth.width <= 390 && dialogWidth.scrollWidth <= dialogWidth.clientWidth + 1, "template dialog must fit a narrow viewport");
  if(output) await page.screenshot({path:join(output,"template-narrow.png")});
  await page.setViewportSize({width:1280,height:900});
  await template.getByRole("button",{name:"Seçilen odaları oluştur"}).click();
  await template.waitFor({state:"detached"});
  assert.equal(postCount(researchPath),1);
  const afterTemplate = store.listRooms(ws,owner);
  assert.equal(afterTemplate.filter(item=>item.templateId==="research@1").length,1);
  assert.ok(afterTemplate.some(item=>item.name==="Source Research"));
  assert.ok(!afterTemplate.some(item=>item.name==="Evidence Review"));
  assert.ok(afterTemplate.every(item=>store.listRoomSessions(item.roomId,owner).length===0));
  console.log("PASS native template preview, cancel no POST, version-pinned selected subset only, no auto AI");
  const game = page.locator("#screen").getByRole("button", {name:"Oyun Geliştirme",exact:true});
  const gamePath = `/api/workspaces/${ws}/room-templates/game-development%401/instantiate`;
  await game.click(); await template.locator("input[type=checkbox]").first().waitFor();
  assert.equal(await template.locator("input[type=checkbox]").count(),4);
  assert.equal(await template.locator("input[type=checkbox]:disabled").count(),4);
  const gamePreview=await template.innerText();
  assert.match(gamePreview,/Yalnız oda ve rol önerileri eklenir/);
  assert.match(gamePreview,/tanımlı kaynak gereksinimi yok; bu, kaynakların bağlı olduğu anlamına gelmez/);
  assert.match(gamePreview,/Önerilen rol: Oynanış geliştiricisi/);
  assert.match(gamePreview,/Yetenek önerileri \(erişim sağlamaz\): Oynanış tasarlama \(gameplay.design\)/);
  assert.match(gamePreview,/Yazılım odası/);
  await template.getByRole("button",{name:"Seçilen odaları oluştur"}).click(); await template.waitFor({state:"detached"});
  assert.equal(postCount(gamePath),1);
  assert.equal(store.listRooms(ws,owner).filter(item=>item.templateId==="game-development@1").length,4);
  await game.click(); await template.locator("input[type=checkbox]").first().waitFor();
  assert.equal(await template.getByRole("button",{name:"Seçilen odaları oluştur"}).isDisabled(), true);
  await page.keyboard.press("Escape"); await template.waitFor({state:"detached"});
  assert.equal(postCount(gamePath),1);
  console.log("PASS game preset preserves full batch and existing duplicate guard");

  await create.click(); await name.fill("Response-loss fixture");
  dropResponse = "lost"; await save.click();
  await dialog.getByRole("status").getByText(/doğrulanamadı/).waitFor();
  assert.equal(await save.isDisabled(),true);
  assert.equal(postCount("/api/workspaces"),2);
  assert.equal(store.listWorkspacesForUser(owner).filter(item=>item.name==="Response-loss fixture").length,1);
  await dialog.getByRole("button",{name:"Kapat"}).click(); await dialog.waitFor({state:"detached"});
  console.log("PASS lost POST response leads to explicit unknown, no silent retry or duplicate room");
  await create.click(); await name.fill("Hanging response fixture");
  dropResponse = "hang"; await save.click();
  await dialog.getByRole("status").getByText(/doğrulanamadı/).waitFor({timeout:22000});
  assert.ok(await dialog.getByRole("button",{name:"Kapat"}).isEnabled());
  assert.equal(await save.isDisabled(),true);
  assert.equal(postCount("/api/workspaces"),3);
  assert.equal(store.listWorkspacesForUser(owner).filter(item=>item.name==="Hanging response fixture").length,1);
  assert.match(await page.locator("#status").textContent(),/doğrulanamadı/);
  await dialog.getByRole("button",{name:"Kapat"}).click();await dialog.waitFor({state:"detached"});
  console.log("PASS hanging POST releases modal on bounded timeout, outcome unknown and no replay");

  store.addWorkspaceMember(ws,owner,"room_dialog_viewer",WorkspaceRole.VIEWER);
  store.addRoomMember(room,owner,"room_dialog_viewer",RoomRole.VIEWER);
  await page.locator("#settings").click(); await connect("room_dialog_viewer");
  await page.waitForFunction(()=>document.querySelector("#scope-role").textContent.includes("Alan: Görüntüleyici"));
  assert.equal(await addRoom.isDisabled(),true);
  assert.equal(postCount(`/api/workspaces/${ws}/rooms`),1);
  assert.ok(!requests.some(([method,path])=>method==="POST"&&(/\/acp\/sessions$|\/mcp\/servers$|\/grants$/.test(path))));
  assert.deepEqual(errors,[]);
  console.log("PASS viewer denied child-create UI; no outside network or AI/MCP starts");
} finally {
  await browser?.close();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
