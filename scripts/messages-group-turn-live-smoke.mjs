/** Actual normal group UI + scoped grants + two independent guest channels via loopback TLS TURN. Disposable local fixture only. */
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

 const owner=await page();
 const popup=owner.context().waitForEvent("page");
 await owner.locator("#group-link").click();const group=await popup;
 group.on("pageerror",e=>errors.push(e.message));group.setDefaultTimeout(20000);await group.waitForURL(local+"/messages-group");
 const guests=[await page(),await page()];
 async function selectedRelay(p,expected){
  await p.waitForFunction(async count=>{
   const peers=globalThis.__fixtureConnections;if(peers.length!==count)return false;
   for(const pc of peers){const stats=await pc.getStats();const t=[...stats.values()].find(s=>s.type==="transport"&&s.selectedCandidatePairId);const pair=stats.get(t?.selectedCandidatePairId),lc=stats.get(pair?.localCandidateId),rc=stats.get(pair?.remoteCandidateId);
    if(pc.getConfiguration().iceTransportPolicy!=="relay"||pair?.state!=="succeeded"||lc?.candidateType!=="relay"||rc?.candidateType!=="relay"||lc?.relayProtocol!=="tls")return false;}
   return true;
  },expected,{timeout:15000});
 }
 for(const [i,guest] of guests.entries()){
  await group.click("#create");
  if(i===0){await group.fill("#label","Yerel grup rölesi");await group.fill("#origin",fixture.origin);await fillRelay(group)}
  else {assert.equal(await group.inputValue("#ice-mode"),"relay-only");assert.equal(await group.isDisabled("#ice-mode"),true)}
  await group.fill("#token",await fixture.issueGrant());
  if(i===0){const before=posts.length,grant=await group.inputValue("#token");
  await group.fill("#turn-expiry",new Date(Date.now()-60000).toISOString());await group.click("#start");await group.waitForTimeout(100);
  assert.equal(posts.length,before);assert.equal(await group.inputValue("#token"),grant);assert.equal(await group.locator("#setup").evaluate(n=>n.open),true);await fillRelay(group);}
  await group.click("#start");
  await group.locator("#code").waitFor({state:"visible"});const code=await group.inputValue("#code");
  for(const value of turn.privateValues)assert.ok(!code.includes(value));
  await group.keyboard.press("Escape");
  await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",code);await fillRelay(guest);await guest.click("#start");
  await group.waitForSelector("#select-misafir-"+(i+1)+":enabled");
  await guest.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı",null,{timeout:25000});
  await selectedRelay(group,i+1);await selectedRelay(guest,1);
  await group.waitForFunction(count=>[...document.querySelectorAll("small")].filter(e=>e.textContent==="Şifreli hazır · TURN rölesi (TLS)").length===count,i+1,{timeout:12000});
  for(const p of [group,guest])for(const id of ["#turn-url","#turn-user","#turn-secret","#turn-expiry"])assert.equal(await p.inputValue(id),"");
 }
 const count=posts.length;
 await group.check("#select-misafir-1");await group.fill("#message","private selected TLS guest");await group.click("#send");
 await guests[0].getByText("private selected TLS guest",{exact:true}).waitFor();assert.ok(!(await guests[1].textContent("#log")).includes("private selected TLS guest"));
 await guests[1].fill("#message","guest two to host");await guests[1].click("#send");await group.getByText("guest two to host",{exact:true}).waitFor();
 assert.ok(!(await guests[0].textContent("#log")).includes("guest two to host"));assert.equal(posts.length,count);
 for(const value of [...turn.privateValues,fixture.operator,...fixture.issuedGrants,"private selected TLS guest","guest two to host"])assert.ok(!JSON.stringify(posts).includes(value));
 assert.ok(!(await group.textContent("body")).includes(turn.relay.credential));assert.deepEqual(errors,[]);
 await group.screenshot({path:join(output,"group-local-tls-relay.png")});
 console.log("PASS real group UI, two independent guest channels, four actual TLS relay paths, per-member address-free diagnostics; selected and guest-only routing, no app payload/credential POST; no WAN claim");
}finally{await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await turn?.dispose();await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
