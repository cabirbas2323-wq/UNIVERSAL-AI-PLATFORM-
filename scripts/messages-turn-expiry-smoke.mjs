/** Actual local browser form validation: no real TURN or external network. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit local fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const local="http://127.0.0.1:"+server.address().port;
let browser,fixture;const errors=[],requests=[];
try{
 fixture=await createLocalWorkerFixture(local);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 for(const [path,opener,button,tokenField] of [
  ["/messages","#create","#start","#token"],
  ["/messages-group","#create","#start","#token"],
  ["/peer-room",null,"#connect","#provision"],
  ["/peer-group",null,"#invite","#provision"],
  ["/messages-trio",null,"#create","#token1"]
 ]){
  const context=await browser.newContext({serviceWorkers:"block"});
  await context.addInitScript(()=>{const Original=globalThis.RTCPeerConnection;globalThis.__fixtureConnections=0;globalThis.RTCPeerConnection=class extends Original{constructor(...a){super(...a);globalThis.__fixtureConnections++;}};});
  await context.route("**/*",async route=>{const req=route.request();if(req.url().startsWith(local+"/"))return route.continue();requests.push(req.method());return route.abort();});
  const page=await context.newPage();page.on("pageerror",()=>errors.push("pageerror"));await page.goto(local+path);
  if(opener){await page.locator(opener).click();await page.locator("#label").fill("Expiry fixture");}
  await page.locator("#origin").fill(fixture.origin);
  const grant=await fixture.issueGrant();await page.locator(tokenField).fill(grant);
  if(path==="/messages-trio")await page.locator("#token2").fill(await fixture.issueGrant());
  await page.locator("#ice-mode").selectOption("relay-only");
  assert.equal(await page.locator("#turn-expiry").evaluate(n=>n.required),true);
  await page.locator("#turn-url").fill("turns:relay.example.invalid:5349?transport=tcp");
  await page.locator("#turn-user").fill("fixture-user");await page.locator("#turn-secret").fill("fixture-secret");
  for(const expiry of ["",new Date(Date.now()-60000).toISOString(),new Date(Date.now()+3660000).toISOString(),"not-utc"]){
   await page.locator("#turn-expiry").fill(expiry);await page.locator(button).click();await page.waitForTimeout(40);
   assert.equal(await page.locator(tokenField).inputValue(),grant);assert.equal(await page.evaluate(()=>globalThis.__fixtureConnections),0);assert.deepEqual(requests,[]);
  }
  if(opener){await page.locator("#cancel").click();await page.waitForFunction(()=>document.querySelector("#turn-expiry").value==="");assert.equal(await page.locator("#turn-expiry").inputValue(),"");assert.equal(await page.locator("#turn-secret").inputValue(),"");}
  await context.close();console.log("PASS "+path+" invalid expiry retains local unconsumed create grant, zero browser signaling/ICE connections");
 }
 assert.deepEqual(errors,[]);console.log("PASS actual Chromium five paths; no TURN server or live account used");
}finally{await browser?.close();await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
