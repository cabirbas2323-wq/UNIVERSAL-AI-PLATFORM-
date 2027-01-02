/** Local real Chromium fixture; no real accounts or provider calls. */
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {chromium} from "playwright";
const exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!exe||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit isolated loopback fixture required.");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";
const {localBearerFingerprint}=await import("../dist/platform/local-identity.js");
const owner="user_owner",viewer="work-record-viewer";
const token=randomBytes(32).toString("base64url"),otherToken=randomBytes(32).toString("base64url");
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)},{actorId:viewer,sha256:localBearerFingerprint(otherToken)}]);
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole}=await import("../dist/platform/models.js");
store.addWorkspaceMember("ws_default",owner,viewer,WorkspaceRole.VIEWER);
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const origin="http://127.0.0.1:"+server.address().port;
let browser;const errors=[],requests=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:320,height:844},serviceWorkers:"block"});
 await context.route("**/*",route=>{
   if(new URL(route.request().url()).origin!==origin){errors.push("external");return route.abort();}
   const req=route.request(); if(req.url().endsWith("/api/settings/work-record-instruction"))requests.push(req.method());
   return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
 async function connect(t){await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(t);await page.locator("#connect").click();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi."));}
 await page.goto(origin+"/#settings");
 const toggle=page.locator("#work-record-enabled"),status=page.locator("#work-record-status");
 assert.equal(await toggle.isDisabled(),true);
 await connect(token);
 await page.waitForFunction(()=>!document.querySelector("#work-record-enabled").disabled);
 assert.equal(await toggle.isChecked(),false);
 await page.locator("#pref-search").fill("çalışma notu");await page.keyboard.press("Enter");
 await page.waitForFunction(()=>document.activeElement?.id==="prompt-title");
 await toggle.focus();await page.keyboard.press("Space");
 await page.waitForFunction(()=>document.querySelector("#work-record-status").textContent.includes("kaydedildi ve doğrulandı"));
 assert.equal(await toggle.isChecked(),true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
 if(process.env.UAP_WORK_RECORD_SCREENSHOT) await page.screenshot({path:process.env.UAP_WORK_RECORD_SCREENSHOT,fullPage:true});
 await page.locator("#pref-show-all").click();
 await page.locator("#disconnect").click();assert.equal(await toggle.isChecked(),false);
 await connect(token);await page.waitForFunction(()=>!document.querySelector("#work-record-enabled").disabled);
 assert.equal(await toggle.isChecked(),true);
 await toggle.uncheck();await page.waitForFunction(()=>document.querySelector("#work-record-status").textContent.startsWith("Kapalı · Sonraki"));
 assert.equal(await toggle.isChecked(),false);assert.equal(requests.filter(m=>m==="PUT").length,2);
 await page.locator("#disconnect").click(); await connect(otherToken);
 assert.equal(await toggle.isDisabled(),true);
 assert.equal(await toggle.isChecked(),false);
 assert.equal(await status.textContent(),"Önce yerel platform sahibi olarak bağlanın.");
 assert.equal(requests.filter(m=>m==="PUT").length,2);
 assert.deepEqual(errors,[]);assert.deepEqual(acpManager.managedSessionIds(owner),[]);await context.close();
 console.log("PASS real Chromium: initial off, keyboard use, verified enable/disable, reconnect readback, viewer blocked; no provider process.");
}finally{
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));
}
