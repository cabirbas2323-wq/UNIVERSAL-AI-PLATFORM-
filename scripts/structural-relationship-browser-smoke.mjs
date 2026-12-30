/** Real local Chromium CDP selected pair, synthetic page only. No third-party navigation. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
import {deriveStructuralRelationship} from "../dist/environment/sdk.js";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(process.env.UAP_RTC_LOOPBACK==="1"&&mod&&exe&&isAbsolute(mod)&&isAbsolute(exe),"Explicit disposable Chromium fixture required");
const {chromium}=await import(pathToFileURL(mod).href);
const listen=async server=>{await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;};
const close=async server=>{if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
let reservation,server,browser;
try{
  reservation=createServer();const debugPort=await listen(reservation);await close(reservation);
  server=createServer((req,res)=>{
    if(req.method!=="GET"||req.url!=="/"){res.writeHead(404);res.end();return;}
    res.setHeader("content-type","text/html; charset=utf-8");
    res.setHeader("content-security-policy","default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    res.setHeader("cache-control","no-store");
    res.end('<!doctype html><title>PRIVATE_FIXTURE_TITLE</title><style>body{margin:0}button{position:absolute;box-sizing:border-box;padding:0;border:0}#ref{left:100px;top:40px;width:100px;height:40px}#target{left:calc(100vw - 200px);top:50px;width:80px;height:20px}</style><button id="ref">PRIVATE_REF_LABEL</button><button id="target">PRIVATE_TARGET_LABEL</button>');
  });
  const port=await listen(server),origin="http://127.0.0.1:"+port;
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,timeout:15000,
    args:["--remote-debugging-address=127.0.0.1","--remote-debugging-port="+debugPort,"--disable-background-networking","--disable-component-update"]});
  const context=await browser.newContext({viewport:{width:600,height:400},deviceScaleFactor:1,serviceWorkers:"block",acceptDownloads:false});
  await context.route("**/*",route=>route.request().url()===origin+"/"?route.continue():route.abort());
  const page=await context.newPage();await page.goto(origin+"/",{timeout:10000});
  const cdp=new ChromiumCdpBrowserAdapter({endpoint:"http://127.0.0.1:"+debugPort});
  const targets=(await cdp.listTargets()).filter(t=>t.pageOrigin===origin);assert.equal(targets.length,1);
  const environmentId=targets[0].environmentId,adapterId=cdp.descriptor.adapterId;
  const request={environmentId,requestedBy:"fixture-owner",includeLabels:false,includePageTitle:false,includeVisualEvidence:false};
  const discovered=await cdp.observe(request);
  const buttons=discovered.elements.filter(e=>e.role==="button");assert.equal(buttons.length,2);
  const ref=buttons.find(e=>e.bounds?.x===100),target=buttons.find(e=>e.bounds?.x===400);assert.ok(ref&&target);
  const ids=[ref.elementId,target.elementId];
  const selected=()=>cdp.observe({...request,geometryTargetIds:ids});
  const before=await selected();
  const scope={adapterId,environmentId,referenceElementId:ids[0],targetElementId:ids[1]};
  const first=deriveStructuralRelationship(before,{...scope,nowMs:Date.now()});
  assert.equal(first.status,"derived");
  assert.deepEqual(first.relationship.centerDelta,{x:290,y:0});
  assert.deepEqual(first.relationship.axisGap,{x:200,y:0});
  assert.equal(first.relationship.horizontal,"right");assert.equal(first.relationship.intersection,"disjoint");
  await page.setViewportSize({width:300,height:400});
  await page.waitForFunction(()=>document.getElementById("target").getBoundingClientRect().left===100);
  const after=await selected();
  const second=deriveStructuralRelationship(after,{...scope,nowMs:Date.now()});
  assert.equal(second.status,"derived");
  assert.deepEqual(second.relationship.centerDelta,{x:-10,y:0});
  assert.equal(second.relationship.intersection,"reference_contains_target");
  assert.equal(second.relationship.rectangleDistance,0);
  assert.notEqual(first.evidenceRef,second.evidenceRef);
  assert.equal(deriveStructuralRelationship(after,{...scope,nowMs:Date.parse(after.capturedAt)+5001}).status,"unknown");
  assert.doesNotMatch(JSON.stringify([first,second]),/PRIVATE_|127\.0\.0\.1|http:|screenshot|label|pageTitle/);
  console.log(JSON.stringify({passed:true,realChromium:true,fixtureOnly:true,selectedPair:true,
    before:{centerDelta:first.relationship.centerDelta,gap:first.relationship.axisGap,intersection:first.relationship.intersection},
    after:{centerDelta:second.relationship.centerDelta,intersection:second.relationship.intersection},staleRejected:true,
    privateLabelsExcluded:true,visibilityClaim:false}));
}finally{await browser?.close();await close(server);await close(reservation);}
