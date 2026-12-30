/** Real loopback group UI + approved-device one-use grants + local Workerd.
 * Only synthetic fixture public keys, credentials and browser profiles.
 * No external destination, live Worker, account, WAN or deployment. */
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { createDeviceWorkerFixture } from "./device-enrollment-workerd-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_DEVICE_WORKER_FIXTURE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Explicit isolated local browser and Worker fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const local="http://127.0.0.1:"+server.address().port;
let fixture,browser,dropGrant=false,dropCreate=false,step="boot isolated fixture";
const contexts=[],requests=[],errors=[],secrets=[];
const count=route=>requests.filter(r=>r.method==="POST"&&r.path==="/v1/signaling/"+route).length;
// Count only fixed route categories, not URLs, tokens, bodies or private data.
function routeCounts(rows){
 const allowed=new Set(["device-challenge","device-grant","create","join","publish","poll","close"]);
 const result={};for(const row of rows){const route=row.path.split("/").at(-1),key=(row.method==="POST"?"POST":row.method==="OPTIONS"?"OPTIONS":"OTHER")+" "+(allowed.has(route)?route:"other");
  result[key]=(result[key]??0)+1;
 }
 return {total:rows.length,routes:result};
}

const wait=async (condition,description)=>{
  const deadline=Date.now()+20_000;
  while(Date.now()<deadline){if(await condition())return;await new Promise(r=>setTimeout(r,50));}
  throw Error(description);
};
const input=(p,id)=>p.locator("#"+id);
const status=(p,id,part)=>p.waitForFunction(({id,part})=>document.getElementById(id).textContent.includes(part),{id,part},{timeout:20_000});
try{
 fixture=await createDeviceWorkerFixture(true,true,local);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,
   args:["--allow-loopback-in-peer-connection","--use-fake-device-for-media-stream"]});
 async function context(){
   const context=await browser.newContext({serviceWorkers:"block",permissions:["microphone"],viewport:{width:1280,height:900}});
   contexts.push(context);
   await context.route("**/*",async route=>{
     const q=route.request(),u=new URL(q.url());if(u.origin===local)return route.continue();
     if(u.origin!==fixture.origin){errors.push("external destination");return route.abort();}
     const incoming=await q.allHeaders(),headers={};
     for(const k of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])if(incoming[k])headers[k]=incoming[k];
     const body=q.postData()??undefined;
     if(headers.authorization?.includes(fixture.operator)||body?.includes(fixture.operator)){errors.push("operator credential reached browser");return route.abort();}
     const response=await fixture.worker.dispatchFetch(q.url(),{method:q.method(),headers,...(body!==undefined?{body}:{})});
     requests.push({method:q.method(),path:u.pathname,status:response.status,body});
     const bytes=Buffer.from(await response.arrayBuffer());
     if(dropGrant&&q.method()==="POST"&&u.pathname==="/v1/signaling/device-grant"&&response.status===201){
       dropGrant=false;return route.abort("failed");
     }
     if(dropCreate&&q.method()==="POST"&&u.pathname==="/v1/signaling/create"&&response.status===201){
       dropCreate=false;return route.abort("failed");
     }
     return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:bytes});
   });
   return context;
 }
 async function page(c,path){
   const p=await c.newPage();p.on("pageerror",()=>errors.push("page error"));p.on("dialog",d=>d.accept());p.setDefaultTimeout(20_000);
   await p.goto(local+path);return p;
 }
 async function saveOrigin(p,value=fixture.origin){
   await input(p,"origin-settings").click();await input(p,"origin-preference-value").fill(value);
   await input(p,"origin-preference-confirm").check();await input(p,"origin-preference-form").getByRole("button",{name:"Adresi kaydet"}).click();
 }
 async function approveDevice(p){
   await p.goto(local+"/device-setup");await input(p,"device-origin").fill(fixture.origin);
   await input(p,"create-device").click();await status(p,"device-status","Yerel anahtar oluşturuldu");
   const info=JSON.parse(await input(p,"public-identity").inputValue());
   // Operator authorization is solely this synthetic local test fixture host.
   const enrollment=await fixture.call("enroll-device",fixture.operator,{spki:info.spki,fingerprint:info.fingerprint});
   assert.equal(enrollment.status,201);const {deviceId}=await enrollment.json();
   await input(p,"approved-id").fill(deviceId);await input(p,"approval-confirm").check();await input(p,"bind-approved").click();
   await status(p,"device-status","yerel kayda eşleştirildi");
 }
 async function closeSetup(p){await input(p,"cancel").click();await input(p,"setup").waitFor({state:"hidden"});}
 async function requestGrant(group){
   const before=[count("device-challenge"),count("device-grant"),count("create")];
   assert.ok(await input(group,"device-grant-request").isEnabled(),"trusted approved device grant button available");
   await input(group,"device-grant-request").click();
   await wait(async()=>/^uapg1_[A-Za-z0-9_-]{43}$/.test(await input(group,"token").inputValue()),"verified one-use grant not displayed");
   const grant=await input(group,"token").inputValue();secrets.push(grant);
   assert.equal(await input(group,"token").getAttribute("type"),"password");
   assert.deepEqual([count("device-challenge"),count("device-grant"),count("create")],[before[0]+1,before[1]+1,before[2]],"grant request must not create any room");
   assert.ok(await input(group,"device-grant-request").isDisabled());
   assert.equal(await group.evaluate(secret=>JSON.stringify([location.href,Object.values(localStorage),Object.values(sessionStorage)]).includes(secret),grant),false,"no grant persistence");
   return grant;
 }
 async function invite(group,grant,guest,index){
   const before=count("create");
   await input(group,"start").click();
   await input(group,"group-code").waitFor({state:"visible"});
   const code=await input(group,"code").inputValue();assert.ok(code&&!code.includes(grant));
   const envelope=JSON.parse(code);assert.equal(envelope.origin,fixture.origin);assert.equal(envelope.v,1);
   secrets.push(envelope.invite.invitation,envelope.invite.ticket);
   assert.equal(count("create"),before+1);assert.equal(await input(group,"token").inputValue(),"");
   assert.equal((await fixture.call("create",grant)).status,403,"create grant consumed once");
   await group.keyboard.press("Escape");
   await input(guest,"join").click();await input(guest,"origin").fill(fixture.origin);
   await input(guest,"guest-code").fill(code);await input(guest,"start").click();
   await input(group,"select-misafir-"+index).waitFor({state:"visible"});
   await wait(()=>input(group,"select-misafir-"+index).isEnabled(),"guest not ready on group UI");
   await status(guest,"connection","P2P bağlı");
 }
 step="untrusted group dialog";
 const ownerContext=await context(),group=await page(ownerContext,"/messages-group");
 await input(group,"create").click();
 assert.ok(await input(group,"device-grant-request").isDisabled(),"untrusted origin must not request a grant");
 assert.deepEqual(requests,[]);await closeSetup(group);
 step="saved trust without bound key";
 await saveOrigin(group);
 await input(group,"create").click();
 assert.equal(await input(group,"origin").inputValue(),fixture.origin,"first dialog uses explicitly saved trusted origin");
 await input(group,"device-grant-request").click();
 await status(group,"device-grant-status","onaylı yerel cihaz kaydı bulunmadı");
 assert.deepEqual(requests,[]);assert.equal(await input(group,"token").inputValue(),"");
 await closeSetup(group);
 step="local synthetic device approval";
 await approveDevice(group);
 assert.deepEqual(requests,[],"local key creation and operator approval binding cause no browser signaling request");
 await group.goto(local+"/messages-group");
 const guests=[await page(await context(),"/messages"),await page(await context(),"/messages")];
 await input(group,"create").click();
 assert.equal(await input(group,"origin").inputValue(),fixture.origin);
 await input(group,"token").fill("manual-test-only");await input(group,"origin").fill("https://different.invalid");
 assert.equal(await input(group,"token").inputValue(),"");assert.ok(await input(group,"device-grant-request").isDisabled());
 await input(group,"origin").fill(fixture.origin);assert.deepEqual(requests,[]);
 step="first explicit scoped grant and invite";
 const first=await requestGrant(group);await invite(group,first,guests[0],1);
 const afterFirst=[count("device-challenge"),count("device-grant"),count("create")];
 await input(group,"create").click();assert.equal(await input(group,"origin").inputValue(),fixture.origin);
 assert.ok(await input(group,"origin").evaluate(element=>element.readOnly),"active group origin remains immutable");
 assert.deepEqual([count("device-challenge"),count("device-grant"),count("create")],afterFirst,"opening next invitation does not prefetch");
 step="second fresh scoped grant and invite";
 const second=await requestGrant(group);assert.notEqual(second,first);await invite(group,second,guests[1],2);
 assert.deepEqual([count("device-challenge"),count("device-grant"),count("create")],[2,2,2]);
 console.log("PASS two separate explicit approved-device requests and one-use creates, same locked group origin, two real encrypted ready guests, no prefetch");
 const setupCounts=routeCounts(requests);
 step="active origin preference change";
 // The already-active group cannot be repurposed for a newly trusted origin.
 await input(group,"create").click();await input(group,"token").fill("manual-fixture-stale");
 const settings=await page(ownerContext,"/messages");await saveOrigin(settings,"https://other-fixture.invalid");
 const modal=input(group,"setup");
 await wait(async()=>!(await modal.isVisible())||(await input(group,"device-grant-request").isDisabled()&&await input(group,"token").inputValue()===""),"cross-tab trust update not fenced");
 if(await modal.isVisible()){
   assert.equal(await input(group,"origin").inputValue(),fixture.origin);
   assert.equal(await input(group,"token").inputValue(),"");await closeSetup(group);
 }
 assert.deepEqual([count("device-challenge"),count("device-grant"),count("create")],[2,2,2]);
 await input(group,"create").click();assert.equal(await input(group,"origin").inputValue(),fixture.origin);
 assert.ok(await input(group,"device-grant-request").isDisabled());await closeSetup(group);
 await saveOrigin(settings,fixture.origin);
 step="selected encrypted group traffic and close";
 await input(group,"select-misafir-1").check();await input(group,"message").fill("selected-group-private");
 const noTrafficRoutes=["device-challenge","device-grant","create","join","publish"],signalingCount=noTrafficRoutes.map(count),beforeApplicationSend=requests.length;
 await input(group,"send").click();await guests[0].getByText("selected-group-private",{exact:true}).waitFor();
 assert.ok(!(await guests[1].textContent("#log")).includes("selected-group-private"));
 assert.deepEqual(noTrafficRoutes.map(count),signalingCount,"application send must not create new negotiation or grant traffic");
 console.log(JSON.stringify({fixtureOnly:true,setupThroughTwoReadyGuests:setupCounts,observedDuringSelectedPeerSend:routeCounts(requests.slice(beforeApplicationSend)),operatorDirectCallsExcluded:true,notCloudBilling:true}));
 await input(group,"leave").click();await Promise.all(guests.map(g=>g.waitForFunction(()=>document.querySelector("#connection").textContent.includes("kapandı"),null,{timeout:20000})));
 console.log("PASS origin preference change invalidates pending group grant UI without switching active group or sharing messages");
 step="lost grant response and dialog cooldown";
 // Separate approved device avoids confusing its 2-per-minute grant quota
 // with the client-side lost-response fence of this test.
 const uncertainContext=await context(),uncertain=await page(uncertainContext,"/messages-group");
 await saveOrigin(uncertain);await approveDevice(uncertain);await uncertain.goto(local+"/messages-group");
 await input(uncertain,"create").click();const beforeLost=[count("device-challenge"),count("device-grant"),count("create")];
 dropGrant=true;await input(uncertain,"device-grant-request").click();
 await status(uncertain,"device-grant-status","Kısa kod isteği doğrulanamadı");
 assert.equal(await input(uncertain,"token").inputValue(),"");assert.ok(await input(uncertain,"device-grant-request").isDisabled());
 await closeSetup(uncertain);await input(uncertain,"create").click();
 assert.ok(await input(uncertain,"device-grant-request").isDisabled(),"unknown-grant cooldown survives dialog reopen");
 assert.deepEqual([count("device-challenge"),count("device-grant"),count("create")],[beforeLost[0]+1,beforeLost[1]+1,beforeLost[2]]);
 await closeSetup(uncertain);
 console.log("PASS lost group grant response withheld, retry cooldown on dialog reopen, no auto room or grant retry");
 // A separate approved device receives a verified short grant, but the
 // one explicit room CREATE response is lost after the local Worker commits.
 // It must not expose/reuse a code or silently obtain another grant.
 step="lost create response and consumed grant expiry fence";
 const ambiguousContext=await context(),ambiguous=await page(ambiguousContext,"/messages-group");
 await saveOrigin(ambiguous);await approveDevice(ambiguous);await ambiguous.goto(local+"/messages-group");
 await input(ambiguous,"create").click();await requestGrant(ambiguous);
 const beforeCreate=[count("device-challenge"),count("device-grant"),count("create")];
 dropCreate=true;await input(ambiguous,"start").click();
 await wait(()=>count("create")===beforeCreate[2]+1,"explicit ambiguous CREATE not observed");
 await wait(async()=>await input(ambiguous,"create").isEnabled()&&!(await input(ambiguous,"setup").isVisible()),"ambiguous add did not settle");
 assert.equal(await input(ambiguous,"token").inputValue(),"");assert.equal(await input(ambiguous,"code").inputValue(),"");
 await input(ambiguous,"create").click();
 assert.ok(await input(ambiguous,"device-grant-request").isDisabled(),"unverified create must fence another approved-device grant until expiry");
 assert.deepEqual([count("device-challenge"),count("device-grant"),count("create")],[beforeCreate[0],beforeCreate[1],beforeCreate[2]+1]);
 await closeSetup(ambiguous);
 if(await input(ambiguous,"leave").isEnabled())await input(ambiguous,"leave").click();
 console.log("PASS lost CREATE response after real local Worker commit: no visible invite, no new grant, no automatic create retry; expiry fence survives reopen");
 step="signaling privacy audit";
 for(const value of [...secrets,fixture.operator,"selected-group-private"])assert.ok(!requests.some(r=>r.body?.includes(value)));
 assert.deepEqual(errors,[]);
 console.log("PASS no operator token or application payload in signaling bodies");
}catch(error){
 // Fixture exceptions must not expose invitation/credential values.
 console.error("Group approved-device fixture failed at "+step+":",error?.name==="AssertionError"?"assertion failed":"fixture operation failed");
 process.exitCode=1;
}finally{
 await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await fixture?.dispose();
 await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
