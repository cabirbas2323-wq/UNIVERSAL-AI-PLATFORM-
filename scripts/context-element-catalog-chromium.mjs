/** Real Chromium + owner-only loopback structural context. Disposable
 * synthetic page; no real account, external site, screenshot or action. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import express from "express";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
import {registerStructuralContextRoutes} from "../dist/environment/context-api.js";
import {createStructuralContextClient} from "../dist/environment/context-client.js";
import {PlatformError,NotFoundError} from "../dist/platform/models.js";

const executable=process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable?.startsWith("/")&&process.env.UAP_ELEMENT_CATALOG_FIXTURE==="1",
  "Explicit local synthetic fixture opt-in and trusted Chromium executable required.");
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function listen(server){await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;}
async function close(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
const reserved=createServer(),debugPort=await listen(reserved);await close(reserved);
const fixtureServer=createServer((req,res)=>{
 if(req.url!=="/"){res.statusCode=404;return res.end();}
 res.setHeader("Content-Type","text/html; charset=utf-8");
 res.end(`<!DOCTYPE html><title>PRIVATE-SYNTHETIC-TITLE</title>
 <style>body{margin:0}button,input{position:absolute;top:40px;box-sizing:border-box;width:120px;height:32px}#one{left:40px}#two{left:210px}#three{left:390px}</style>
 <button id="one">PRIVATE-SYNTHETIC-BUTTON</button>
 <button id="two" disabled>PRIVATE-SYNTHETIC-DISABLED</button>
 <input id="three" aria-label="PRIVATE-SYNTHETIC-INPUT" value="PRIVATE-SYNTHETIC-VALUE">`);
});
const fixtureOrigin="http://127.0.0.1:"+await listen(fixtureServer);
const profile=await mkdtemp(join(tmpdir(),"uap-catalog-chromium-"));
const browser=spawn(executable,["--headless=new",...(process.env.UAP_ISOLATED_CHROMIUM==="1"?["--no-sandbox"]:[]),
 "--disable-gpu","--no-first-run","--disable-background-networking","--disable-sync","--disable-component-update",
 "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
 "--remote-debugging-address=127.0.0.1",`--remote-debugging-port=${debugPort}`,`--user-data-dir=${profile}`,fixtureOrigin+"/"],{stdio:"ignore"});
let apiServer,control,socket;
const cdpRoot="http://127.0.0.1:"+debugPort;
try{
 let version;
 for(let i=0;i<80&&!version;i++){
  try{const res=await fetch(cdpRoot+"/json/version");if(res.ok)version=await res.json();}catch{}
  if(!version)await wait(100);
 }
 assert.ok(version,"Own disposable Chromium debug endpoint");
 const adapter=new ChromiumCdpBrowserAdapter({endpoint:cdpRoot});
 let target;
 for(let i=0;i<80&&!target;i++){
  try{target=(await adapter.listTargets()).find(t=>t.pageOrigin===fixtureOrigin);}catch{}
  if(!target)await wait(100);
 }
 assert.ok(target);
 assert.match(target.environmentId,/^[A-Za-z0-9_-]+$/);
 socket=new WebSocket("ws://127.0.0.1:"+debugPort+"/devtools/page/"+target.environmentId);
 await new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>reject(Error("Fixture CDP socket timeout")),5000);
  socket.addEventListener("open",()=>{clearTimeout(timeout);resolve();},{once:true});
  socket.addEventListener("error",()=>{clearTimeout(timeout);reject(Error("Fixture CDP socket failed"));},{once:true});
 });
 let serial=0;
 function cdp(method,params={}){
  const id=++serial;
  return new Promise((resolve,reject)=>{
   const cleanup=()=>{clearTimeout(timeout);socket.removeEventListener("message",receive);};
   const receive=event=>{const result=JSON.parse(event.data);if(result.id!==id)return;cleanup();result.error?reject(Error("Fixture CDP command failed: "+method)):resolve(result.result);};
   const timeout=setTimeout(()=>{cleanup();reject(Error("Fixture CDP command timeout: "+method));},5000);
   socket.addEventListener("message",receive);socket.send(JSON.stringify({id,method,params}));
  });
 }
 async function evaluate(expression){
  const result=await cdp("Runtime.evaluate",{expression,returnByValue:true});
  assert.ok(!result?.exceptionDetails);return result.result.value;
 }
 let ready=false;
 for(let i=0;i<40&&!ready;i++){ready=await evaluate('document.readyState==="complete"');if(!ready)await wait(100);}
 assert.ok(ready);
 await cdp("Emulation.setDeviceMetricsOverride",{width:800,height:600,deviceScaleFactor:1,mobile:false});

 const app=express();app.use(express.json());
 const calls=[];
 const counted={descriptor:adapter.descriptor,async observe(req){calls.push(req);return adapter.observe(req);}};
 function owner(req){if(req.header("x-actor-user-id")!=="fixture-owner")throw new PlatformError("Owner required",403);return "fixture-owner";}
 app.get("/api/browser/targets",async(req,res)=>{owner(req);res.json({targets:await adapter.listTargets()});});
 control=registerStructuralContextRoutes(app,{authorizeOwner:owner,resolveAdapter(id){
  if(id!==adapter.descriptor.adapterId)throw new NotFoundError("Unknown adapter");return counted;
 }});
 app.use((error,_req,res,_next)=>res.status(error instanceof PlatformError?error.statusCode:500).json({error:"Fixture request failed"}));
 apiServer=createServer(app);
 const apiOrigin="http://127.0.0.1:"+await listen(apiServer);
 const client=createStructuralContextClient({origin:apiOrigin,auth:{kind:"development",actorId:"fixture-owner"}});
 const guest=createStructuralContextClient({origin:apiOrigin,auth:{kind:"development",actorId:"fixture-outsider"}});
 const selection=(await client.listLocalTargets("chromium-cdp-browser")).find(item=>item.pageOrigin===fixtureOrigin);
 assert.ok(selection);
 const scope={adapterId:selection.adapterId,environmentId:selection.environmentId};
 assert.equal(calls.length,0);
 await assert.rejects(guest.observe({...scope,elementCatalogLimit:3}),{code:"http_error",status:403});
 assert.equal(calls.length,0);
 const first=await client.observe({...scope,elementCatalogLimit:2,deltaElementIds:[]});
 assert.equal(first.delta,null);
 assert.equal(first.elementCatalog.observedCount,3);
 assert.equal(first.elementCatalog.entries.length,2);
 assert.equal(first.elementCatalog.outputTruncated,true);
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0].geometryTargetIds,[]);
 assert.doesNotMatch(JSON.stringify(first),/PRIVATE-SYNTHETIC|http:\/\/|bounds|viewport|elementAttributes/);
 const all=await client.observe({...scope,elementCatalogLimit:3,deltaElementIds:[]});
 assert.equal(all.elementCatalog.entries.length,3);
 assert.equal(all.elementCatalog.outputTruncated,false);
 assert.equal(all.elementCatalog.entries.filter(item=>item.role==="button").length,2);
 assert.equal(all.elementCatalog.entries.filter(item=>item.role==="textbox").length,1);
 const disabledEntry=all.elementCatalog.entries.find(item=>item.role==="button"&&item.enabled===false);
 assert.ok(disabledEntry);assert.doesNotMatch(JSON.stringify(all),/PRIVATE-SYNTHETIC/);
 assert.equal(calls.length,2);

 const selectionIds=all.elementCatalog.entries.filter(item=>item.role==="button").map(item=>item.elementId);
 const detailed=await client.observe({...scope,diagnoseElementIds:selectionIds,geometryElementIds:selectionIds,deltaElementIds:selectionIds});
 assert.equal(detailed.elementCatalog,undefined);assert.equal(calls.length,3);
 const movedElement=detailed.geometry.find(item=>item.local2D?.bounds.x===40);
 assert.ok(movedElement&&movedElement.elementId!==disabledEntry.elementId);
 assert.deepEqual(detailed.geometry.find(item=>item.elementId===disabledEntry.elementId).local2D.bounds,{x:210,y:40,width:120,height:32});
 assert.ok(detailed.diagnoses.find(item=>item.elementId===disabledEntry.elementId).findings.some(item=>item.code==="enabled_reported_false"));
 // Only test setup mutates the synthetic fixture through CDP. The observer
 // never evaluates page JS and the SDK never performs an action.
 await evaluate('document.getElementById("one").style.left="90px"');
 const changed=await client.observe({...scope,geometryElementIds:[movedElement.elementId],deltaElementIds:[movedElement.elementId]});
 assert.equal(changed.geometry[0].local2D.bounds.x,90);
 assert.ok(changed.delta.changes.some(item=>item.id===movedElement.elementId&&item.fields.includes("bounds")));
 assert.doesNotMatch(JSON.stringify([detailed,changed]),/PRIVATE-SYNTHETIC/);
 assert.equal(calls.length,4);
 assert.ok(calls.every(req=>req.includeLabels===false&&req.includePageTitle===false&&req.includeVisualEvidence===false));
 console.log(JSON.stringify({passed:true,realChromium:true,localOwnerHttp:true,fixtureOnly:true,observedCount:3,
  truncatedCatalog:2,fullCatalog:3,selectedGeometry:[40,90],disabledReport:true,exactObservations:calls.length,
  targetEnumerationStartedObservation:false,guestDenied:true,rawLabelsOmitted:true}));
}finally{
 control?.close();if(apiServer)await close(apiServer);socket?.close();
 if(browser.exitCode===null){const exited=once(browser,"exit");browser.kill("SIGTERM");await exited.catch(()=>{});}
 await close(fixtureServer);await rm(profile,{recursive:true,force:true});
}
