/** Real Chromium AX selected-control reads and demand watch through local
 * owner-only Context HTTP. Fixed own synthetic page and one real mouse click;
 * no general executor, caller selectors, external account or private values. */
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
assert.ok(executable&&isAbsolute(executable)&&process.env.UAP_CONTROL_STATE_FIXTURE==="1","Explicit synthetic fixture and trusted Chromium required.");
const isolated=process.env.UAP_ISOLATED_CHROMIUM==="1";
const version=execFileSync(executable,["--version"],{encoding:"utf8",timeout:5000,maxBuffer:16384}).trim();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function listen(server){await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;}
async function close(server){if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
const reserved=createServer(),debugPort=await listen(reserved);await close(reserved);
const fixture=createServer((req,res)=>{
  if(req.method!=="GET"||req.url!=="/"){res.statusCode=404;return res.end();}
  res.setHeader("Content-Type","text/html; charset=utf-8");res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
  res.setHeader("Cache-Control","no-store");
  res.end(`<!doctype html><title>PRIVATE-CONTROL-FIXTURE</title><style>body{margin:0}
    #cb,#radio,#switch,#mixed,#plain,#text{position:absolute;box-sizing:border-box;margin:0;top:80px;width:40px;height:40px}
    #cb{left:80px}#radio{left:160px}#switch{left:240px}#mixed{left:320px}#plain{left:400px}#text{left:480px;width:150px}</style>
    <input id="cb" type="checkbox" value="PRIVATE-CB-VALUE" aria-label="PRIVATE-CB">
    <input id="radio" type="radio" checked value="PRIVATE-RADIO-VALUE" aria-label="PRIVATE-RADIO">
    <button id="switch" role="switch" aria-checked="false" aria-label="PRIVATE-SWITCH"></button>
    <div id="mixed" role="checkbox" aria-checked="mixed" tabindex="0" aria-label="PRIVATE-MIXED"></div>
    <button id="plain" aria-label="PRIVATE-PLAIN"></button><input id="text" type="text" value="PRIVATE-TEXT" aria-label="PRIVATE-TEXT-LABEL">`);
});
const origin="http://127.0.0.1:"+await listen(fixture);
const profile=await mkdtemp(join(tmpdir(),"uap-control-state-chromium-"));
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
  await command("Emulation.setDeviceMetricsOverride",{width:800,height:600,deviceScaleFactor:1,mobile:false});await wait(100);
  const scope={adapterId:adapter.descriptor.adapterId,environmentId:target.environmentId};
  const calls=[];
  const counted={descriptor:adapter.descriptor,async observe(req){
    calls.push(req);assert.equal(req.includeVisualEvidence,false);assert.equal(req.includeLabels,false);assert.equal(req.includePageTitle,false);
    const sample=await adapter.observe(req);assert.equal(sample.metadata.formValuesCollected,false);assert.equal(sample.metadata.screenshotsCollected,false);
    return sample;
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
  const missing="cdp:"+"0".repeat(64);
  await assert.rejects(guest.observe({...scope,deltaElementIds:[],controlStateElementIds:[missing]}),{code:"http_error",status:403});assert.equal(calls.length,0);
  const catalog=await client.observe({...scope,deltaElementIds:[],elementCatalogLimit:32});
  assert.equal(catalog.controlStates,undefined);
  assert.equal(catalog.elementCatalog.observedCount,6);
  const selection=[...catalog.elementCatalog.entries.map(item=>item.elementId),missing];
  assert.equal(selection.length,7);
  const initial=await client.observe({...scope,deltaElementIds:[],controlStateElementIds:selection});
  assert.deepEqual(initial.controlStates.observation,initial.observation);
  const records=initial.controlStates.entries;
  const unchecked=records.find(r=>r.role==="checkbox"&&r.checked===false);
  assert.ok(unchecked);assert.ok(records.some(r=>r.role==="checkbox"&&r.checked==="mixed"));
  assert.ok(records.some(r=>r.role==="radio"&&r.checked===true));assert.ok(records.some(r=>r.role==="switch"&&r.checked===false));
  assert.equal(records.filter(r=>r.presence==="observed"&&r.role===null&&r.checked===null).length,2);
  assert.deepEqual(records.at(-1),{elementId:missing,presence:"not_observed",role:null,checked:null});
  assert.deepEqual(calls.map(c=>c.geometryTargetIds),[[],[]]); // state reads did not request element box geometry
  await client.reset(scope);
  watcher=client.watch(scope,{elementIds:[unchecked.elementId],includeControlStates:true,minIntervalMs:250,maxIntervalMs:250,maxSamples:3,maxDurationMs:10000});
  assert.equal(calls.length,2);
  const first=(await watcher.next()).value;assert.equal(first.kind,"initial");
  assert.equal(first.context.controlStates.entries[0].checked,false);
  assert.deepEqual(calls[2].geometryTargetIds,[unchecked.elementId]); // only watch's existing selected geometry
  await wait(350);assert.equal(calls.length,3);
  // Real input on the fixed, own synthetic checkbox at known fixture coords.
  // No generalized selector/script/click API is being added to UAP.
  await command("Input.dispatchMouseEvent",{type:"mousePressed",x:100,y:100,button:"left",clickCount:1});
  await command("Input.dispatchMouseEvent",{type:"mouseReleased",x:100,y:100,button:"left",clickCount:1});await wait(30);
  const changed=(await watcher.next()).value;assert.equal(changed.kind,"update");
  assert.ok(changed.reasons.includes("control_state_changed"));assert.equal(changed.context.controlStates.entries[0].checked,true);
  assert.equal(changed.context.delta.changes.length,0);
  const last=(await watcher.next()).value;
  if(last.kind==="update")assert.ok(!last.reasons.includes("control_state_changed"));
  else assert.equal(last.kind,"checkpoint");
  assert.equal(calls.length,5);assert.equal((await watcher.next()).done,true);
  assert.doesNotMatch(JSON.stringify([catalog,initial,first,changed,last]),/PRIVATE-|"attributes":|"pageOrigin":|"documentIdentity":|127\.0\.0\.1/);
  console.log(JSON.stringify({passed:true,realChromium:version,fixtureOnly:true,isolatedDisposableOptIn:isolated,ownerLocalHttp:true,
    observedControls:6,checkboxTransition:[false,true],mixedCheckbox:true,radioChecked:true,switchUnchecked:true,unsupportedRolesUnknown:true,
    missingIdUnknown:true,oneRealFixtureMouseClick:true,controlStateWatch:true,noReadWithoutDemand:true,unauthorizedDeniedBeforeRead:true,
    noGeometryForStandaloneRead:true,quietNoFalseControlChange:true,exactObservations:calls.length,rawLabelsAndValuesExcluded:true}));
}finally{
  await watcher?.return();control?.close();await close(server);socket?.close();
  if(child.exitCode===null){const exited=once(child,"exit");child.kill("SIGTERM");await exited.catch(()=>{});}
  await close(fixture);await rm(profile,{recursive:true,force:true});
}
