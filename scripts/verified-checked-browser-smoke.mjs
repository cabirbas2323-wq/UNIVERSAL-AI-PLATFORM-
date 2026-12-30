/** Optional local acceptance: real CDP readback and real mouse input for a
 * single fixed checkbox on our own disposable synthetic page. No arbitrary
 * action API, caller selectors, actual user profile, or external account. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
import {runVerifiedStructuralAction, structuralActionResourceId, STRUCTURAL_ACTION_RESOURCE_TYPE} from "../dist/environment/verified-action-runner.js";
import {InMemoryPlatformStore} from "../dist/platform/store.js";
import {ActionPolicy,ActionStatus,PrincipalType,PermissionEffect} from "../dist/platform/security.js";

const executable=process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable&&isAbsolute(executable)&&process.env.UAP_CHECKED_FIXTURE==="1","Explicit synthetic fixture and trusted Chromium executable required.");
const isolated=process.env.UAP_ISOLATED_CHROMIUM==="1";
const version=execFileSync(executable,["--version"],{encoding:"utf8",timeout:5000,maxBuffer:16384}).trim();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function listen(server){await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;}
async function close(server){if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
const reserved=createServer(),debugPort=await listen(reserved);await close(reserved);
const fixtureServer=createServer((req,res)=>{
  if(req.method!=="GET"||req.url!=="/"){res.statusCode=404;return res.end();}
  res.setHeader("Content-Type","text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
  res.setHeader("Cache-Control","no-store");
  res.end('<!doctype html><title>PRIVATE-CHECK-FIXTURE</title><style>body{margin:0}input{position:absolute;box-sizing:border-box;margin:0;left:80px;top:80px;width:40px;height:40px}</style><input type="checkbox" aria-label="PRIVATE-CHECK-LABEL" value="PRIVATE-CHECK-VALUE">');
});
const origin="http://127.0.0.1:"+await listen(fixtureServer);
const profile=await mkdtemp(join(tmpdir(),"uap-checked-chromium-"));
const child=spawn(executable,["--headless=new",...(isolated?["--no-sandbox"]:[]),"--disable-gpu","--no-first-run",
  "--disable-background-networking","--disable-sync","--disable-component-update",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  "--remote-debugging-address=127.0.0.1",`--remote-debugging-port=${debugPort}`,`--user-data-dir=${profile}`,origin+"/"],{stdio:"ignore"});
const cdpRoot="http://127.0.0.1:"+debugPort;
let socket;
try {
  let available=false;
  for(let i=0;i<80&&!available;i++){try{available=(await fetch(cdpRoot+"/json/version")).ok;}catch{}if(!available)await wait(100);}
  assert.ok(available);
  const cdp=new ChromiumCdpBrowserAdapter({endpoint:cdpRoot});
  let target;
  for(let i=0;i<80&&!target;i++){try{target=(await cdp.listTargets()).find(t=>t.pageOrigin===origin);}catch{}if(!target)await wait(100);}
  assert.ok(target);assert.match(target.environmentId,/^[A-Za-z0-9_-]+$/);
  const {environmentId}=target;
  socket=new WebSocket("ws://127.0.0.1:"+debugPort+"/devtools/page/"+environmentId);
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error("Fixture socket timeout")),5000);
    socket.addEventListener("open",()=>{clearTimeout(timeout);resolve();},{once:true});
    socket.addEventListener("error",()=>{clearTimeout(timeout);reject(Error("Fixture socket failed"));},{once:true});
  });
  let serial=0;
  function command(method,params){
    const id=++serial;
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timeout);socket.removeEventListener("message",receive);};
      const receive=event=>{const message=JSON.parse(event.data);if(message.id!==id)return;cleanup();message.error?reject(Error("Fixture CDP failed: "+method)):resolve(message.result);};
      const timeout=setTimeout(()=>{cleanup();reject(Error("Fixture CDP timeout"));},5000);
      socket.addEventListener("message",receive);socket.send(JSON.stringify({id,method,params}));
    });
  }
  await command("Emulation.setDeviceMetricsOverride",{width:800,height:600,deviceScaleFactor:1,mobile:false});
  const actor="fixture-owner";
  const request={environmentId,requestedBy:actor,includeLabels:false,includePageTitle:false,includeVisualEvidence:false};
  async function observe(req) {
    assert.deepEqual(req,req.geometryTargetIds===undefined?request:{...request,geometryTargetIds:[]});
    await wait(5);const observation=await cdp.observe(req);await wait(5);
    assert.equal(observation.metadata.screenshotsCollected,false);assert.equal(observation.metadata.labelsIncluded,false);
    assert.doesNotMatch(JSON.stringify(observation),/PRIVATE-CHECK-/);return observation;
  }
  let initial;
  for(let i=0;i<20&&!initial;i++){
    try{const sample=await observe(request);if(sample.elements.length===1&&sample.elements[0].role==="checkbox")initial=sample;}catch{}
    if(!initial)await wait(100);
  }
  assert.ok(initial);const box=initial.elements[0];
  assert.equal(box.attributes.checked,"false");
  assert.deepEqual(box.bounds,{x:80,y:80,width:40,height:40});
  const expected={kind:"browser_checked",elementId:box.elementId,expected:true};
  const store=new InMemoryPlatformStore(),workspace=store.createWorkspace("Synthetic check",actor),
    room=store.createRoom(workspace.workspaceId,actor,"Synthetic fixture"),policy=new ActionPolicy(store);
  const input={roomId:room.roomId,actorUserId:actor,principalType:PrincipalType.USER,principalId:actor,adapterId:cdp.descriptor.adapterId,environmentId,
    operation:"fixture.check",idempotencyKey:"check",expectation:expected};
  const observations=[];let dispatches=0,clicks=0,revoke=false,grantId;
  const adapter={adapterId:cdp.descriptor.adapterId,async observe(req,signal){assert.equal(signal.aborted,false);assert.deepEqual(req.geometryTargetIds,[]);const sample=await observe(req);assert.equal(sample.elements[0].bounds,null);observations.push(sample);return sample;},async dispatch(target,signal){
    assert.equal(signal.aborted,false);assert.equal(target.operation,"fixture.check");assert.equal(target.expectation.elementId,box.elementId);
    dispatches++;
    // Fixed real input exclusively on our own disposable synthetic checkbox.
    // No selectors, DOM mutation, script evaluation or externally supplied coordinates.
    assert.ok((await cdp.listTargets()).some(t=>t.environmentId===environmentId&&t.pageOrigin===origin));
    await command("Input.dispatchMouseEvent",{type:"mousePressed",x:100,y:100,button:"left",clickCount:1});
    await command("Input.dispatchMouseEvent",{type:"mouseReleased",x:100,y:100,button:"left",clickCount:1});
    clicks++;await wait(20);
    if(revoke)policy.revokeActionPermission(grantId,actor);
  }};
  const run=async(overrides={})=>runVerifiedStructuralAction(policy,adapter,{...input,...overrides});
  const grant=(expectation)=>policy.grantActionPermission({...input,expectation,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,
    resourceId:structuralActionResourceId({...input,expectation}),effect:PermissionEffect.ALLOW}).grantId;
  assert.equal((await run({idempotencyKey:"denied"})).action.status,ActionStatus.DENIED);
  assert.equal(observations.length,0);assert.equal(clicks,0);
  grant(expected);
  const wrong={...expected,expected:false};
  assert.equal((await run({idempotencyKey:"wrong-grant",expectation:wrong})).action.status,ActionStatus.DENIED);
  assert.equal(observations.length,0);assert.equal(clicks,0);
  const result=await run();
  assert.equal(result.action.status,ActionStatus.SUCCEEDED);
  assert.match(result.action.evidenceRef,/^structural:v1:sha256:[a-f0-9]{64}$/);
  assert.equal(observations[0].elements[0].attributes.checked,"false");assert.equal(observations[1].elements[0].attributes.checked,"true");
  assert.equal((await run()).replayed,true);
  assert.equal((await run({idempotencyKey:"already"})).action.status,ActionStatus.CANCELLED);
  assert.equal(clicks,1);assert.equal(observations.length,3);
  grantId=grant(wrong);revoke=true;
  const revoked=await run({idempotencyKey:"revoke",expectation:wrong});
  assert.equal(revoked.action.status,ActionStatus.UNVERIFIED);assert.equal(revoked.action.evidenceRef,null);
  assert.equal(clicks,2);assert.equal(dispatches,2);assert.equal(observations.length,4);
  const final=await observe(request);assert.equal(final.elements[0].attributes.checked,"false");
  assert.doesNotMatch(JSON.stringify(policy.exportSnapshot()),/PRIVATE-CHECK-|pageOrigin|documentIdentity|127\.0\.0\.1/);
  console.log(JSON.stringify({passed:true,realChromium:version,fixtureOnly:true,isolatedDisposableOptIn:isolated,
    realMouseClicks:clicks,checkedTransition:["false","true"],deniedBeforeObservation:true,wrongGrantDenied:true,
    replayNoDispatch:true,alreadySatisfiedCancelled:true,revocationSuppressedEvidence:true,privateDataExcluded:true,geometryBoxReadsNotRequested:true}));
} finally {
  socket?.close();
  if(child.exitCode===null){const exited=once(child,"exit");child.kill("SIGTERM");await exited.catch(()=>{});}
  await close(fixtureServer);await rm(profile,{recursive:true,force:true});
}
