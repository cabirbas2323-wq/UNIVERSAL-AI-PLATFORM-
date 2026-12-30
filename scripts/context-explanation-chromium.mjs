/** Real local Chromium structural explanation, disposable synthetic page. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
import {StructuralContextSession,explainStructuralTarget} from "../dist/environment/sdk.js";

const executable=process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable&&isAbsolute(executable)&&process.env.UAP_EXPLANATION_FIXTURE==="1","Explicit synthetic fixture and trusted Chromium required.");
const isolated=process.env.UAP_ISOLATED_CHROMIUM==="1";
const version=execFileSync(executable,["--version"],{encoding:"utf8",timeout:5000,maxBuffer:16384}).trim();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function listen(server){await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;}
async function close(server){if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
const reserved=createServer(),debugPort=await listen(reserved);await close(reserved);
const fixture=createServer((req,res)=>{
  if(req.method!=="GET"||req.url!=="/"){res.statusCode=404;return res.end();}
  res.setHeader("Content-Type","text/html; charset=utf-8");res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
  res.setHeader("Cache-Control","no-store");res.end(`<!doctype html><title>PRIVATE-TARGET-FIXTURE</title><style>body{margin:0;overflow:hidden}#edge{position:absolute;left:600px;top:20px;width:45px;height:20px}
    @media (max-width:550px){#disappearing{display:none}}</style><button id="edge">PRIVATE-EDGE</button><input id="disappearing" type="search" aria-label="PRIVATE-SEARCH">`);
});
const origin="http://127.0.0.1:"+await listen(fixture);
const profile=await mkdtemp(join(tmpdir(),"uap-explanation-chromium-"));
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
  const session=new StructuralContextSession(scope);let reads=0;
  async function sample(ids=[]){
    reads++;
    const observation=await adapter.observe({environmentId:scope.environmentId,requestedBy:"fixture-owner",
      includeLabels:false,includePageTitle:false,includeVisualEvidence:false,geometryTargetIds:ids});
    assert.equal(observation.metadata.screenshotsCollected,false);
    return session.accept(observation,ids,ids,ids,32,true);
  }
  const first=await sample();
  const edge=first.elementCatalog.entries.find(e=>e.role==="button")?.elementId;
  const disappearing=first.elementCatalog.entries.find(e=>e.role==="searchbox")?.elementId;
  assert.ok(edge&&disappearing);
  const initial=await sample([edge,disappearing]);
  const initialExplain=explainStructuralTarget(initial,{...scope,elementId:edge},{nowMs:Date.now()});
  assert.equal(initialExplain.status,"current");
  assert.ok(initialExplain.findings.some(f=>f.code==="inside_frame"));
  await resize(500,600);await wait(100);
  const changed=await sample([edge,disappearing]);
  const clipped=explainStructuralTarget(changed,{...scope,elementId:edge},{nowMs:Date.now()});
  const missing=explainStructuralTarget(changed,{...scope,elementId:disappearing},{nowMs:Date.now()});
  assert.deepEqual([clipped.target.width,clipped.target.height],[500,600]);
  assert.ok(clipped.findings.some(f=>f.code==="outside_frame"&&f.grade==="derived"));
  assert.ok(clipped.findings.some(f=>f.code==="viewport_extent_changed"));
  assert.ok(missing.findings.some(f=>f.code==="not_observed"));
  assert.equal(missing.status,"refresh_required");
  assert.ok(clipped.findings.some(f=>f.code==="viewport_change_may_contribute"&&f.grade==="possible"));
  assert.ok(missing.findings.some(f=>f.code==="viewport_change_may_contribute"&&f.grade==="possible"));
  assert.ok(missing.unknown.includes("css_causal_rule")&&missing.unknown.includes("causality"));
  assert.deepEqual(missing.observation,changed.observation);
  assert.doesNotMatch(JSON.stringify([clipped,missing]),/PRIVATE|127\.0\.0\.1|pageOrigin|documentIdentity/);
  assert.equal(reads,3);
  console.log(JSON.stringify({passed:true,realChromium:version,fixtureOnly:true,emulatedViewportNotPhysicalWindow:true,
    initial:[800,600],after:[500,600],clippingDerived:true,mediaHiddenTargetNotObserved:true,
    viewportContributionOnlyPossible:true,cssCauseUnknown:true,exactObservations:reads,rawLabelsExcluded:true}));
}finally{
  socket?.close();
  if(child.exitCode===null){const exited=once(child,"exit");child.kill("SIGTERM");await exited.catch(()=>{});}
  await close(fixture);await rm(profile,{recursive:true,force:true});
}
