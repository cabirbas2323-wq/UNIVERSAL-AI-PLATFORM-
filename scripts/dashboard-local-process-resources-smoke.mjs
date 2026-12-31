/** Actual local Chromium/Bearer observation of this disposable UAP server only. */
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,out=process.env.UAP_PROCESS_RESOURCES_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(out&&!isAbsolute(out)))throw Error("Explicit isolated fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const root=mkdtempSync(join(tmpdir(),"uap-process-browser-")),owner="user_owner",other="resources-fixture-other",
 token=randomBytes(32).toString("base64url"),otherToken=randomBytes(32).toString("base64url");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=root;
const {localBearerFingerprint}=await import("../dist/platform/local-identity.js");
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)},{actorId:other,sha256:localBearerFingerprint(otherToken)}]);
const {app,store,acpManager,mcpManager}=await import("../dist/server.js"),{WorkspaceRole}=await import("../dist/platform/models.js");
store.addWorkspaceMember("ws_default",owner,other,WorkspaceRole.EDITOR);
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port,endpoint="/api/local-process/resources";
let browser,hold=false,invalid=false,releaseHeld;
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 for(const viewport of [{width:1280,height:900},{width:375,height:812}]){
 const context=await browser.newContext({viewport,serviceWorkers:"block"}),requests=[],errors=[];
 await context.route("**/*",async route=>{
  const r=route.request(),url=new URL(r.url());if(url.origin!==origin){errors.push("external");return route.abort();}
  requests.push([r.method(),url.pathname]);
  if(url.pathname===endpoint){
   assert.equal(r.headers()["x-uap-expected-actor"],owner);assert.equal(r.headers()["authorization"],"Bearer "+token);assert.equal(r.postData(),null);
   if(invalid){invalid=false;return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({source:"uap-local-node-process",rssBytes:1,uptimeSeconds:2,cpuTotalSeconds:3,privateFixture:"DO-NOT-DISPLAY"})});}
   if(hold){const response=await route.fetch();await new Promise(resolve=>releaseHeld=resolve);try{await route.fulfill({response});}catch{}finally{await response.dispose();}return;}
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 await page.goto(origin+"/#settings");const button=page.getByRole("button",{name:"UAP kaynak ölçümünü oku",exact:true});
 const dialog=page.getByRole("dialog",{name:"UAP sunucu süreci kaynak ölçümü"});
 const count=()=>requests.filter(([m,p])=>m==="GET"&&p===endpoint).length;
 async function connect(value){await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(value);await page.locator("#connect").click();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));}
 async function close(){await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});await page.waitForFunction(()=>!document.querySelector("dialog.local-process-resources"));}
 assert.equal(await button.isDisabled(),true);assert.equal(count(),0);
 await connect(token);assert.equal(await button.isEnabled(),true);assert.equal(count(),0);
 await button.click();await dialog.getByText(/Ölçüm okundu/).waitFor();assert.equal(count(),1);
 assert.equal(await dialog.locator("dt").count(),3);assert.match(await dialog.textContent(),/Yerleşik bellek \(RSS\).*MiB/);
 assert.match(await dialog.textContent(),/Çalışma süresi.*sn.*Birikimli CPU zamanı.*sn/);
 assert.match(await dialog.textContent(),/CPU yüzdesi, disk ve GPU bilinmiyor/);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),viewport.width);
 if(out&&viewport.width===1280)await page.screenshot({path:join(out,"uap-local-process-metrics.png")});
 await close();assert.equal(await page.locator("dialog.local-process-resources").count(),0);
 assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes("cpuTotalSeconds")),false);
 invalid=true;await button.click();await dialog.getByText(/ölçümü veya mevcut yetki doğrulanamadı/).waitFor();assert.equal(await dialog.locator("dd").count(),0);assert.doesNotMatch(await page.locator("body").textContent(),/DO-NOT-DISPLAY/);await close();
 hold=true;releaseHeld=undefined;await button.click();for(let i=0;i<100&&!releaseHeld;i++)await new Promise(r=>setTimeout(r,10));assert.ok(releaseHeld);
 await close();releaseHeld();hold=false;assert.equal(count(),3);
 await button.click();await dialog.getByText(/Ölçüm okundu/).waitFor();assert.equal(count(),4);
 // Actual disconnect action while fixture modal is open simulates a scope
 // invalidation; no old numeric result should survive.
 await page.locator("#disconnect").evaluate(el=>el.click());
 await dialog.getByText(/Ölçüm temizlendi/).waitFor();assert.equal(await dialog.locator("dd").count(),0);
 await close();await connect(otherToken);assert.equal(await button.isDisabled(),true);assert.equal(count(),4);
 assert.deepEqual(errors,[]);assert.equal(requests.filter(([m])=>m!=="GET").length,0);
 assert.equal(acpManager.managedSessionIds(owner).length,0);
 await context.close();console.log("PASS "+viewport.width+"x"+viewport.height+" actual secure process-only metrics; no automatic reads, malformed/closed/changed scope cleared, other owner disabled, no provider or external requests");
 }
}finally{
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});
}
