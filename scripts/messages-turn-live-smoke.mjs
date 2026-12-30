/** Actual normal pair UI + scoped grants + two independent loopback TLS TURN
 * relay rooms. Only disposable local Workerd, coturn and Chromium fixtures. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";
import { createLocalTurnFixture } from "./peer-local-turn-fixture.mjs";
const output=process.env.UAP_TURN_UI_OUTPUT, modulePath=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!output||!isAbsolute(output)||!modulePath||!isAbsolute(modulePath)||!executablePath||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit loopback fixture and trusted absolute tool paths required.");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const local="http://127.0.0.1:"+server.address().port;
let fixture,turn,browser;const contexts=[],posts=[],errors=[];
try{
 fixture=await createLocalWorkerFixture(local);turn=await createLocalTurnFixture();
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath,
   env:{PATH:process.env.PATH,HOME:turn.home},args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 async function page(){
  const context=await browser.newContext({permissions:["microphone"],serviceWorkers:"block",viewport:{width:1360,height:900}});contexts.push(context);
  // Expose actual selected *types* in this isolated test only; never expose
  // candidate address, port, URL or credential in the application or logs.
  await context.addInitScript(()=>{const Original=globalThis.RTCPeerConnection;globalThis.__fixtureConnections=[];
   globalThis.RTCPeerConnection=class extends Original{constructor(...a){super(...a);globalThis.__fixtureConnections.push(this);}};});
  await context.route("**/*",async route=>{const req=route.request(),url=req.url();if(url.startsWith(local+"/"))return route.continue();
   if(!url.startsWith(fixture.origin+"/v1/signaling/")){errors.push("unexpected destination");return route.abort();}
   const method=req.method(),headers=await req.allHeaders(),body=req.postData();assert.notEqual(headers.authorization,"Bearer "+fixture.operator);
   if(method==="POST")posts.push({path:new URL(url).pathname,body});
   const response=await fixture.worker.dispatchFetch(url,{method,headers,...(body?{body}:{})});return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});});
  const p=await context.newPage();p.on("pageerror",e=>errors.push(e.message));p.setDefaultTimeout(20000);await p.goto(local+"/");
  const popup=context.waitForEvent("page");await p.locator("#messages-link").click();const chat=await popup;chat.on("pageerror",e=>errors.push(e.message));chat.setDefaultTimeout(20000);await chat.waitForURL(local+"/messages");return chat;
 }
 async function fillRelay(p){await p.selectOption("#ice-mode","relay-only");assert.equal(await p.isVisible("#stun-url"),false);await p.fill("#turn-url",turn.relay.url);await p.fill("#turn-user",turn.relay.username);await p.fill("#turn-secret",turn.relay.credential);await p.fill("#turn-expiry",new Date(turn.relay.expiresAt).toISOString());}
 async function setup(label){
  const [owner,guest]=await Promise.all([page(),page()]);
  await owner.click("#create");assert.equal(await owner.inputValue("#ice-mode"),"host-only");await owner.fill("#label",label);await owner.fill("#origin",fixture.origin);await owner.fill("#token",await fixture.issueGrant());await fillRelay(owner);const before=posts.length, grant=await owner.inputValue("#token");
  for(const invalid of (label.endsWith("A") ? [new Date(Date.now()-60000).toISOString(),new Date(Date.now()+3660000).toISOString(),"not-utc"] : [])){
   await owner.fill("#turn-expiry",invalid);await owner.click("#start");await owner.waitForTimeout(75);
   assert.equal(posts.length,before);assert.equal(await owner.inputValue("#token"),grant);assert.equal(await owner.locator("#setup").evaluate(n=>n.open),true);
  }await fillRelay(owner);await owner.click("#start");await owner.locator("#code").waitFor({state:"visible"});const code=await owner.inputValue("#code");
  for(const value of turn.privateValues)assert.ok(!code.includes(value),"invite must not contain operator-configured TURN credentials");
  await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",code);await fillRelay(guest);await guest.click("#start");
  for(const p of [owner,guest]){
   await p.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı",null,{timeout:25000});
   await p.waitForFunction(async()=>{const peers=globalThis.__fixtureConnections;if(peers.length!==1)return false;const pc=peers[0];const stats=await pc.getStats();const transport=[...stats.values()].find(s=>s.type==="transport"&&s.selectedCandidatePairId);const pair=stats.get(transport?.selectedCandidatePairId),lc=stats.get(pair?.localCandidateId),rc=stats.get(pair?.remoteCandidateId);return pc.getConfiguration().iceTransportPolicy==="relay"&&pair?.state==="succeeded"&&lc?.candidateType==="relay"&&rc?.candidateType==="relay"&&lc?.relayProtocol==="tls"},null,{timeout:10000});
   assert.equal(await p.inputValue("#turn-user"),"");assert.equal(await p.inputValue("#turn-secret"),"");assert.equal(await p.inputValue("#turn-url"),"");assert.equal(await p.inputValue("#turn-expiry"),"");
   assert.ok(!(await p.textContent("body")).includes(turn.relay.credential));
   await p.waitForFunction(()=>document.querySelector("#status").textContent.includes("TURN rölesi doğrulandı"),null,{timeout:12000});
  }
  return {owner,guest};
 }
 const a=await setup("Yerel röle A"),b=await setup("Yerel röle B");
 console.log("PASS actual normal pair UI, two independent rooms, four actual selected relay-to-relay TLS paths; master secret never in browser");
 const count=posts.length;
 for(const [room,letter] of [[a,"A"],[b,"B"]]){
  await room.owner.fill("#message","synthetic local relay "+letter);await room.owner.click("#send");await room.guest.getByText("synthetic local relay "+letter,{exact:true}).waitFor();
 }
 assert.equal(posts.length,count);
 assert.ok(!(await a.guest.textContent("#log")).includes("synthetic local relay B"));assert.ok(!(await b.guest.textContent("#log")).includes("synthetic local relay A"));
 for(const value of [...turn.privateValues,fixture.operator,...fixture.issuedGrants,"synthetic local relay A","synthetic local relay B"])assert.ok(!JSON.stringify(posts).includes(value));
 await a.owner.screenshot({path:join(output,"pair-local-tls-relay.png")});
 a.owner.once("dialog",d=>d.accept());await a.owner.click("#leave");await a.guest.waitForFunction(()=>document.querySelector("#connection").textContent==="Oda kapandı");
 await b.guest.fill("#message","B survives A close");await b.guest.click("#send");await b.owner.getByText("B survives A close",{exact:true}).waitFor();
 // Closing a room may emit a legitimate signaling close request after the
 // data-channel closes. The surviving room's messages must not be POSTed.
 assert.ok(posts.slice(count).every(p=>p.path.endsWith("/close")), "only close signaling permitted after A ends");
 assert.ok(!JSON.stringify(posts).includes("B survives A close"));assert.deepEqual(errors,[]);
 console.log("PASS encrypted local relay messages, independent close, no application POST/credential leakage; no WAN/remote TURN/live Cloudflare claim");
}finally{await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await turn?.dispose();await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
