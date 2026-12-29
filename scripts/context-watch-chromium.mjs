/** Real Chromium, owner HTTP watch, bounded event evidence on own synthetic page only. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import express from "express";
import { ChromiumCdpBrowserAdapter } from "../dist/adapters/chromium-cdp.js";
import { registerStructuralContextRoutes } from "../dist/environment/context-api.js";
import { createStructuralContextClient } from "../dist/environment/context-client.js";
import { PlatformError, NotFoundError } from "../dist/platform/models.js";

const executable = process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable?.startsWith("/")&&process.env.UAP_CONTEXT_WATCH_FIXTURE==="1","explicit isolated fixture opt-in and trusted local Chromium executable required");
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
const listen = async server => {
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  return server.address().port;
};
const close = async server => {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));};
const reserve=createServer(), debugPort=await listen(reserve);await close(reserve);
let heldImage, releaseCount=0;
const fixtureHtml=path=>`<!doctype html><title>Private-fixture-title</title><style>body{margin:0}button{position:absolute;top:30px;width:100px;height:28px;box-sizing:border-box}#target{left:50px}#unrelated{left:260px}</style>
<button id="target">Private-fixture-target</button><button id="unrelated">Private-fixture-unrelated</button>
${path==="/loading"?'<img src="/held.svg" style="position:absolute;width:1px;height:1px;left:0;top:0">':""}`;
const pageServer=createServer((req,res)=>{
  if(req.url==="/held.svg"){heldImage=res;return;}
  if(["/","/second","/loading","/other"].includes(req.url)){
    res.setHeader("content-type","text/html; charset=utf-8");res.end(fixtureHtml(req.url));return;
  }
  res.statusCode=404;res.end();
});
function releaseImage(){
  if(!heldImage)return;
  const image=heldImage;heldImage=undefined;releaseCount++;
  image.setHeader("content-type","image/svg+xml");image.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
}
const origin="http://127.0.0.1:"+await listen(pageServer);
const profile=await mkdtemp(join(tmpdir(),"uap-real-context-watch-"));
const browser=spawn(executable,["--headless=new",...(process.env.UAP_ISOLATED_CHROMIUM==="1"?["--no-sandbox"]:[]),"--disable-gpu","--no-first-run",
  "--disable-background-networking","--disable-sync","--disable-component-update",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  "--remote-debugging-address=127.0.0.1",`--remote-debugging-port=${debugPort}`,`--user-data-dir=${profile}`,origin+"/"],{stdio:"ignore"});
let browserCdp, page, otherPage, otherTarget, apiServer, control, watch;
async function connect(url,kind){
  const parsed=new URL(url);assert.equal(parsed.protocol,"ws:");assert.equal(parsed.host,"127.0.0.1:"+debugPort);
  assert.match(parsed.pathname,new RegExp("^/devtools/"+kind+"/[A-Za-z0-9_-]+$"));
  assert.equal(parsed.search+parsed.hash+parsed.username+parsed.password,"");
  const socket=new WebSocket(url);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("own fixture CDP startup timeout")),5000);
    socket.addEventListener("open",()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener("error",()=>{clearTimeout(timer);reject(new Error("own fixture CDP startup failure"));},{once:true});
  });
  let id=0;
  return {send(method,params={}){
    const next=++id;
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);socket.removeEventListener("message",message);};
      const message=e=>{const response=JSON.parse(e.data);if(response.id!==next)return;cleanup();
        if(response.error)reject(new Error("fixture CDP command failed: "+method));else resolve(response.result);};
      const timer=setTimeout(()=>{cleanup();reject(new Error("fixture CDP timeout: "+method));},5000);
      socket.addEventListener("message",message);socket.send(JSON.stringify({id:next,method,params}));
    });
  },close(){socket.close();}};
}
async function evaluate(connection,expression){
  const reply=await connection.send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
  assert.ok(!reply.exceptionDetails,"fixture-only mutation/evaluation must succeed");
  return reply.result?.value;
}
async function ready(connection,path){
  for(let i=0;i<40;i++){
    try{if(await evaluate(connection,`location.href===${JSON.stringify(origin+path)} && document.readyState==="complete"`))return;}catch{}
    await wait(100);
  }
  throw new Error("own fixture page not ready");
}
try {
  let version;
  for(let i=0;i<80&&!version;i++){try{const r=await fetch("http://127.0.0.1:"+debugPort+"/json/version");if(r.ok)version=await r.json();}catch{}if(!version)await wait(100);}
  assert.ok(version?.webSocketDebuggerUrl);
  browserCdp=await connect(version.webSocketDebuggerUrl,"browser");
  const adapter=new ChromiumCdpBrowserAdapter({endpoint:"http://127.0.0.1:"+debugPort});
  let target;
  for(let i=0;i<80&&!target;i++){try{target=(await adapter.listTargets()).find(t=>t.pageOrigin===origin);}catch{}if(!target)await wait(100);}
  assert.ok(target);
  page=await connect("ws://127.0.0.1:"+debugPort+"/devtools/page/"+target.environmentId,"page");
  await ready(page,"/");
  await page.send("Emulation.setDeviceMetricsOverride",{width:800,height:600,deviceScaleFactor:1,mobile:false});
  const scope={adapterId:adapter.descriptor.adapterId,environmentId:target.environmentId};
  const request={environmentId:target.environmentId,requestedBy:"fixture-owner",includeLabels:false,includePageTitle:false,includeVisualEvidence:false};
  const raw=await adapter.observe(request);
  const selected=raw.elements.find(e=>e.role==="button"&&e.bounds?.x===50);
  const unrelated=raw.elements.find(e=>e.role==="button"&&e.bounds?.x===260);
  assert.ok(selected&&unrelated&&selected.elementId!==unrelated.elementId);
  assert.equal(raw.frames[0].width,800);
  // Fixture-only tab focus/visibility probe. Adapter never evaluates page JS
  // and must not manufacture OS/window visibility or active flags from a tab.
  const state=()=>evaluate(page,"({visibility:document.visibilityState,focus:document.hasFocus()})");
  await page.send("Page.bringToFront");
  const activeBefore=await state();
  otherTarget=(await browserCdp.send("Target.createTarget",{url:origin+"/other"})).targetId;
  otherPage=await connect("ws://127.0.0.1:"+debugPort+"/devtools/page/"+otherTarget,"page");
  await ready(otherPage,"/other");await otherPage.send("Page.bringToFront");await wait(100);
  const activeAfter=await state();
  const background=await adapter.observe(request);
  for(const sample of [raw,background]){
    assert.equal(sample.metadata.windowActive,undefined);
    assert.equal(sample.metadata.windowVisible,undefined);
  }
  await page.send("Page.bringToFront");

  const samples=[];
  const app=express();app.use(express.json());
  const counted={descriptor:adapter.descriptor,async observe(req){
    const sample=await adapter.observe(req);
    samples.push({observationId:sample.observationId,eventCount:sample.events.length,
      eventTypes:sample.events.map(e=>e.eventType),elementCount:sample.elements.length});
    return sample;
  }};
  let resolvedAdapter=counted;
  control=registerStructuralContextRoutes(app,{
    authorizeOwner(req){if(req.header("x-actor-user-id")!=="fixture-owner")throw new PlatformError("Owner required",403);return "fixture-owner";},
    resolveAdapter(id){if(id!==resolvedAdapter.descriptor.adapterId)throw new NotFoundError("Unknown adapter");return resolvedAdapter;},
  });
  app.use((error,_req,res,_next)=>res.status(error instanceof PlatformError?error.statusCode:500).json({error:error.message}));
  apiServer=createServer(app);const apiOrigin="http://127.0.0.1:"+await listen(apiServer);
  const client=createStructuralContextClient({origin:apiOrigin,auth:{kind:"development",actorId:"fixture-owner"}});
  watch=client.watch(scope,{elementIds:[selected.elementId],includeGeometry:true,maxSamples:16,maxDurationMs:15_000,minIntervalMs:250,maxIntervalMs:250});
  const emitted=[];
  async function take(){
    const {done,value}=await watch.next();assert.equal(done,false);assert.ok(value);
    assert.doesNotMatch(JSON.stringify(value),/Private-fixture|127\.0\.0\.1|data:image/);
    assert.doesNotMatch(JSON.stringify(value),new RegExp(unrelated.elementId));
    emitted.push(value);
    return value;
  }
  const first=await take();assert.equal(first.kind,"initial");
  assert.deepEqual(first.context.geometry[0].local2D.bounds,{x:50,y:30,width:100,height:28});
  assert.equal(first.context.geometry[0].local2D.frame.width,800);
  // The selected button is unchanged; unrelated movement must not appear.
  await evaluate(page,'document.getElementById("unrelated").style.left="300px"');
  let quiet=await take();
  for(let i=0;i<3&&quiet.kind==="update";i++){
    assert.deepEqual(quiet.context.delta.changes,[]);
    assert.ok(quiet.reasons.includes("events_reported")||quiet.reasons.includes("event_continuity_unreliable")||quiet.reasons.includes("coverage_changed"));
    quiet=await take();
  }
  assert.equal(quiet.kind,"checkpoint");assert.equal(quiet.coalescedSamples,3);
  await page.send("Emulation.setDeviceMetricsOverride",{width:400,height:300,deviceScaleFactor:1,mobile:false});
  await evaluate(page,'document.getElementById("target").style.left="220px"');
  const resized=await take();assert.equal(resized.kind,"update");
  assert.ok(resized.reasons.includes("structural_delta"));
  assert.deepEqual(resized.context.geometry[0].local2D.bounds,{x:220,y:30,width:100,height:28});
  assert.equal(resized.context.geometry[0].local2D.frame.width,400);
  assert.ok(resized.context.delta.changes.some(c=>c.subject==="frame"&&c.fields.includes("width")));
  assert.ok(resized.context.delta.changes.some(c=>c.id===selected.elementId&&c.fields.includes("bounds")));
  await evaluate(page,'document.getElementById("target").disabled=true');
  const disabled=await take();assert.equal(disabled.kind,"update");
  assert.ok(disabled.context.delta.changes.some(c=>c.id===selected.elementId&&c.fields.includes("enabled")));
  assert.ok(disabled.context.diagnoses[0].findings.some(f=>f.code==="enabled_reported_false"));
  await evaluate(page,'document.getElementById("target").style.display="none"');
  const hidden=await take();assert.equal(hidden.kind,"update");
  assert.equal(hidden.context.geometry[0].presence,"not_observed");
  assert.ok(hidden.context.delta.changes.some(c=>c.id===selected.elementId&&c.kind==="no_longer_observed"));
  await page.send("Page.navigate",{url:origin+"/second"});await ready(page,"/second");
  const boundary=await take();assert.equal(boundary.kind,"refresh");assert.equal(boundary.reason,"document_boundary");
  assert.equal((await watch.next()).done,true);
  assert.equal(samples.length,boundary.evidence.sampleSequence);
  // A real allowlisted load notification inside a short-lived observe socket:
  // hold only the own fixture image resource until Page is enabled. Delay the
  // first layout command briefly while forwarding actual notifications unchanged.
  await page.send("Page.navigate",{url:origin+"/loading"});
  for(let i=0;i<60&&!heldImage;i++)await wait(50);
  assert.ok(heldImage,"fixture image request must be held");
  let notified=0, delayed=false;
  const eventAdapter=new ChromiumCdpBrowserAdapter({endpoint:"http://127.0.0.1:"+debugPort,socketFactory:url=>{
    const native=new WebSocket(url);
    return {
      get readyState(){return native.readyState;},
      addEventListener:(...args)=>native.addEventListener(...args),
      removeEventListener:(...args)=>native.removeEventListener(...args),
      close:()=>native.close(),
      send(message){
        if(!delayed&&JSON.parse(message).method==="Page.getLayoutMetrics"){
          delayed=true;
          let sent=false;
          const finish=()=>{if(sent)return;sent=true;clearTimeout(timer);native.removeEventListener("message",onMessage);native.send(message);};
          const onMessage=e=>{if(JSON.parse(e.data).method==="Page.loadEventFired"){notified++;finish();}};
          const timer=setTimeout(finish,1000);
          native.addEventListener("message",onMessage);releaseImage();
        }else native.send(message);
      },
    };
  }});
  let loaded;
  resolvedAdapter={descriptor:eventAdapter.descriptor,async observe(req){loaded=await eventAdapter.observe(req);return loaded;}};
  const eventContext=await client.observe(scope);
  assert.equal(eventContext.sampleSequence,1);
  assert.equal(eventContext.delta,null);
  assert.ok(loaded);
  assert.equal(releaseCount,1);
  assert.equal(notified,1);
  assert.ok(loaded.events.some(e=>e.eventType==="page_loaded"));
  assert.ok(loaded.events.every(e=>Object.keys(e.payload).length===0));
  assert.ok(eventContext.eventSummary.counts.some(e=>e.kind==="page_loaded"&&e.count>=1));
  assert.equal(eventContext.eventSummary.coverage,"sample_only");
  assert.equal(eventContext.eventSummary.sourceContinuity,"unknown");
  assert.ok(!eventContext.eventSummary.truncated);
  assert.doesNotMatch(JSON.stringify(eventContext),/Private-fixture|127\.0\.0\.1|data:image/);
  for(const event of loaded.events)assert.doesNotMatch(JSON.stringify(eventContext),new RegExp(event.eventId));
  // Real resize DURING structural sampling must not deliver mixed-frame
  // evidence. The fixture mutates its own viewport between AX/layout read
  // and the first box request; forward all actual CDP traffic unchanged.
  let resizeTriggered=false, resizeFailure, raceRaw, raceError, resizeNotifications=0;
  const raceAdapter=new ChromiumCdpBrowserAdapter({endpoint:"http://127.0.0.1:"+debugPort,socketFactory:url=>{
    const native=new WebSocket(url);
    const count=e=>{if(JSON.parse(e.data).method==="Page.frameResized")resizeNotifications++;};
    native.addEventListener("message",count);
    return {
      get readyState(){return native.readyState;},
      addEventListener:(...args)=>native.addEventListener(...args),
      removeEventListener:(...args)=>native.removeEventListener(...args),
      close(){native.removeEventListener("message",count);native.close();},
      send(message){
        if(!resizeTriggered&&JSON.parse(message).method==="DOM.getBoxModel"){
          resizeTriggered=true;
          void page.send("Emulation.setDeviceMetricsOverride",{width:500,height:320,deviceScaleFactor:1,mobile:false})
            .then(()=>native.send(message),error=>{resizeFailure=error;native.send(message);});
        }else native.send(message);
      },
    };
  }});
  resolvedAdapter={descriptor:raceAdapter.descriptor,async observe(req){
    try{raceRaw=await raceAdapter.observe(req);return raceRaw;}catch(error){raceError=error;throw error;}
  }};
  const raceResponse=await client.observe(scope).then(()=>null,error=>error);
  assert.equal(resizeTriggered,true);
  assert.equal(resizeFailure,undefined);
  assert.equal(raceError?.statusCode,409);
  assert.equal(raceResponse?.status,502);
  const fresh=await client.observe(scope);
  assert.equal(fresh.sampleSequence,1);assert.equal(fresh.delta,null);
  assert.equal(raceRaw.frames[0].width,500);
  console.log(JSON.stringify({passed:true,realChromium:true,boundedWatch:true,fixtureOnly:true,
    measuredWatchSamples:samples.length,watchEmittedKinds:emitted.map(e=>e.kind),quietCoalesced:quiet.coalescedSamples,
    viewport:[800,400],selectedX:[50,220],disabledReported:true,hiddenMeaning:"not_observed",
    sameOriginNavigation:"document_boundary",browserFixtureVisibilityProbe:{before:activeBefore,after:activeAfter},
    windowFlagsSupported:false,watchEventCount:samples.reduce((a,s)=>a+s.eventCount,0),
    realInsideSampleNotificationCount:loaded.events.length,realInsideSampleEventCounts:eventContext.eventSummary.counts,
    eventCoverage:eventContext.eventSummary.coverage,sourceContinuity:eventContext.eventSummary.sourceContinuity,rawPayloadOmitted:true,actualEventThroughTypedHttp:true,
    resizeDuringSample:{adapterStatus:raceError.statusCode,httpStatus:raceResponse.status,freshWidth:raceRaw.frames[0].width,freshSequence:fresh.sampleSequence,realResizeNotifications:resizeNotifications}}));
}finally{
  await watch?.return?.();control?.close();releaseImage();
  if(apiServer)await close(apiServer);
  otherPage?.close();if(otherTarget)await browserCdp?.send("Target.closeTarget",{targetId:otherTarget}).catch(()=>{});
  page?.close();browserCdp?.close();
  if(browser.exitCode===null){const exited=once(browser,"exit");browser.kill("SIGTERM");await exited.catch(()=>{});}
  await close(pageServer);await rm(profile,{recursive:true,force:true});
}
