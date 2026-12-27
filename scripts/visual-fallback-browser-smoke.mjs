/** Optional real Chromium smoke using only a synthetic local HTML fixture.
 * Screenshots remain in memory; no user pages, accounts or files. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {VisualFallbackSession} from "../dist/environment/visual-fallback.js";
import {CoordinateFrame,CoordinateSpace} from "../dist/environment/coordinates.js";
function modulePath(key){const value=process.env[key];if(!value||!isAbsolute(value))throw new Error(key+" must be a trusted installed module absolute path");return pathToFileURL(value).href;}
const {chromium}=await import(modulePath("PLAYWRIGHT_MODULE"));
const png=await import(modulePath("PNGJS_MODULE"));
const PNG=png.PNG??png.default?.PNG;
if(!PNG)throw new Error("PNG reader unavailable");
const executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(executablePath&&!isAbsolute(executablePath))throw new Error("Browser executable must be an absolute path");
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:executablePath||undefined});
try{
  const page=await browser.newPage({viewport:{width:128,height:128},deviceScaleFactor:1});
  // All content is hard-coded; block all network requests, no navigation.
  await page.route("**/*",route=>route.abort());
  await page.setContent('<!doctype html><style>body{margin:0;background:#000}#tile{width:16px;height:16px;background:#000}</style><div id="tile"></div>');
  let captures=0;
  const session=new VisualFallbackSession({ownerId:"owner",environmentId:"visual-demo",structuralAdapterId:"fixture",authorize:actor=>actor==="owner",
    capture:async()=>{captures++; const bytes=await page.screenshot({type:"png"});const img=PNG.sync.read(bytes);return {environmentId:"visual-demo",surfaceIdentity:"synthetic-page",capturedAt:new Date().toISOString(),width:img.width,height:img.height,rgba:img.data};}});
  const request=(visible)=>({requestedBy:"owner",includeVisualEvidence:true,elementId:"target",structural:{observationId:crypto.randomUUID(),environmentId:"visual-demo",adapterId:"fixture",capturedAt:new Date().toISOString(),
    frames:[new CoordinateFrame({frameId:"fixture",space:CoordinateSpace.VIEWPORT,width:128,height:128})],
    elements:visible===undefined?[]:[{elementId:"target",role:"object",frameId:"fixture",visible,bounds:{x:0,y:0,width:16,height:16}}],
    evidence:[],events:[],metadata:{elementsTruncated:true}}});
  assert.equal((await session.sample(request())).relation,"initial");
  await page.evaluate(()=>{document.getElementById("tile").style.background="#ff0000";});
  const change=await session.sample(request());
  assert.equal(change.relation,"comparable");assert.deepEqual(change.changedCells,[{column:0,row:0}]);
  assert.equal((await session.sample(request(true))).status,"not_needed");assert.equal(captures,2);
  assert.doesNotMatch(JSON.stringify(change),/synthetic-page|rgba|data:image/);
  console.log("PASS actual Chromium in-memory PNG captures: one color-changed tile, no capture for resolved structure, no raw screenshot output; sandbox on");
}finally{await browser.close();}
