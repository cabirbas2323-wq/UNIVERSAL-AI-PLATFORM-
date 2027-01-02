/** Local real Chromium recovery fixture; synthetic accounts only. */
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
const origin="http://127.0.0.1:"+server.address().port,endpoint=origin+"/api/settings/work-record-instruction";
let browser,gate,releaseGate,arrived,arrive;
const errors=[],requests=[];
let loseNextPut=false,loseNextReadback=false,holdNextGet=false,holdInFlight=false;
const authoritative=async()=>{
 const response=await fetch(endpoint,{headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(5000)});
 assert.equal(response.status,200);return (await response.json()).enabled;
};
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const req=route.request();
  if(new URL(req.url()).origin!==origin){errors.push("external");return route.abort();}
  if(req.url()!==endpoint)return route.continue();
  requests.push(req.method());
  if(req.method()==="PUT"&&loseNextPut){
   loseNextPut=false;const response=await route.fetch();assert.equal(response.status(),200);
   await response.dispose();return route.abort("failed");
  }
  if(req.method()==="GET"&&loseNextReadback){
   loseNextReadback=false;return route.abort("failed");
  }
  if(req.method()==="GET"&&holdNextGet){
   holdNextGet=false;holdInFlight=true;const response=await route.fetch();
   assert.equal(response.status(),200);arrive();await gate;
   try{await route.fulfill({response});}finally{await response.dispose();holdInFlight=false;}
   return;
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
 await page.goto(origin+"/#settings");
 async function connect(t){
  await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(t);
  await page.locator("#connect").click();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi."));
 }
 const toggle=page.locator("#work-record-enabled"),refresh=page.locator("#work-record-refresh"),status=page.locator("#work-record-status");
 const known=async()=>{await page.waitForFunction(()=>!document.querySelector("#work-record-enabled").disabled&&!document.querySelector("#work-record-enabled").indeterminate);};
 const unknown=async()=>{await page.waitForFunction(()=>document.querySelector("#work-record-enabled").disabled&&document.querySelector("#work-record-enabled").indeterminate&&document.querySelector("#work-record-status").textContent.includes("doğrulanamadı"));};
 const putCount=()=>requests.filter(m=>m==="PUT").length;
 await connect(token);await known();assert.equal(await toggle.isChecked(),false);
 loseNextPut=true;await toggle.check();await unknown();
 assert.equal(await authoritative(),true);assert.equal(putCount(),1);
 assert.equal(await refresh.isEnabled(),true);
 await refresh.click();await known();assert.equal(await toggle.isChecked(),true);assert.equal(putCount(),1);
 console.log("PASS committed PUT response lost: unknown UI, explicit readback, no repeated write");
 loseNextReadback=true;await toggle.uncheck();await unknown();
 assert.equal(await authoritative(),false);assert.equal(putCount(),2);
 await refresh.click();await known();assert.equal(await toggle.isChecked(),false);assert.equal(putCount(),2);
 console.log("PASS successful PUT with lost GET: unknown UI, explicit readback, no repeated write");
 // Set true and hold a read afterwards, then switch to the disconnected viewer.
 await toggle.check();await known();assert.equal(await toggle.isChecked(),true);assert.equal(putCount(),3);
 gate=new Promise(r=>{releaseGate=r;});arrived=new Promise(r=>{arrive=r;});holdNextGet=true;
 await refresh.click();await arrived;
 assert.equal(await toggle.isDisabled(),true);assert.equal(await toggle.evaluate(el=>el.indeterminate),true);
 await page.locator("#disconnect").click();await connect(otherToken);
 assert.equal(await toggle.isDisabled(),true);assert.equal(await toggle.isChecked(),false);assert.equal(await toggle.evaluate(el=>el.indeterminate),false);
 releaseGate();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi."));
 // Give the held response the event-loop turn to arrive after identity change.
 const end=Date.now()+3000;while(holdInFlight&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.equal(holdInFlight,false);
 await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 assert.equal(await toggle.isDisabled(),true);assert.equal(await toggle.isChecked(),false);assert.equal(await toggle.evaluate(el=>el.indeterminate),false);
 assert.equal(await status.textContent(),"Önce yerel platform sahibi olarak bağlanın.");
 assert.equal(putCount(),3);assert.equal(await authoritative(),true);
 assert.deepEqual(acpManager.managedSessionIds(owner),[]);assert.deepEqual(errors,[]);
 await context.close();console.log("PASS delayed owner GET after viewer reconnect: stale result ignored, no provider or external calls");
}finally{
 releaseGate?.();await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));
}
