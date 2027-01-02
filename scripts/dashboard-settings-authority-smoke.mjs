/** Actual local Chromium settings authority/read-state fixture only. */
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const owner="user_owner",viewer="settings_fixture_viewer",ownerToken=randomBytes(32).toString("base64url"),viewerToken=randomBytes(32).toString("base64url");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";
const {localBearerFingerprint}=await import("../dist/platform/local-identity.js");
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(ownerToken)},{actorId:viewer,sha256:localBearerFingerprint(viewerToken)}]);
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole}=await import("../dist/platform/models.js");
store.addWorkspaceMember("ws_default",owner,viewer,WorkspaceRole.VIEWER);
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port,requests=[],errors=[];
let browser,healthReads=0;
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:320,height:844},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const req=route.request(),url=new URL(req.url());if(url.origin!==origin){errors.push("external");return route.abort();}
  requests.push([req.method(),url.pathname]);
  if(req.headers()["x-actor-user-id"]===owner&&req.method()==="GET"){
   if(url.pathname==="/api/identity")return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({mode:"development-header",actorId:owner})});
   if(url.pathname==="/api/workspaces")return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({workspaces:[{workspaceId:"ws_default",name:"Synthetic default",selfRole:"owner",ownerUserId:owner}]})});
   if(url.pathname==="/api/workspaces/ws_default/rooms")return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({rooms:[{roomId:"room_default",workspaceId:"ws_default",name:"Synthetic room",selfRole:"owner",ownerUserId:owner}]})});
   if(url.pathname==="/api/rooms/room_default/sessions")return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({sessions:[]})});
  }
  if(url.pathname==="/api/health"&&req.method()==="GET"){
   healthReads++;
   return healthReads===1?route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({fixture:"LATEST-SYNTHETIC-HEALTH"})}):
    route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"synthetic unavailable"})});
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 const getCount=(method,path)=>requests.filter(([m,p])=>m===method&&p===path).length;
 async function connectedWait(){await page.waitForFunction(()=>/Çalışma alanları yüklendi|Bağlantı kurulamadı|İşlem başarısız/.test(document.querySelector("#status").textContent),null,{timeout:8000});assert.match(await page.locator("#status").textContent(),/Çalışma alanları yüklendi/);}
 await page.goto(origin+"/#settings");
 await page.locator("#actor").fill(owner);await page.locator("#connect").click();await connectedWait();
 assert.match(await page.locator("#signals").innerText(),/Geliştirme modu · güvensiz/);
 assert.equal(await page.locator("#identity-detail").evaluate(el=>el.classList.contains("verified")),false);
 assert.match(await page.locator("#context-privacy-hint").innerText(),/Geliştirme modu kullanıcıyı doğrulamaz/);
 assert.equal(await page.locator("#context-controls").isDisabled(),false,"default workspace owner may see owner-only controls in dev mode, though dev is never verified");
 await page.locator("#disconnect").click();
 await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(ownerToken);await page.locator("#connect").click();await connectedWait();
 assert.match(await page.locator("#signals").innerText(),/Yerel anahtar doğrulandı/);
 assert.equal(await page.locator("#identity-detail").evaluate(el=>el.classList.contains("verified")),true);
 assert.equal(await page.locator("#local-process-read").isEnabled(),true);
 assert.equal(await page.locator("#refresh-scope").getAttribute("aria-describedby"),"scope-refresh-help");
 assert.match(await page.locator("#scope-refresh-help").innerText(),/API durumu.*adaptörleri.*ölçümünü yenilemez/);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
 await page.locator("#health").focus();await page.keyboard.press("Tab");
 assert.equal(await page.evaluate(()=>document.activeElement.id),"audit","inspection controls remain keyboard reachable in document order");
 await page.setViewportSize({width:1440,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1440);
 await page.setViewportSize({width:320,height:844});
 const refreshStart=requests.length;await page.locator("#refresh-scope").click();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan, oda, oturum ve yetkiler yenilendi"));
 const refreshPaths=requests.slice(refreshStart).map(([,path])=>path);
 assert.ok(refreshPaths.includes("/api/workspaces"));
 assert.ok(refreshPaths.some(path=>path.endsWith("/rooms")));
 assert.ok(refreshPaths.some(path=>path.endsWith("/sessions")));
 assert.ok(!refreshPaths.some(path=>path==="/api/health"||path==="/api/adapters"||path==="/api/local-process/resources"));
 const output=page.locator("#output");
 await page.locator("#health").click();await output.getByText("LATEST-SYNTHETIC-HEALTH").waitFor();
 assert.match(await page.locator("#status").textContent(),/API durumu yanıtı alındı; JSON son API yanıtıdır/);
 await page.locator("#health").click();await output.getByText(/yanıtı alınamadı.*Önceki JSON temizlendi/).waitFor();
 assert.doesNotMatch(await output.textContent(),/LATEST-SYNTHETIC-HEALTH/);
 assert.match(await page.locator("#status").textContent(),/başarısız.*okunamadı/);
 const beforeDenied=requests.length;
 await page.locator("#disconnect").click();await page.locator("#token").fill(viewerToken);await page.locator("#connect").click();await connectedWait();
 await page.waitForFunction(()=>document.querySelector("#scope-role").textContent.includes("Alan: Görüntüleyici"));
 assert.equal(await page.locator("#identity-detail").evaluate(el=>el.classList.contains("verified")),true,"Bearer authentication remains distinct from platform-owner scope");
 assert.equal(await page.locator("#adapters").isDisabled(),true);
 assert.equal(await page.locator("#context-controls").evaluate(el=>el.disabled),true,"owner-only context fieldset disabled; role="+await page.locator("#scope-role").textContent());
 assert.equal(await page.locator("#context-observe").isDisabled(),true);
 assert.equal(await page.locator("#context-reset").isDisabled(),true);
 assert.match(await page.locator("#context-privacy-hint").innerText(),/Bu kimlik platform sahibi değil/);
 assert.equal(await page.locator("#local-process-read").isDisabled(),true);
 await page.locator("#adapters").evaluate(el=>el.click());
 await page.locator("#context-observe").evaluate(el=>el.click());
 assert.equal(requests.slice(beforeDenied).filter(([,path])=>path==="/api/adapters"||path.startsWith("/api/environment/")).length,0,"disabled owner-only controls issue no requests");
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
 assert.deepEqual(errors,[]);
 await context.close();
 console.log("PASS settings fixture: dev is unverified; Bearer is verified; default-workspace viewer has no owner-only adapter/context/process controls or requests; failed second diagnostic clears prior JSON; scope refresh reads only workspace/room/session scope; 320px keyboard-labelled controls");
}finally{
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));
}
