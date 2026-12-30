/** Real Chromium + local workerd. Approved-device room grants are explicitly
 * obtained from a staging fixture; no account/live Cloudflare or WAN. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {createDeviceWorkerFixture} from "./device-enrollment-workerd-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_DEVICE_WORKER_FIXTURE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Explicit isolated local browser and Worker fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const appOrigin="http://127.0.0.1:"+server.address().port;
let fixture,browser,dropGrant=false;
const requests=[],errors=[];
try {
 fixture=await createDeviceWorkerFixture(true,true,appOrigin);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,args:["--allow-loopback-in-peer-connection"]});
 const context=await browser.newContext({serviceWorkers:"block",viewport:{width:1280,height:900}});
 await context.route("**/*",async route=>{
   const q=route.request(),u=new URL(q.url());if(u.origin===appOrigin)return route.continue();
   if(u.origin!==fixture.origin){errors.push("external");return route.abort();}
   const incoming=await q.allHeaders(),headers={};
   for(const k of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])if(incoming[k])headers[k]=incoming[k];
   const body=q.postData()??undefined;
   if(headers.authorization?.includes(fixture.operator)||body?.includes(fixture.operator)){errors.push("operator credential in browser");return route.abort();}
   const response=await fixture.worker.dispatchFetch(q.url(),{method:q.method(),headers,...(body!==undefined?{body}:{})});
   requests.push({method:q.method(),path:u.pathname,status:response.status});
   const bytes=Buffer.from(await response.arrayBuffer());
   if(dropGrant&&q.method()==="POST"&&u.pathname==="/v1/signaling/device-grant"&&response.status===201){
     dropGrant=false;return route.abort("failed");
   }
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:bytes});
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));page.on("dialog",d=>d.accept());
 const $=id=>page.locator("#"+id);
 const count=route=>requests.filter(r=>r.method==="POST"&&r.path==="/v1/signaling/"+route).length;
 const status=(selector,text)=>page.waitForFunction(({selector,text})=>document.querySelector(selector).textContent.includes(text),{selector,text},{timeout:20000});
 async function saveOrigin(){
   await $("origin-settings").click();await $("origin-preference-value").fill(fixture.origin);
   await $("origin-preference-confirm").check();await $("origin-preference-form").getByRole("button",{name:"Adresi kaydet"}).click();
 }
 await page.goto(appOrigin+"/messages");
 await $("create").click();assert.ok(await $("device-grant-request").isDisabled());assert.deepEqual(requests,[]);
 await $("cancel").click();await $("setup").waitFor({state:"hidden"});
 await saveOrigin();
 await $("create").click();
 await $("device-grant-request").click();
 await status("#device-grant-status","onaylı yerel cihaz kaydı bulunmadı");assert.deepEqual(requests,[]);
 await $("cancel").click();await $("setup").waitFor({state:"hidden"});
 console.log("PASS no trusted origin or enrolled local key: no network, no room creation");
 // Operator explicitly enrolls only a synthetic public key, from this exact local browser.
 await page.goto(appOrigin+"/device-setup");
 await $("device-origin").fill(fixture.origin);await $("create-device").click();
 await status("#device-status","Yerel anahtar oluşturuldu");
 const info=JSON.parse(await $("public-identity").inputValue());
 const enrollment=await fixture.call("enroll-device",fixture.operator,{spki:info.spki,fingerprint:info.fingerprint});
 assert.equal(enrollment.status,201);const {deviceId}=await enrollment.json();
 await $("approved-id").fill(deviceId);await $("approval-confirm").check();await $("bind-approved").click();
 await status("#device-status","yerel kayda eşleştirildi");assert.deepEqual(requests,[]);
 await page.goto(appOrigin+"/messages");await $("create").click();
 await $("token").fill("manual-test-only");await $("origin").fill("https://different.invalid");
 assert.equal(await $("token").inputValue(),"");assert.ok(await $("device-grant-request").isDisabled());
 await $("origin").fill(fixture.origin);assert.ok(await $("device-grant-request").isEnabled());assert.deepEqual(requests,[]);
 await $("device-grant-request").click();
 await status("#device-grant-status","Kısa kod doğrulandı");
 const grant=await $("token").inputValue();assert.match(grant,/^uapg1_/);
 assert.equal(await $("token").getAttribute("type"),"password");
 assert.equal(count("device-challenge"),1);assert.equal(count("device-grant"),1);assert.equal(count("create"),0);
 assert.ok(await $("device-grant-request").isDisabled());
 assert.equal(await page.evaluate(()=>JSON.stringify([location.href,Object.values(localStorage),Object.values(sessionStorage)]).includes(document.querySelector("#token").value)),false);
 await $("start").click();
 // The route is handled by real workerd; invitation/ICE readiness is a
 // separate WebRTC assertion, not implied by the room creation result.
 for(let i=0;i<100&&count("create")===0;i++)await new Promise(r=>setTimeout(r,50));
 assert.equal(count("create"),1);assert.equal(requests.find(r=>r.path.endsWith("/create")&&r.method==="POST")?.status,201);
 assert.equal(await $("token").inputValue(),"");
 assert.equal((await fixture.call("create",grant)).status,403,"grant must be single use");
 await $("leave").click();await page.waitForFunction(()=>document.querySelector("#code").value==="");
 console.log("PASS explicit approved-device grant fills masked field only; separate Worker create 201 and one-use grant, owner local exit (not ICE readiness)");
 // Uncertain result must not be exposed, retried or followed by room creation.
 await $("create").click();dropGrant=true;await $("device-grant-request").click();
 await status("#device-grant-status","Kısa kod isteği doğrulanamadı");
 assert.equal(await $("token").inputValue(),"");assert.ok(await $("device-grant-request").isDisabled());
 assert.equal(count("device-grant"),2);assert.equal(count("create"),1);
 await $("cancel").click();await $("setup").waitFor({state:"hidden"});
 await $("create").click();assert.ok(await $("device-grant-request").isDisabled());
 assert.equal(count("device-grant"),2);assert.equal(count("create"),1);
 await $("cancel").click();await $("setup").waitFor({state:"hidden"});
 await $("join").click();assert.ok(await $("device-grant-request").isHidden());await $("cancel").click();
 await context.close();assert.deepEqual(errors,[]);
 console.log("PASS lost grant response fenced across dialog reopen; no automatic replay, no owner grant in join dialog, no external traffic");
} finally {
 if(browser)await browser.close();if(fixture)await fixture.dispose();
 await acpManager.stopAll();await mcpManager.stopAll();await new Promise(r=>{server.closeAllConnections();server.close(r);});
}
