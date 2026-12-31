/** Real browser, real compiled API, disposable memory store. No provider process,
 * account, external navigation or persistent browser profile. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE;
const executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if (!modulePath || !isAbsolute(modulePath) || (executablePath && !isAbsolute(executablePath))) throw new Error("Absolute trusted Playwright/Chromium paths required");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test"; process.env.UAP_STORAGE="memory";
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
let browser, failRoomTemplates=false, failMcpCatalog=false, syntheticMcpCatalog=false, mcpRoomId="";
try {
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const page=await browser.newPage({viewport:{width:320,height:900}});
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  const requests=[];page.on("request",r=>requests.push([r.method(),r.url()]));
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(!url.href.startsWith(origin+"/"))return route.abort();
    if(route.request().method()==="GET"&&url.pathname==="/api/room-templates"&&failRoomTemplates)
      return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"synthetic template catalog failure"})});
    if(route.request().method()==="GET"&&url.pathname.endsWith("/mcp/servers")){
      if(failMcpCatalog)return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"synthetic MCP catalog failure"})});
      if(syntheticMcpCatalog)return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({servers:[
        {roomId:mcpRoomId,serverId:"synthetic.connected",name:"Synthetic connected MCP",state:"connected"},
        {roomId:mcpRoomId,serverId:"synthetic.offline",name:"Synthetic offline MCP",state:"stopped"},
      ]})});
    }
    return route.continue();
  });
  await page.goto(origin+"/");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(()=>document.activeElement.className),"skip-link");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"screen","home skip links must focus the active screen, not the hidden settings console");
  await page.locator("#settings").click();
  await page.waitForFunction(()=>document.body.dataset.view==="settings");
  await page.locator(".skip-link").focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"main-content","settings skip link focuses the content region");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"pref-search","category search is first in the content reading order");
  assert.equal(await page.locator("#theme-choice").isVisible(),true,"theme remains available in the selected settings column");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320,"narrow screen must not overflow");
  const unlabelled=await page.evaluate(()=>[...document.querySelectorAll("input,textarea,select")].filter(el=>!el.labels?.length).map(el=>el.id));
  assert.deepEqual(unlabelled,[]);
  const role=page.locator("#scope-role");
  assert.equal(await role.getAttribute("aria-live"),"polite");
  await page.locator("#actor").fill("browser_scope_owner");
  await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#workspace-name").fill("Browser fixture workspace");
  await page.getByRole("button",{name:"Alan oluştur",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#scope-role").textContent.includes("Alan: Sahip"));
  const ws=await page.locator("#workspace").inputValue();
  await page.locator("#room-name").fill("Browser fixture room");
  await page.getByRole("button",{name:"Oda oluştur",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#scope-role").textContent.includes("Oda: Sahip"));
  const room=await page.locator("#room").inputValue();
  mcpRoomId=room;
  assert.ok(await page.locator("#start").isEnabled());
  store.addWorkspaceMember(ws,"browser_scope_owner","browser_scope_member",WorkspaceRole.EDITOR);
  store.addRoomMember(room,"browser_scope_owner","browser_scope_member",RoomRole.EDITOR);
  await page.locator("#disconnect").click();
  await page.locator("#actor").fill("browser_scope_member");
  await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#scope-role").textContent.includes("Oda: Düzenleyici"));
  assert.ok(await page.locator("#create-room").isEnabled());
  assert.ok(await page.locator("#start").isEnabled());
  store.addWorkspaceMember(ws,"browser_scope_owner","browser_scope_member",WorkspaceRole.VIEWER);
  store.addRoomMember(room,"browser_scope_owner","browser_scope_member",RoomRole.VIEWER);
  await page.locator("#refresh-scope").click();
  await page.waitForFunction(()=>document.querySelector("#scope-role").textContent.includes("Oda: Görüntüleyici"));
  assert.ok(await page.locator("#create-room").isDisabled());
  assert.ok(await page.locator("#start").isDisabled());
  assert.ok(await page.locator("#catalog-load").isEnabled());
  failRoomTemplates=true;
  await page.locator("#catalog-load").click();
  await page.waitForFunction(()=>document.querySelector("#catalog-load-status").textContent.includes("okunamadı"));
  assert.equal(await page.locator("#catalog-template option").first().textContent(),"Önce kataloğu getirin");
  failRoomTemplates=false;
  await page.locator("#catalog-load").click();
  await page.waitForFunction(()=>document.querySelector("#catalog-load-status").textContent.includes("hazır şablon sürümü listelendi"));
  const templateVersions=await page.locator("#catalog-template option").evaluateAll(options=>options.map(option=>option.value));
  assert.ok(templateVersions.includes("game-development@1"),"the current versioned catalog includes the game-development template");
  await page.locator("#catalog-template").selectOption("game-development@1");
  const gameTemplateDetails=await page.locator("#catalog-detail").textContent();
  assert.match(gameTemplateDetails,/Yazılım Odası/);assert.match(gameTemplateDetails,/Tasarım Odası/);
  assert.match(gameTemplateDetails,/Test Odası/);assert.match(gameTemplateDetails,/Hata Düzeltme Odası/);
  assert.ok(await page.locator("#catalog-create").isDisabled(),"viewer can inspect but cannot instantiate a template");
  await page.locator("#catalog-template").selectOption("research@1");
  assert.ok(await page.locator("#catalog-create").isDisabled());
  assert.equal(await page.locator("#room").inputValue(),room);
  assert.match(await page.locator("#mcp-catalog-load").textContent(),/bağlı MCP sunucularını getir/i);
  await page.locator("summary").filter({hasText:"Bağlı MCP sunucusu metadata"}).click();
  failMcpCatalog=true;
  await page.locator("#mcp-catalog-load").click();
  await page.waitForFunction(()=>document.querySelector("#mcp-catalog-load-status").textContent.includes("okunamadı"));
  failMcpCatalog=false;syntheticMcpCatalog=true;
  await page.locator("#mcp-catalog-load").click();
  await page.waitForFunction(()=>document.querySelector("#mcp-catalog-load-status").textContent.includes("kayıtlı ve bağlı"));
  assert.equal(await page.locator("#mcp-catalog-server option").count(),2,"only the placeholder and connected synthetic server should be shown");
  assert.match(await page.locator("#mcp-catalog-server option").nth(1).textContent(),/Synthetic connected MCP/);
  assert.doesNotMatch(await page.locator("#mcp-catalog-server").textContent(),/Synthetic offline MCP/);
  assert.equal(await page.locator("#mcp-catalog-server option").nth(0).textContent(),"Bir bağlı sunucu seçin");
  await page.locator("#disconnect").click();
  assert.equal(await page.locator("#scope-role").textContent(),"Alan veya oda seçilmedi.");
  assert.equal(await page.locator("#workspace").inputValue(),"");
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(([,url])=>url.startsWith(origin+"/")));
  assert.ok(!requests.some(([method,url])=>method==="POST" && url.endsWith("/acp/sessions")));
  assert.ok(!requests.some(([method,url])=>method==="POST"&&url.includes("/mcp/servers/")||url.includes("/mcp/servers/")&&/\/tools(?:\/|$)/.test(url)),"catalog smoke must not call or execute an MCP tool");
  console.log("PASS real Chromium dashboard: 320px viewport, keyboard skip link, native labels, owner creates local room, editor refresh then viewer lock, template load/error/contents, MCP load/error/connected-only fixture, disconnect clears scope; no agent/tool or external request");
} finally {
  if(browser)await browser.close();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  await new Promise(resolve=>server.close(resolve));
}
