/** Real Chromium browser-local key vault + real local staging Workerd
 * invitation redemption. No actual user profile/credential or live Worker. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {createDeviceWorkerFixture} from "./device-enrollment-workerd-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_DEVICE_INVITE_UI_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_DEVICE_WORKER_FIXTURE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))
 throw Error("Explicit synthetic browser and Workerd fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const appOrigin="http://127.0.0.1:"+server.address().port;
const requests=[],errors=[];let fixture,browser,dropRedeem=false,lostDeviceId=null;
try{
 fixture=await createDeviceWorkerFixture(true,true,appOrigin);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 async function browserDevice(){
  const context=await browser.newContext({serviceWorkers:"block",viewport:{width:1280,height:900}});
  await context.route("**/*",async route=>{
   const q=route.request(),u=new URL(q.url());if(u.origin===appOrigin)return route.continue();
   if(u.origin!==fixture.origin){errors.push("external");return route.abort();}
   const raw=await q.allHeaders(),headers={};
   for(const k of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])if(raw[k])headers[k]=raw[k];
   const body=q.postData()??undefined;
   if(headers.authorization?.includes(fixture.operator)||body?.includes(fixture.operator)){errors.push("operator in browser");return route.abort();}
   const response=await fixture.worker.dispatchFetch(q.url(),{method:q.method(),headers,...(body!==undefined?{body}:{})});
   const bytes=Buffer.from(await response.arrayBuffer());
   requests.push({method:q.method(),path:u.pathname,status:response.status});
   if(dropRedeem&&q.method()==="POST"&&u.pathname.endsWith("/redeem-device-invite")&&response.status===201){
    dropRedeem=false;lostDeviceId=JSON.parse(bytes.toString("utf8")).deviceId;return route.abort("failed");
   }
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:bytes});
  });
  const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
  await page.goto(appOrigin+"/device-setup");
  const $=id=>page.locator("#"+id),status=text=>page.waitForFunction(expected=>document.querySelector("#device-status").textContent.includes(expected),text,{timeout:20000});
  await $("device-origin").fill(fixture.origin);await $("create-device").click();await status("Yerel anahtar oluşturuldu");
  const info=JSON.parse(await $("public-identity").inputValue());assert.equal(info.deviceId,null);
  return {page,context,$,status,info};
 }
 const count=route=>requests.filter(r=>r.method==="POST"&&r.path==="/v1/signaling/"+route).length;
 const a=await browserDevice();assert.equal(count("redeem-device-invite"),0);
 const invitation=await fixture.call("issue-device-invite",fixture.operator,{fingerprint:a.info.fingerprint});
 assert.equal(invitation.status,201);const {invitation:code}=await invitation.json();
 assert.match(code,/^uapi1_/);
 assert.ok(await a.$("redeem-invite").isDisabled());
 await a.$("enrollment-invite").fill("not-an-invite");await a.$("enrollment-confirm").check();
 assert.ok(await a.$("redeem-invite").isDisabled());
 await a.$("enrollment-confirm").uncheck();await a.$("enrollment-invite").fill(code);
 assert.ok(await a.$("redeem-invite").isDisabled());await a.$("enrollment-confirm").check();
 assert.ok(await a.$("redeem-invite").isEnabled());assert.equal(await a.$("enrollment-invite").getAttribute("type"),"password");
 if(output)await a.page.screenshot({path:join(output,"staging-invite-masked.png")});
 await a.$("redeem-invite").click();await a.status("Cihaz daveti sunucuda doğrulandı");
 assert.equal(count("redeem-device-invite"),1);assert.equal(a.$("enrollment-invite")&&await a.$("enrollment-invite").inputValue(),"");
 assert.ok(await a.$("grant-device").isVisible());assert.ok(await a.$("bind-device").isHidden());
 assert.equal(count("device-grant"),0);assert.equal(count("create"),0);
 assert.equal(await a.page.evaluate(code=>JSON.stringify([location.href,Object.values(localStorage),Object.values(sessionStorage)]).includes(code),code),false);
 await a.$("request-grant").click();await a.status("tek kullanımlık oda kodu doğrulandı");
 const grant=await a.$("short-grant").inputValue();const created=await fixture.call("create",grant);assert.equal(created.status,201);
 const room=await created.json();assert.equal((await fixture.call("close",room.owner.token,{connectionId:room.owner.connectionId})).status,200);
 await a.context.close();
 console.log("PASS actual Chromium invite redemption and bound vault; no automatic grant or room, then explicit code and local Worker create");
 const b=await browserDevice();
 const inviteB=await fixture.call("issue-device-invite",fixture.operator,{fingerprint:b.info.fingerprint});
 assert.equal(inviteB.status,201);const {invitation:codeB}=await inviteB.json();
 await b.$("enrollment-invite").fill(codeB);await b.$("enrollment-confirm").check();dropRedeem=true;
 await b.$("redeem-invite").click();await b.status("Cihaz daveti sonucu doğrulanamadı");
 assert.ok(lostDeviceId);assert.equal(count("redeem-device-invite"),2);assert.equal(await b.$("enrollment-invite").inputValue(),"");
 assert.ok(await b.$("grant-device").isHidden());assert.equal(JSON.parse(await b.$("public-identity").inputValue()).deviceId,null);
 await b.$("enrollment-invite").fill(codeB);await b.$("enrollment-confirm").check();assert.ok(await b.$("redeem-invite").isDisabled());
 assert.equal(count("redeem-device-invite"),2);assert.doesNotMatch(await b.page.locator("body").innerText(),/uapi1_/);
 assert.deepEqual(errors,[]);await b.context.close();
 console.log("PASS committed redemption with dropped response: local key unbound, no auto retry/no secret in storage, explicit operator verification needed");
}finally{
 if(browser)await browser.close();if(fixture)await fixture.dispose();await acpManager.stopAll();await mcpManager.stopAll();
 await new Promise(r=>{server.closeAllConnections();server.close(r);});
}
