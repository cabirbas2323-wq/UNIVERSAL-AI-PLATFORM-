/** Actual local Chromium CDP structural coordinates on synthetic page only.
 * No screenshot, personal profile, outside website or remote command. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
import {StructuralContextSession} from "../dist/environment/context.js";
const module=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!module||!isAbsolute(module)||executablePath&&!isAbsolute(executablePath))throw new Error("Trusted absolute browser and module paths required");
const {chromium}=await import(pathToFileURL(module).href);
const listen=async server=>{await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});return server.address().port;};
const close=server=>new Promise(resolve=>server.close(resolve));
const reservation=createServer(),debugPort=await listen(reservation);await close(reservation);
const server=createServer((req,res)=>{res.setHeader("content-type","text/html; charset=utf-8");res.end('<!doctype html><style>body{margin:0}button{position:absolute;left:50px;top:30px;width:100px;height:28px}</style><button>Private synthetic label</button>');});
const port=await listen(server),origin="http://127.0.0.1:"+port;
let browser;
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:executablePath||undefined,args:["--remote-debugging-address=127.0.0.1","--remote-debugging-port="+debugPort]});
  const page=await browser.newPage({viewport:{width:800,height:600},deviceScaleFactor:1});
  await page.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
  await page.goto(origin+"/");
  const adapter=new ChromiumCdpBrowserAdapter({endpoint:"http://127.0.0.1:"+debugPort});
  const target=(await adapter.listTargets()).find(t=>t.pageOrigin===origin);assert.ok(target);
  const observe=()=>adapter.observe({environmentId:target.environmentId,requestedBy:"fixture-owner",includeLabels:false,includePageTitle:false,includeVisualEvidence:false});
  const session=new StructuralContextSession({adapterId:adapter.descriptor.adapterId,environmentId:target.environmentId});
  const first=await observe();const button=first.elements.find(e=>e.role==="button");assert.ok(button);
  const one=session.accept(first,[button.elementId],[button.elementId]);
  assert.equal(one.geometry.length,1);assert.deepEqual(one.geometry[0].local2D.bounds,{x:50,y:30,width:100,height:28});
  assert.equal(one.geometry[0].local2D.frame.width,800);assert.equal(one.geometry[0].world3D,null);
  await page.setViewportSize({width:400,height:300});
  await page.evaluate(()=>{document.querySelector("button").style.left="220px";});
  const second=await observe(),two=session.accept(second,[button.elementId],[button.elementId]);
  assert.deepEqual(two.geometry[0].local2D.bounds,{x:220,y:30,width:100,height:28});
  assert.equal(two.geometry[0].local2D.frame.width,400);
  assert.ok(two.delta.changes.some(c=>c.id===button.elementId&&c.fields.includes("bounds")));
  for(const update of [one,two])assert.doesNotMatch(JSON.stringify(update),/Private synthetic label|127\.0\.0\.1|data:image/);
  assert.equal(first.metadata.screenshotsCollected,false);assert.equal(second.metadata.screenshotsCollected,false);
  console.log("PASS real local Chromium CDP selected structural coordinates, viewport resize and element move, no screenshot or label/URL output");
}finally{await browser?.close();await close(server);}
