/** Actual normal group UI, local Workerd and real encrypted loopback peers.
 * A synthetic browser state event exercises outage UI; not actual WAN failover. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_GROUP_OUTAGE_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const local="http://127.0.0.1:"+server.address().port;
let browser,fixture;const contexts=[],posts=[],errors=[];
try{
 fixture=await createLocalWorkerFixture(local);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 async function makePage(path){
  const context=await browser.newContext({permissions:["microphone"],serviceWorkers:"block",viewport:{width:1280,height:900}});contexts.push(context);
  await context.addInitScript(()=>{
   const Native=window.RTCPeerConnection,peers=[],forced=new WeakMap();
   window.RTCPeerConnection=class extends Native{constructor(...args){super(...args);peers.push(this);}get connectionState(){return forced.get(this)?"disconnected":super.connectionState;}};
   Object.defineProperty(window,"__fixtureGroupOutage",{value:(index,value)=>{if(!peers[index])throw Error("Unknown fixture peer");forced.set(peers[index],value);peers[index].dispatchEvent(new Event("connectionstatechange"));}});
  });
  await context.route("**/*",async route=>{
   const request=route.request(),url=request.url();if(url.startsWith(local+"/"))return route.continue();
   if(!url.startsWith(fixture.origin+"/v1/signaling/")){errors.push("external request");return route.abort();}
   const method=request.method(),headers=await request.allHeaders(),body=request.postData();
   assert.notEqual(headers.authorization,"Bearer "+fixture.operator);
   if(method==="POST")posts.push({path:new URL(url).pathname,body});
   const resp=await fixture.worker.dispatchFetch(url,{method,headers,...(body?{body}:{})});
   return route.fulfill({status:resp.status,headers:Object.fromEntries(resp.headers),body:Buffer.from(await resp.arrayBuffer())});
  });
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on("pageerror",()=>errors.push("page error"));await page.goto(local+path);return page;
 }
 const owner=await makePage("/messages-group"),a=await makePage("/messages"),b=await makePage("/messages");
 let accept=true;owner.on("dialog",d=>accept?d.accept():d.dismiss());
 for(const [i,guest] of [a,b].entries()){
  await owner.click("#create");if(i===0){await owner.fill("#label","Synthetic group outage");await owner.fill("#origin",fixture.origin);}
  await owner.fill("#token",await fixture.issueGrant());await owner.click("#start");
  try{await owner.locator("#code").waitFor({state:"visible"});}catch{console.error("Local group invite failed",JSON.stringify({status:await owner.locator("#status").innerText(),setupOpen:await owner.locator("#setup").evaluate(e=>e.open),requests:posts.map(p=>p.path),errors}));throw Error("Local group invite not visible");}const invite=await owner.inputValue("#code");
  await owner.keyboard.press("Escape");await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",invite);await guest.click("#start");
  await owner.waitForSelector("#select-misafir-"+(i+1)+":enabled");
  await guest.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı",null,{timeout:25000});
 }
 const postCount=posts.length;
 await owner.check("#select-misafir-1");await owner.check("#select-misafir-2");await owner.fill("#message","private unsent group draft");
 await owner.evaluate(()=>window.__fixtureGroupOutage(0,true));
 await owner.getByText("Bağlantı toparlanıyor",{exact:true}).waitFor();
 assert.ok(await owner.locator("#select-misafir-1").isDisabled());
 assert.ok(await owner.locator("#select-misafir-2").isEnabled());
 assert.equal(await owner.locator("#select-misafir-1").isChecked(),false);assert.equal(await owner.locator("#select-misafir-2").isChecked(),false);
 assert.equal(await owner.inputValue("#message"),"private unsent group draft");assert.ok(await owner.locator("#send").isDisabled());
 assert.match(await owner.locator("#targets").innerText(),/Taslak korundu/);
 if(output)await owner.screenshot({path:join(output,"group-reconnecting-draft.png")});
 await b.fill("#message","unaffected guest two");await b.click("#send");
 await owner.getByText("unaffected guest two",{exact:true}).waitFor();
 assert.doesNotMatch(await a.locator("#log").innerText(),/unaffected guest two|private unsent group draft/);
 assert.doesNotMatch(await b.locator("#log").innerText(),/private unsent group draft/);
 accept=false;await owner.locator("#select-misafir-2").click();assert.equal(await owner.locator("#select-misafir-2").isChecked(),false);assert.ok(await owner.locator("#send").isDisabled());accept=true;
 await owner.evaluate(()=>window.__fixtureGroupOutage(0,false));await owner.waitForSelector("#select-misafir-1:enabled");
 assert.equal(await owner.locator("#select-misafir-1").isChecked(),false);assert.ok(await owner.locator("#send").isDisabled());
 await owner.check("#select-misafir-1");await owner.check("#select-misafir-2");assert.equal(await owner.inputValue("#message"),"private unsent group draft");await owner.click("#send");
 await Promise.all([a,b].map(p=>p.getByText("private unsent group draft",{exact:true}).waitFor()));
 assert.equal(await owner.inputValue("#message"),"");assert.equal(posts.length,postCount);
 console.log("PASS actual two-peer loopback group: one local synthetic state outage, draft retained but no recipient or automatic send, other peer unaffected, explicitly reselected recipients delivered only after recovery");
 await owner.check("#select-misafir-1");await owner.fill("#message","terminal draft fixture");
 await owner.evaluate(()=>window.__fixtureGroupOutage(0,true));await owner.getByText("Bağlantı toparlanıyor",{exact:true}).waitFor();
 await owner.locator("#remove-misafir-1").click();await owner.locator("#select-misafir-1").waitFor({state:"detached"});
 assert.equal(await owner.inputValue("#message"),"");assert.ok(await owner.locator("#send").isDisabled());
 for(const value of [fixture.operator,"private unsent group draft","unaffected guest two","terminal draft fixture"])assert.ok(!JSON.stringify(posts).includes(value));
 assert.deepEqual(errors,[]);
 console.log("PASS terminal removal clears retained draft, no signaling POST includes application payload, no guest-to-guest relay");
}finally{await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
