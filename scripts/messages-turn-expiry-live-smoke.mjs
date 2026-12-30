/** Real loopback Chromium/Workerd/coturn with a deliberately shorter local
 * declared credential lifetime than disposable fixture credential validity.
 * No WAN, account, live Worker, or claim TURN issuer verified this deadline. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
import {createLocalTurnFixture} from "./peer-local-turn-fixture.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit local fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const local="http://127.0.0.1:"+server.address().port;
let browser,fixture,turn;const errors=[],contexts=[],requests=[];
try{
 fixture=await createLocalWorkerFixture(local);turn=await createLocalTurnFixture();
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,env:{PATH:process.env.PATH,HOME:turn.home},args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 async function page(path){
  const context=await browser.newContext({permissions:["microphone"],serviceWorkers:"block",viewport:{width:1280,height:850}});contexts.push(context);
  await context.addInitScript(()=>{const Native=globalThis.RTCPeerConnection;globalThis.peers=[];
    globalThis.RTCPeerConnection=class extends Native{constructor(...args){super(...args);peers.push(this);}};});
  await context.route("**/*",async route=>{const req=route.request(),url=req.url();if(url.startsWith(local+"/"))return route.continue();
   if(!url.startsWith(fixture.origin+"/v1/signaling/")){errors.push("unexpected route");return route.abort();}
   const method=req.method(),headers=await req.allHeaders(),body=req.postData();requests.push({method,path:new URL(url).pathname});
   assert.notEqual(headers.authorization,"Bearer "+fixture.operator);
   const response=await fixture.worker.dispatchFetch(url,{method,headers,...(body?{body}:{})});
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  });
  const p=await context.newPage();p.on("pageerror",()=>errors.push("page error"));p.setDefaultTimeout(25000);await p.goto(local+path);return p;
 }
 const expiry=Date.now()+60_000;
 assert.ok(expiry<turn.relay.expiresAt);
 async function fillRelay(p,mode){
  await p.selectOption("#ice-mode",mode);
  await p.fill("#turn-url",turn.relay.url);await p.fill("#turn-user",turn.relay.username);await p.fill("#turn-secret",turn.relay.credential);
  await p.fill("#turn-expiry",new Date(expiry).toISOString());
 }
 async function ownerInvite(p,mode,label,first=true){
  await p.click("#create");
  if(first){await p.fill("#label",label);await p.fill("#origin",fixture.origin);await fillRelay(p,mode);}
  await p.fill("#token",await fixture.issueGrant());await p.click("#start");try{await p.locator("#code").waitFor({state:"visible"});}catch{console.error("Local fixture invite missing ("+mode+"): "+await p.locator("#status").textContent()+", PCs="+await p.evaluate(()=>JSON.stringify(peers.map(pc=>({state:pc.connectionState,gathering:pc.iceGatheringState,servers:pc.getConfiguration().iceServers.length})))));throw Error("Local fixture invite unavailable");}
  return p.inputValue("#code");
 }
 async function guestJoin(p,mode,code){
  await p.click("#join");await p.fill("#origin",fixture.origin);await p.fill("#guest-code",code);await fillRelay(p,mode);await p.click("#start");
  await p.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı");
 }
 async function selected(p,kind,count){
  await p.waitForFunction(async ({kind,count})=>{
   if(peers.length!==count)return false;
   for(const pc of peers){const stats=await pc.getStats(),transport=[...stats.values()].find(s=>s.type==="transport"&&s.selectedCandidatePairId),pair=stats.get(transport?.selectedCandidatePairId);
    const l=stats.get(pair?.localCandidateId),r=stats.get(pair?.remoteCandidateId);
    if(pair?.state!=="succeeded"||(kind==="relay"?(l?.candidateType!=="relay"||r?.candidateType!=="relay"||l?.relayProtocol!=="tls"):(l?.candidateType==="relay"||r?.candidateType==="relay"||!l||!r)))return false;
   }return true;
  },{kind,count});
 }
 async function single(mode,kind){
  const [owner,guest]=await Promise.all([page("/messages"),page("/messages")]);
  const code=await ownerInvite(owner,mode,"Local "+kind);assert.ok(!code.includes(new Date(expiry).toISOString()));
  await guestJoin(guest,mode,code);await owner.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı");
  await Promise.all([selected(owner,kind,1),selected(guest,kind,1)]);
  await owner.fill("#message","before "+kind);await owner.click("#send");await guest.getByText("before "+kind,{exact:true}).waitFor();
  return [owner,guest];
 }
 // Two independent rooms on the same real coturn and actual Chromium.
 // Local direct-preferred is expected to choose the actual loopback host pair.
 const relay=await single("relay-only","relay");const direct=await single("direct-preferred","direct");
 const [group,g1,g2]=await Promise.all([page("/messages-group"),page("/messages"),page("/messages")]);
 for(const [i,guest] of [g1,g2].entries()){
  const code=await ownerInvite(group,"relay-only","Expiry group",i===0);
  await group.keyboard.press("Escape");await guestJoin(guest,"relay-only",code);
  await group.waitForSelector("#select-misafir-"+(i+1)+":enabled");
 }
 await Promise.all([selected(group,"relay",2),selected(g1,"relay",1),selected(g2,"relay",1)]);
 await group.check("#select-misafir-1");await group.fill("#message","before group");await group.click("#send");await g1.getByText("before group",{exact:true}).waitFor();
 const all=[...relay,...direct,group,g1,g2];
 assert.ok(Date.now()<expiry,"fixture established every route before local deadline");
 console.log("PASS real TLS relay pair/group and actual direct selection with TURN configured, encrypted messages before expiry");
 const requestMark=requests.length;
 await Promise.all(all.map(p=>p.waitForFunction(()=>peers.length>0&&peers.every(pc=>pc.connectionState==="closed"),null,{timeout:80000})));
 for(const p of all){
  assert.equal(await p.locator("#send").isDisabled(),true);assert.equal(await p.locator("#message").inputValue(),"");assert.doesNotMatch(await p.locator("#log").textContent(),/before (relay|direct|group)/);
  for(const id of ["#turn-url","#turn-user","#turn-secret","#turn-expiry"])assert.equal(await p.locator(id).inputValue(),"");
 }
 assert.equal(await group.locator("#select-misafir-1").count(),0);assert.equal(await group.locator("#select-misafir-2").count(),0);
 assert.ok(requests.slice(requestMark).every(r=>r.path.endsWith("/close")),"no post-deadline signaling except bounded cleanup");
 assert.deepEqual(errors,[]);
 console.log("PASS all configured TURN connections locally closed at actual timer, including direct path and two-member group; sends disabled, transcript and draft/credential inputs cleared");
}finally{await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await turn?.dispose();await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
