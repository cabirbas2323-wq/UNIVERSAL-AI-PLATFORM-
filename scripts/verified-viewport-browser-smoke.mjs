/** Real local Chromium visual viewport SIZE readback in an empty, disposable
 * synthetic page. Emulated viewport, not a physical OS-window resize. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
import {projectBrowserViewportSize,verifyBrowserViewportSize} from "../dist/environment/browser-viewport-verification.js";

const executable=process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable&&isAbsolute(executable)&&process.env.UAP_VIEWPORT_SIZE_FIXTURE==="1","Explicit local fixture and trusted Chromium required.");
const isolated=process.env.UAP_ISOLATED_CHROMIUM==="1";
const version=execFileSync(executable,["--version"],{encoding:"utf8",timeout:5000,maxBuffer:16384}).trim();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function listen(server){await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;}
async function close(server){if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
const reserved=createServer(),debugPort=await listen(reserved);await close(reserved);
const fixtureServer=createServer((req,res)=>{
  if(req.method!=="GET"||req.url!=="/"){res.statusCode=404;return res.end();}
  res.setHeader("Content-Type","text/html; charset=utf-8");res.setHeader("Content-Security-Policy","default-src 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader("Cache-Control","no-store");res.end("<!doctype html><title>PRIVATE-VIEWPORT-FIXTURE</title><body></body>");
});
const origin="http://127.0.0.1:"+await listen(fixtureServer);
const profile=await mkdtemp(join(tmpdir(),"uap-viewport-check-chromium-"));
const child=spawn(executable,["--headless=new",...(isolated?["--no-sandbox"]:[]),"--disable-gpu","--no-first-run",
  "--disable-background-networking","--disable-sync","--disable-component-update","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  "--remote-debugging-address=127.0.0.1",`--remote-debugging-port=${debugPort}`,`--user-data-dir=${profile}`,origin+"/"],{stdio:"ignore"});
const cdpRoot="http://127.0.0.1:"+debugPort;
let socket;
try{
  let available=false;
  for(let i=0;i<80&&!available;i++){try{available=(await fetch(cdpRoot+"/json/version")).ok;}catch{}if(!available)await wait(100);}
  assert.ok(available);
  const adapter=new ChromiumCdpBrowserAdapter({endpoint:cdpRoot});
  let target;
  for(let i=0;i<80&&!target;i++){try{target=(await adapter.listTargets()).find(t=>t.pageOrigin===origin);}catch{}if(!target)await wait(100);}
  assert.ok(target);assert.match(target.environmentId,/^[A-Za-z0-9_-]+$/);
  const request={environmentId:target.environmentId,requestedBy:"fixture-owner",includeLabels:false,includePageTitle:false,includeVisualEvidence:false,geometryTargetIds:[]};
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
  let reads=0;
  async function observe(){
    await wait(5);const sample=await adapter.observe(request);await wait(5);reads++;
    assert.equal(sample.elements.length,0);assert.equal(sample.metadata.screenshotsCollected,false);assert.equal(sample.metadata.labelsIncluded,false);
    assert.doesNotMatch(JSON.stringify(sample),/PRIVATE-VIEWPORT-FIXTURE/);return sample;
  }
  const initialSize={width:800,height:600},expected={width:900,height:700};
  const resize=async size=>command("Emulation.setDeviceMetricsOverride",{...size,deviceScaleFactor:1,mobile:false});
  // Fixed fixture-owned emulation only; never native OS/real user's window.
  await resize(initialSize);
  let before;
  for(let i=0;i<20&&!before;i++){
    try{const sample=await observe(),view=projectBrowserViewportSize(sample);if(view?.width===800&&view?.height===600)before=sample;}catch{}
    if(!before)await wait(100);
  }
  assert.ok(before);
  let startedAtMs=Date.now();
  await resize(expected);await wait(20);let completedAtMs=Date.now();await wait(10);
  const after=await observe(),span={actionId:"fixture-emulated-resize",startedAtMs,completedAtMs,verifiedAtMs:Date.now()};
  const projectedBefore=projectBrowserViewportSize(before),projectedAfter=projectBrowserViewportSize(after);
  assert.deepEqual([projectedBefore.width,projectedBefore.height],[800,600]);
  assert.deepEqual([projectedAfter.width,projectedAfter.height],[900,700]);
  assert.equal(projectedBefore.visualScale,projectedAfter.visualScale);
  const result=verifyBrowserViewportSize(before,after,expected,span);
  assert.equal(result.status,"succeeded");assert.match(result.evidenceRef,/^structural:v1:sha256:[a-f0-9]{64}$/);
  assert.equal(verifyBrowserViewportSize(before,after,{width:901,height:700},span).status,"failed");
  // Actual second observation after fixed same-size command: no transition.
  startedAtMs=Date.now();await resize(expected);await wait(20);completedAtMs=Date.now();await wait(10);
  const same=await observe();
  assert.deepEqual(verifyBrowserViewportSize(after,same,expected,{actionId:"fixture-no-change",startedAtMs,completedAtMs,verifiedAtMs:Date.now()}),
    {status:"unverified",reason:"already_satisfied",evidenceRef:null});
  // Same-origin fixture reload must not verify target dimensions across documents.
  startedAtMs=Date.now();await command("Page.reload",{});await wait(40);completedAtMs=Date.now();await wait(10);
  let reloaded;
  for(let i=0;i<20&&!reloaded;i++){try{const sample=await observe();if(sample.metadata.documentIdentity!==same.metadata.documentIdentity)reloaded=sample;}catch{}if(!reloaded)await wait(100);}
  assert.ok(reloaded);
  assert.deepEqual(verifyBrowserViewportSize(same,reloaded,expected,{actionId:"fixture-reload",startedAtMs,completedAtMs,verifiedAtMs:Date.now()}),
    {status:"unverified",reason:"document_changed_or_unknown",evidenceRef:null});
  assert.doesNotMatch(JSON.stringify([result,projectedBefore,projectedAfter]),/PRIVATE-|pageOrigin|documentIdentity|https?:/);
  console.log(JSON.stringify({passed:true,realChromium:version,fixtureOnly:true,isolatedDisposableOptIn:isolated,
    emulatedViewportNotPhysicalWindow:true,before:[800,600],after:[900,700],sameScale:projectedBefore.visualScale,
    emptyElementList:true,wrongSizeFailed:true,alreadySatisfiedUnverified:true,reloadBoundaryRejected:true,reads,rawLabelsExcluded:true}));
}finally{
  socket?.close();
  if(child.exitCode===null){const exited=once(child,"exit");child.kill("SIGTERM");await exited.catch(()=>{});}
  await close(fixtureServer);await rm(profile,{recursive:true,force:true});
}
