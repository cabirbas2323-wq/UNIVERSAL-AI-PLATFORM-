/** Actual served experimental device setup UI + real Chromium IndexedDB +
 * Playwright-routed real local workerd/SQLite DO. No remote or account. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {createDeviceWorkerFixture} from "./device-enrollment-workerd-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_DEVICE_UI_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_DEVICE_WORKER_FIXTURE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit local synthetic browser/Worker fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const appOrigin="http://127.0.0.1:"+server.address().port;
let fixture,browser,dropGrant=false,lostGrant=null;
const requests=[],errors=[];
try{
 fixture=await createDeviceWorkerFixture(true,true,appOrigin);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 async function ownContext(){
  const context=await browser.newContext({serviceWorkers:"block",viewport:{width:1280,height:900}});
  await context.route("**/*",async route=>{
   const q=route.request(),u=new URL(q.url());
   if(u.origin===appOrigin)return route.continue();
   if(u.origin!==fixture.origin){errors.push("external");return route.abort();}
   const incoming=await q.allHeaders(),headers={};
   for(const k of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"]){if(incoming[k])headers[k]=incoming[k];}
   if(headers.authorization?.includes(fixture.operator)){errors.push("operator token in browser");return route.abort();}
   const body=q.postData()??undefined;
   if(body?.includes(fixture.operator)){errors.push("operator token in browser body");return route.abort();}
   requests.push({method:q.method(),path:u.pathname});
   const response=await fixture.worker.dispatchFetch(q.url(),{method:q.method(),headers,...(body!==undefined?{body}:{})});
   const bytes=Buffer.from(await response.arrayBuffer());
   if(dropGrant&&q.method()==="POST"&&u.pathname==="/v1/signaling/device-grant"&&response.status===201){
     dropGrant=false;lostGrant=JSON.parse(bytes.toString("utf8")).grant;return route.abort("failed");
   }
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:bytes});
  });
  const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));await page.goto(appOrigin+"/device-setup");return {page,context};
 }
 const {page,context}=await ownContext();
 const status=text=>page.waitForFunction(expected=>document.querySelector("#device-status").textContent.includes(expected),text,{timeout:20000});
 const action=(id)=>page.locator("#"+id);
 const count=path=>requests.filter(x=>x.method==="POST"&&x.path===path).length;
 assert.deepEqual(requests,[]);
 await action("device-origin").fill("https://other-fixture.invalid/path");await action("create-device").click();await status("Tam, geçerli");assert.deepEqual(requests,[]);
 await action("device-origin").fill(fixture.origin);await action("read-device").click();await status("yerel kayıt yok");
 await action("create-device").click();await status("Yerel anahtar oluşturuldu");
 const publicInfo=JSON.parse(await action("public-identity").inputValue());
 assert.deepEqual(Object.keys(publicInfo).sort(),["deviceId","fingerprint","origin","spki"]);assert.equal(publicInfo.origin,fixture.origin);assert.equal(publicInfo.deviceId,null);assert.deepEqual(requests,[]);
 const enrolled=await fixture.call("enroll-device",fixture.operator,{spki:publicInfo.spki,fingerprint:publicInfo.fingerprint});assert.equal(enrolled.status,201);const {deviceId}=await enrolled.json();
 await action("approved-id").fill(deviceId);assert.ok(await action("bind-approved").isDisabled());await action("approval-confirm").check();await action("bind-approved").click();
 await status("yerel kayda eşleştirildi");assert.ok(await action("copy-public").isDisabled());assert.deepEqual(requests,[]);
 if(output)await page.screenshot({path:join(output,"device-ui-bound.png")});
 await action("request-grant").click();await status("tek kullanımlık oda kodu doğrulandı");
 const first=await action("short-grant").inputValue();assert.match(first,/^uapg1_/);assert.equal(await action("short-grant").getAttribute("type"),"password");
 const created=await fixture.call("create",first);assert.equal(created.status,201);const room=await created.json();
 assert.equal((await fixture.call("create",first)).status,403);
 assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
 assert.ok(!(await page.evaluate(()=>location.href)).includes(first));
 if(output)await page.screenshot({path:join(output,"device-ui-grant-masked.png")});
 await action("clear-grant").click();assert.equal(await action("short-grant").inputValue(),"");
 await page.reload();await action("device-origin").fill(fixture.origin);await action("read-device").click();await status("Yerel kayıt okundu");assert.ok(await action("grant-device").isVisible());
 const other=await ownContext();await other.page.locator("#device-origin").fill(fixture.origin);await other.page.locator("#read-device").click();
 await other.page.waitForFunction(()=>document.querySelector("#device-status").textContent.includes("yerel kayıt yok"));assert.ok(!await other.page.locator("#grant-device").isVisible());await other.context.close();
 // Commit the next grant in actual Worker but intentionally lose its response.
 // UI must show unknown without any retry or stale/raw grant output.
 dropGrant=true;await action("request-grant").click();await status("Kod isteği doğrulanamadı");
 assert.ok(lostGrant);assert.equal(count("/v1/signaling/device-grant"),2);assert.equal(await action("short-grant").inputValue(),"");
 await action("forget-confirm").check();await action("forget-local").click();await status("Yerel anahtar silindi");
 assert.equal((await fixture.call("revoke-device",fixture.operator,{deviceId})).status,200);
 assert.equal((await fixture.call("create",lostGrant)).status,403);
 assert.equal((await fixture.call("close",room.owner.token,{connectionId:room.owner.connectionId})).status,200);
 assert.deepEqual(errors,[]);
 assert.ok(requests.every(x=>["/v1/signaling/device-challenge","/v1/signaling/device-grant"].includes(x.path)));
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await context.close();
 console.log("PASS actual served Chromium device setup + real local Workerd SQLite: no auto network, public-only enrollment, explicit bind, masked one-use grant, reload/isolated context, lost response no replay, local forget + separate operator revoke, no master token in browser");
}finally{if(browser)await browser.close();if(fixture)await fixture.dispose();await acpManager.stopAll();await mcpManager.stopAll();await new Promise(r=>{server.closeAllConnections();server.close(r);});}
