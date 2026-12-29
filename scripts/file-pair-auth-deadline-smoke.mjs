/** Actual local Chromium + Workerd SQLite dedicated file-pair authentication
 * deadline regression. Uses only synthetic host-only peers, no external
 * network, account, real user files, secrets or production service. */
import assert from "node:assert/strict";
import { isAbsolute,join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";
const output=process.env.UAP_FILE_AUTH_DEADLINE_OUTPUT, modulePath=process.env.PLAYWRIGHT_MODULE,
  executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(process.env.UAP_FILE_AUTH_DEADLINE_SMOKE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1"||
  !output||!modulePath||!executablePath||![output,modulePath,executablePath].every(isAbsolute))
  throw Error("Explicit isolated local auth deadline fixture and absolute paths required.");
await mkdir(output,{recursive:true});
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const local="http://127.0.0.1:"+server.address().port;
let browser,worker;
const contexts=[],signals=[],errors=[],outside=[];
const allowed=new Set(["create","join","publish","poll","close"]);
const syntheticFile=Buffer.from("UAP LOCAL AUTH-DEADLINE SYNTHETIC FIXTURE");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function routeRequest(route){
  const req=route.request(),url=new URL(req.url());
  if(url.origin===local){if(req.method()!=="GET"||url.pathname.startsWith("/api/"))throw Error("Unexpected local mutation.");return route.continue();}
  if(url.origin!==worker.origin){outside.push("unexpected origin");return route.abort();}
  const name=url.pathname.slice("/v1/signaling/".length),method=req.method(),headers=await req.allHeaders(),body=req.postData()||"";
  assert.ok(allowed.has(name));assert.notEqual(headers.authorization,"Bearer "+worker.operator);
  assert.ok(!body.includes(syntheticFile.toString("utf8")));
  const forwarded={};
  for(const key of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])
    if(headers[key]!==undefined)forwarded[key]=headers[key];
  const response=await worker.worker.dispatchFetch(req.url(),{method,headers:forwarded,...(method==="POST"?{body}:{})});
  signals.push({route:name,method,status:response.status});
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
}
async function makePage(role){
  const context=await browser.newContext({serviceWorkers:"block",permissions:["microphone"],acceptDownloads:true});
  contexts.push(context);await context.route("**/*",routeRequest);
  await context.addInitScript(()=>{
    const trace={peers:[],events:[],timers:new Map(),muteHello:false,armed:0,cancelled:0,fired:0,helloSent:0,helloReceived:0,helloSuppressed:0,frames:0};
    Object.defineProperty(window,"__authDeadlineTrace",{value:trace});
    const mark=(type,extra={})=>{if(trace.events.length<256)trace.events.push({type,at:Math.round(performance.now()),...extra});};
    const schedule=window.setTimeout,cancel=window.clearTimeout;
    window.setTimeout=function(callback,delay,...args){
      if(delay!==20000||typeof callback!=="function")return schedule.call(window,callback,delay,...args);
      let id;
      id=schedule.call(window,(...values)=>{
        trace.timers.delete(id);trace.fired++;mark("auth-timer-fired");return callback(...values);
      },delay,...args);
      trace.timers.set(id,true);trace.armed++;mark("auth-timer-armed");return id;
    };
    window.clearTimeout=function(id){
      if(trace.timers.delete(id)){trace.cancelled++;mark("auth-timer-cancelled");}
      return cancel.call(window,id);
    };
    const seen=new WeakSet();
    function watch(channel,pc){
      if(seen.has(channel))return;seen.add(channel);
      mark("channel-attached",{state:channel.readyState});
      if(channel.readyState==="open")mark("channel-open");
      channel.addEventListener("open",()=>mark("channel-open"));
      channel.addEventListener("close",()=>mark("channel-close"));
      channel.addEventListener("message",event=>{
        try{const frame=JSON.parse(event.data);if(frame.type==="hello"){trace.helloReceived++;mark("hello-received");}}
        catch{/* only envelope type, never inspect content */}
      });
    }
    const PC=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends PC{
      constructor(...args){super(...args);trace.peers.push(this);
        this.addEventListener("datachannel",event=>watch(event.channel,this));
        this.addEventListener("connectionstatechange",()=>mark("rtc-state",{state:this.connectionState,ice:this.iceConnectionState}));
      }
      createDataChannel(...args){const channel=super.createDataChannel(...args);watch(channel,this);return channel;}
    };
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(value){
      try{
        const frame=JSON.parse(value);
        if(frame.type==="hello"){
          if(trace.muteHello){trace.helloSuppressed++;mark("hello-suppressed");return;}
          trace.helloSent++;mark("hello-sent");
        }else if(frame.type==="frame")trace.frames++;
      }catch{/* no data in diagnostics */}
      return send.call(this,value);
    };
  });
  const page=await context.newPage();
  page.on("pageerror",error=>errors.push({kind:error.name}));
  page.setDefaultTimeout(30000);
  await page.goto(local+"/file-pair");
  await page.getByRole("radio",{name:role==="owner"?"Gönderici":"Alıcı"}).check();
  return {page,context};
}
const snapshot=async side=>side.page.evaluate(()=>{
  const t=window.__authDeadlineTrace;
  return {peerStates:t.peers.map(p=>({state:p.connectionState,ice:p.iceConnectionState})),
    timerCount:t.timers.size,armed:t.armed,cancelled:t.cancelled,fired:t.fired,helloSent:t.helloSent,
    helloReceived:t.helloReceived,helloSuppressed:t.helloSuppressed,frames:t.frames,events:t.events.slice(-40),
    status:document.querySelector("#status").textContent,pair:document.querySelector("#pair-status").textContent,
    invitation:!!document.querySelector("#owner-invite").value};
});
async function startOwner(owner){
  await owner.page.locator("#origin").fill(worker.origin);
  await owner.page.locator("#provision").fill(await worker.issueGrant());
  await owner.page.locator("#file").setInputFiles({name:"auth-deadline-fixture.bin",mimeType:"application/octet-stream",buffer:syntheticFile});
  await owner.page.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  await owner.page.waitForFunction(()=>!!document.querySelector("#owner-invite")?.value||!document.querySelector("#error")?.hidden);
  const invite=await owner.page.locator("#owner-invite").inputValue();assert.ok(invite,"owner invitation available");
  return invite;
}
async function joinGuest(guest,invite){
  await guest.page.locator("#origin").fill(worker.origin);
  await guest.page.locator("#guest-invite").fill(invite);
  await guest.page.getByRole("button",{name:"Dosya davetine katıl"}).click();
}
async function readyBoth(owner,guest){
  for(const side of [owner,guest])await side.page.waitForFunction(()=>document.querySelector("#pair-status")?.textContent.includes("Yeni doğrulanmış dosya eşi hazır"));
}
async function closedBoth(owner,guest){
  for(const side of [owner,guest]){
    await side.page.waitForFunction(()=>document.querySelector("#status")?.textContent.includes("Dosya eşi kapandı"));
    await side.page.waitForFunction(()=>window.__authDeadlineTrace.peers.every(pc=>pc.connectionState==="closed"));
    assert.equal(await side.page.locator("#enable").isDisabled(),true);
    assert.equal(await side.page.locator("#owner-invite").inputValue(),"");
    assert.equal(await side.page.locator("#guest-invite").inputValue(),"");
  }
}
const closeBoth=async(owner,guest)=>{
  await owner.page.getByRole("button",{name:"Dosya eşini kapat ve temizle"}).click();await closedBoth(owner,guest);
};
function lastEvent(trace,type){return [...trace.events].reverse().find(e=>e.type===type);}
function verifyArmAfterOpen(trace){
  const start=trace.events.map(e=>e.type).lastIndexOf("channel-attached");
  const events=trace.events.slice(start);
  const open=events.find(e=>e.type==="channel-open"||e.type==="hello-received"),armed=events.find(e=>e.type==="auth-timer-armed");
  assert.ok(open&&armed&&armed.at>=open.at,"authentication deadline must arm at/after actual open or received hello");
  return {armAfterOpenMs:armed.at-open.at,helloSent:trace.helloSent,helloReceived:trace.helloReceived};
}
try{
  worker=await createLocalWorkerFixture(local);
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath,
    args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection","--disable-background-networking",
      "--disable-component-update","--disable-sync","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  const owner=await makePage("owner"),guest=await makePage("guest");
  const delayedInvite=await startOwner(owner),start=await snapshot(owner);
  const embedded=JSON.parse(delayedInvite).invite.invitation;
  const expiry=JSON.parse(Buffer.from(embedded.slice(5),"base64url").toString("utf8")).expiresAt;
  assert.ok(expiry>Date.now()+21500,"cryptographic invitation remains unexpired during regression delay");
  // Wait beyond the old 20s authentication timer whilst invite+signaling TTL
  // are still valid. This is a real wall clock wait, not Date/timeout shimming.
  const startWait=performance.now();await sleep(21500);
  const waited=Math.round(performance.now()-startWait),pending=await snapshot(owner);
  console.log(JSON.stringify({phase:"delayed-before-join",waitedMs:waited,atInvitation:{armed:start.armed,open:!!lastEvent(start,"channel-open")},
    afterWait:{armed:pending.armed,fired:pending.fired,inviteStillPresent:pending.invitation,native:pending.peerStates,status:pending.status}}));
  assert.ok(pending.invitation,"auth timeout must not retire valid invitation before guest joins");
  assert.equal(pending.armed,0,"no authentication timer before native open");
  assert.equal(pending.fired,0);assert.equal(signals.filter(x=>x.route==="join").length,0);
  await joinGuest(guest,delayedInvite);await readyBoth(owner,guest);
  const a=await snapshot(owner),b=await snapshot(guest);
  for(const t of [a,b]){verifyArmAfterOpen(t);assert.equal(t.timerCount,0);assert.equal(t.fired,0);assert.equal(t.helloSent,1);assert.equal(t.helloReceived,1);}
  await guest.page.screenshot({path:join(output,"01-valid-delayed-guest-ready.png"),fullPage:true});
  console.log(JSON.stringify({phase:"delayed-join-ready",owner:verifyArmAfterOpen(a),guest:verifyArmAfterOpen(b)}));
  await closeBoth(owner,guest);

  // Same page / fresh invitation. The guest test-only transport suppresses
  // its outgoing hello; the real open channel still remains unauthenticated
  // at the owner, and exactly the genuine 20s post-open deadline must close.
  await guest.page.evaluate(()=>window.__authDeadlineTrace.muteHello=true);
  const mutedBefore=await snapshot(owner);
  const mutedInvite=await startOwner(owner);await joinGuest(guest,mutedInvite);
  await owner.page.waitForFunction(()=>window.__authDeadlineTrace.timers.size===1);
  await guest.page.waitForFunction(()=>window.__authDeadlineTrace.helloSuppressed===1);
  const opened=await snapshot(owner);
  verifyArmAfterOpen(opened);assert.equal(await owner.page.locator("#enable").isDisabled(),true);
  await closedBoth(owner,guest);
  const timed=await snapshot(owner),fired=lastEvent(timed,"auth-timer-fired"),armed=lastEvent(timed,"auth-timer-armed");
  assert.ok(fired&&armed&&fired.at-armed.at>=19800,"auth deadline still enforced after actual open");
  assert.equal(timed.fired,1);assert.equal(timed.timerCount,0);assert.equal(timed.frames,0);
  assert.equal(timed.helloReceived,mutedBefore.helloReceived,"no incoming hello from muted synthetic guest");
  await owner.page.screenshot({path:join(output,"02-muted-hello-timeout-closed.png"),fullPage:true});
  console.log(JSON.stringify({phase:"post-open-timeout",elapsedMs:fired.at-armed.at,ownerIncomingHelloDelta:timed.helloReceived-mutedBefore.helloReceived,frames:timed.frames,closed:true}));

  // Manual close during a different pending authentication cancels its timer;
  // reuse both pages again immediately for a fresh successful pair.
  const manualInvite=await startOwner(owner);await joinGuest(guest,manualInvite);
  await owner.page.waitForFunction(()=>window.__authDeadlineTrace.timers.size===1);
  await guest.page.waitForFunction(()=>window.__authDeadlineTrace.helloSuppressed===2);
  const beforeCancel=await snapshot(owner);
  await closeBoth(owner,guest);
  const afterCancel=await snapshot(owner);
  assert.equal(afterCancel.timerCount,0);assert.equal(afterCancel.fired,beforeCancel.fired);
  assert.equal(afterCancel.cancelled,beforeCancel.cancelled+1);
  await guest.page.evaluate(()=>window.__authDeadlineTrace.muteHello=false);
  const freshInvite=await startOwner(owner);await joinGuest(guest,freshInvite);await readyBoth(owner,guest);
  const fresh=await snapshot(owner);
  assert.equal(fresh.timerCount,0);assert.equal(fresh.fired,1);assert.equal(fresh.helloReceived,2);
  assert.equal(fresh.frames,0);
  await closeBoth(owner,guest);
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  console.log(JSON.stringify({passed:true,actualLocalChromiumRtc:true,actualWorkerdSqlite:true,delayedInviteWaitMs:waited,
    postOpenTimeout:true,manualCancelClearsTimer:true,samePageFreshPairValid:true,noFileFramesBeforeConsent:true,
    unexpectedHttpOrigins:outside.length,realAccounts:false,remoteWan:false}));
}catch(error){
  let diagnostic=String(error?.message??"fixture error");
  for(const value of [worker?.operator,...(worker?.issuedGrants??[])].filter(Boolean))diagnostic=diagnostic.split(value).join("[redacted]");
  console.error("Auth deadline fixture failed: "+diagnostic.slice(0,800));process.exitCode=1;
}finally{
  await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await worker?.dispose();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
