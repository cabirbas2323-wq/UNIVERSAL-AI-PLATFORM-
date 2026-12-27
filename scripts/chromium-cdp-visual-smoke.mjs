/** Real structural CDP + same-document optional visual fallback against only
 * a local synthetic page. No personal browser sessions or raw screenshot files. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {ChromiumCdpBrowserAdapter} from "../dist/adapters/chromium-cdp.js";
function path(key){const value=process.env[key];if(!value||!isAbsolute(value))throw new Error(key+" requires an absolute trusted module path");return pathToFileURL(value).href;}
const {chromium}=await import(path("PLAYWRIGHT_MODULE"));
const png=await import(path("PNGJS_MODULE")),PNG=png.PNG??png.default?.PNG;
const executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(executablePath&&!isAbsolute(executablePath))throw new Error("Browser executable must be absolute");
const listen=async server=>{await new Promise((res,rej)=>{server.once("error",rej);server.listen(0,"127.0.0.1",res)});return server.address().port};
const close=server=>new Promise(resolve=>server.close(resolve));
const reservation=createServer(),debugPort=await listen(reservation);await close(reservation);
const pageServer=createServer((req,res)=>{res.setHeader("content-type","text/html; charset=utf-8");res.end('<!doctype html><style>body{margin:0;background:#000;min-height:400px}#tile{width:16px;height:16px;background:#000}button{position:absolute;left:64px;top:64px;width:40px;height:30px}</style><div id="tile"></div><button>Fixture</button>');});
const pagePort=await listen(pageServer),origin="http://127.0.0.1:"+pagePort;
let browser;
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:executablePath||undefined,
    args:["--remote-debugging-address=127.0.0.1","--remote-debugging-port="+debugPort]});
  const page=await browser.newPage({viewport:{width:128,height:128},deviceScaleFactor:1});
  await page.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
  await page.goto(origin+"/");
  const adapter=new ChromiumCdpBrowserAdapter({endpoint:"http://127.0.0.1:"+debugPort});
  const target=(await adapter.listTargets()).find(t=>t.pageOrigin===origin);
  assert.ok(target,"fixture target missing");
  const observe=()=>adapter.observe({environmentId:target.environmentId,requestedBy:"owner",includeLabels:false});
  let decodes=0;
  const session=adapter.createVisualFallbackSession({environmentId:target.environmentId,ownerId:"owner",authorize:a=>a==="owner",
    decodePng:bytes=>{decodes++;const img=PNG.sync.read(Buffer.from(bytes));return {width:img.width,height:img.height,rgba:img.data};}});
  const initial=await observe();assert.ok(initial.elements.some(e=>e.role==="button"));assert.equal(initial.metadata.screenshotsCollected,false);
  assert.ok(initial.metadata.documentIdentity);
  const req=structural=>({requestedBy:"owner",includeVisualEvidence:true,elementId:"missing-fixture-target",structural});
  assert.equal((await session.sample(req(initial))).relation,"initial");
  await page.evaluate(()=>{document.getElementById("tile").style.background="#f00";});
  const second=await observe();
  const change=await session.sample(req(second));assert.equal(change.relation,"comparable");assert.deepEqual(change.changedCells,[{column:0,row:0}]);
  assert.doesNotMatch(JSON.stringify(change),/data:image|rgba|Fixture|127\.0\.0\.1/);
  const beforeScroll=await observe();
  await page.evaluate(()=>scrollTo(0,60));
  await assert.rejects(()=>session.sample(req(beforeScroll)),/viewport changed before visual/);
  await page.evaluate(()=>scrollTo(0,0));
  const beforeReload=await observe();
  await page.reload();
  await assert.rejects(()=>session.sample(req(beforeReload)),/document changed before visual/);
  assert.equal(decodes,2);
  const fresh=await observe();assert.notEqual(fresh.metadata.documentIdentity,beforeReload.metadata.documentIdentity);
  assert.equal((await session.sample(req(fresh))).relation,"surface_changed");
  console.log("PASS real CDP AX/geometry, 3 bounded PNG visual fallbacks, correct tile change, stale scroll and same-origin reload rejected before capture, reset to new document; no raw image output");
}finally{if(browser)await browser.close();await close(pageServer);}
