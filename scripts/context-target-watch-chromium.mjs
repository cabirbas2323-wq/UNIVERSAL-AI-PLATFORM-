/** Real Chromium target-only demand watch through owner-local HTTP SDK.
 * Disposable empty synthetic page, emulated CSS viewport; no native resize. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import express from "express";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
import {registerStructuralContextRoutes} from "../dist/environment/context-api.js";
import {createStructuralContextClient} from "../dist/environment/context-client.js";
import {PlatformError,NotFoundError} from "../dist/platform/models.js";

const executable=process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable&&isAbsolute(executable)&&process.env.UAP_TARGET_WATCH_FIXTURE==="1","Explicit synthetic fixture and trusted Chromium required.");
const isolated=process.env.UAP_ISOLATED_CHROMIUM==="1";
const version=execFileSync(executable,["--version"],{encoding:"utf8",timeout:5000,maxBuffer:16384}).trim();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function listen(server){await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;}
async function close(server){if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
const reserved=createServer(),debugPort=await listen(reserved);await close(reserved);
const fixture=createServer((req,res)=>{
  if(req.method!=="GET"||req.url!=="/"){res.statusCode=404;return res.end();}
  res.setHeader("Content-Type","text/html; charset=utf-8");res.setHeader("Content-Security-Policy","default-src 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader("Cache-Control","no-store");res.end("<!doctype html><title>PRIVATE-TARGET-FIXTURE</title><body></body>");
});
const origin="http://127.0.0.1:"+await listen(fixture);
const profile=await mkdtemp(join(tmpdir(),"uap-target-watch-chromium-"));
const child=spawn(executable,["--headless=new",...(isolated?["--no-sandbox"]:[]),"--disable-gpu","--no-first-run",
  "--disable-background-networking","--disable-sync","--disable-component-update","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  "--remote-debugging-address=127.0.0.1",`--remote-debugging-port=${debugPort}`,`--user-data-dir=${profile}`,origin+"/"],{stdio:"ignore"});
const cdpRoot="http://127.0.0.1:"+debugPort;
let socket,server,control,watcher;
try{
  let available=false;
  for(let i=0;i<80&&!available;i++){try{available=(await fetch(cdpRoot+"/json/version")).ok;}catch{}if(!available)await wait(100);}
  assert.ok(available);
  const adapter=new ChromiumCdpBrowserAdapter({endpoint:cdpRoot});
  let target;
  for(let i=0;i<80&&!target;i++){try{target=(await adapter.listTargets()).find(t=>t.pageOrigin===origin);}catch{}if(!target)await wait(100);}
  assert.ok(target);assert.match(target.environmentId,/^[A-Za-z0-9_-]+$/);
  socket=new WebSocket("ws://127.0.0.1:"+debugPort+"/devtools/page/"+target.environmentId);
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error("Fixture CDP timeout")),5000);
    socket.addEventListener("open",()=>{clearTimeout(timeout);resolve();},{once:true});
    socket.addEventListener("error",()=>{clearTimeout(timeout);reject(Error("Fixture CDP socket failed"));},{once:true});
  });
  let serial=0;
  function command(method,params){
    const id=++serial;
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timeout);socket.removeEventListener("message",receive);};
      const receive=event=>{const message=JSON.parse(event.data);if(message.id!==id)return;cleanup();message.error?reject(Error("Fixture CDP command failed: "+method)):resolve(message.result);};
      const timeout=setTimeout(()=>{cleanup();reject(Error("Fixture CDP command timeout"));},5000);
      socket.addEventListener("message",receive);socket.send(JSON.stringify({id,method,params}));
    });
  }
  const resize=(width,height)=>command("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
  await resize(800,600);await wait(100);
  const scope={adapterId:adapter.descriptor.adapterId,environmentId:target.environmentId};
  let reads=0;
  const counted={descriptor:adapter.descriptor,async observe(req){
    assert.deepEqual(req.geometryTargetIds,[]);assert.equal(req.includeVisualEvidence,false);assert.equal(req.includeLabels,false);assert.equal(req.includePageTitle,false);
    reads++;
    const observation=await adapter.observe(req);
    assert.equal(observation.elements.length,0);return observation;
  }};
  const app=express();app.use(express.json());
  control=registerStructuralContextRoutes(app,{
    authorizeOwner(req){if(req.header("x-actor-user-id")!=="fixture-owner")throw new PlatformError("Owner required",403);return "fixture-owner";},
    resolveAdapter(id){if(id!==scope.adapterId)throw new NotFoundError("Unknown adapter");return counted;},
  });
  app.use((error,_req,res,_next)=>res.status(error instanceof PlatformError?error.statusCode:400).json({error:"Fixture call failed"}));
  server=createServer(app);const api="http://127.0.0.1:"+await listen(server);
  const client=createStructuralContextClient({origin:api,auth:{kind:"development",actorId:"fixture-owner"}});
  const guest=createStructuralContextClient({origin:api,auth:{kind:"development",actorId:"guest"}});
  await assert.rejects(guest.observe({...scope,includeTargetState:true,deltaElementIds:[]}),{code:"http_error",status:403});
  assert.equal(reads,0);
  const prior=await client.observe({...scope,deltaElementIds:[]});assert.equal(prior.targetState,undefined);assert.equal(reads,1);
  await client.reset(scope);
  const options={elementIds:[],includeTargetState:true,minIntervalMs:250,maxIntervalMs:250,maxSamples:4,maxDurationMs:10000};
  watcher=client.watch(scope,options);assert.equal(reads,1);
  const first=(await watcher.next()).value;assert.equal(first.kind,"initial");
  const firstState=first.context.targetState;
  assert.equal(firstState.kind,"browser_visual_viewport");
  assert.deepEqual([firstState.width,firstState.height],[800,600]);assert.equal(firstState.unit,"css_pixel");
  assert.equal(firstState.observation.observationId,first.context.observation.observationId);
  await wait(350);assert.equal(reads,2); // no demand => no extra request
  // Fixture owns this emulated viewport; no native window or arbitrary control.
  await resize(900,700);await wait(50);
  const change=(await watcher.next()).value;assert.equal(change.kind,"update");
  assert.ok(change.reasons.includes("target_state_changed"));assert.deepEqual([change.context.targetState.width,change.context.targetState.height],[900,700]);
  assert.equal(change.context.delta.changes.length,0);assert.deepEqual(change.context.diagnoses,[]);assert.equal(change.context.geometry,undefined);
  const quiet=(await watcher.next()).value;assert.equal(quiet.kind,"checkpoint");assert.equal(quiet.coalescedSamples,1);assert.equal(reads,5);
  assert.equal((await watcher.next()).done,true);
  assert.doesNotMatch(JSON.stringify([first,change,quiet]),/PRIVATE-TARGET-FIXTURE|"pageOrigin":|"documentIdentity":|127\.0\.0\.1/);
  await client.reset(scope);watcher=client.watch(scope,{...options,maxSamples:2});
  assert.equal((await watcher.next()).value.kind,"initial");
  await command("Page.reload",{});await wait(100);
  const refreshed=(await watcher.next()).value;assert.equal(refreshed.kind,"refresh");assert.equal(refreshed.reason,"document_boundary");
  assert.equal((await watcher.next()).done,true);assert.equal(reads,7);
  console.log(JSON.stringify({passed:true,realChromium:version,fixtureOnly:true,isolatedDisposableOptIn:isolated,
    emulatedViewportNotPhysicalWindow:true,before:[800,600],after:[900,700],emptyElementList:true,ownerLocalHttp:true,
    targetOnlyWatch:true,unauthorizedDeniedBeforeRead:true,noReadWithoutDemand:true,quietCoalesced:true,reloadBoundaryRefresh:true,exactObservations:reads,rawLabelsExcluded:true}));
}finally{
  await watcher?.return();control?.close();await close(server);socket?.close();
  if(child.exitCode===null){const exited=once(child,"exit");child.kill("SIGTERM");await exited.catch(()=>{});}
  await close(fixture);await rm(profile,{recursive:true,force:true});
}
