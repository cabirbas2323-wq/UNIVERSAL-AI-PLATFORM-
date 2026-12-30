/** Dedicated file-pair actual Chromium + local TLS coturn + Workerd smoke.
 * Only synthetic payloads and separately entered ephemeral fixture credentials.
 * No live Cloudflare, WAN, external TURN, account, or trust bypass. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";
import { createLocalTurnFixture } from "./peer-local-turn-fixture.mjs";
const modulePath=process.env.PLAYWRIGHT_MODULE, chromiumPath=process.env.CHROMIUM_EXECUTABLE_PATH,
  proofDir=process.env.UAP_FILE_PAIR_TURN_PROOF_DIR;
if(process.env.UAP_RTC_LOOPBACK!=="1"||process.env.UAP_FILE_PAIR_TURN_SMOKE!=="1"||
  !modulePath||!chromiumPath||!proofDir||![modulePath,chromiumPath,proofDir].every(isAbsolute))
  throw Error("Explicit isolated file TURN fixture and absolute tool paths required.");
await mkdir(proofDir,{recursive:true});
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const local="http://127.0.0.1:"+server.address().port;
const filename="synthetic-turn-file.bin",payload=Buffer.alloc(24001);
for(let i=0;i<payload.length;i++)payload[i]=(i*173+(i>>>3))&255;
const marker=Buffer.from("UAP-LOCAL-TURN-SYNTHETIC-FILE-FIXTURE");marker.copy(payload,0);marker.copy(payload,payload.length-marker.length);
const sha256=createHash("sha256").update(payload).digest("hex");
const requests=[],errors=[],outside=[],contexts=[],expiryValues=new Set();
let worker,turn,browser,fixturePhase="boot";
const ids=["turn-url","turn-user","turn-secret","turn-expiry"];
const readyText="Yeni doğrulanmış dosya eşi hazır";
const expiryText=ms=>new Date(ms).toISOString();
const safeAssert=(condition,label)=>assert.ok(condition,label);
const allowedRoutes=new Set(["create","join","publish","poll","close"]);
async function routeRequest(route){
  const req=route.request(),url=new URL(req.url());
  if(url.origin===local)return route.continue();
  if(url.origin!==worker.origin){outside.push("unexpected HTTP origin");return route.abort();}
  const routeName=url.pathname.slice("/v1/signaling/".length),method=req.method(),headers=await req.allHeaders(),bodyText=req.postData()||"";
  safeAssert(allowedRoutes.has(routeName),"ordinary signaling-only route");
  const combined=JSON.stringify(headers)+"\n"+bodyText;
  for(const value of [...turn.privateValues,...expiryValues,worker.operator,filename,sha256,marker.toString("utf8"),
    marker.toString("hex"),marker.toString("base64"),marker.toString("base64url"),
    payload.toString("hex"),payload.toString("base64")])
    safeAssert(!combined.includes(value),"no file metadata, body, TURN or master credential in signaling");
  if(method==="POST"){
    const parsed=JSON.parse(bodyText),fields=Object.keys(parsed).sort();
    if(routeName==="create"){
      assert.deepEqual(fields,[]);safeAssert(worker.issuedGrants.includes(headers.authorization?.slice(7)),"scoped grant only");
    }else if(routeName==="publish"){
      assert.deepEqual(fields,["connectionId","description"]);assert.deepEqual(Object.keys(parsed.description).sort(),["sdp","type"]);
      safeAssert(parsed.description.type==="offer"||parsed.description.type==="answer","SDP metadata only");
    }else assert.deepEqual(fields,["connectionId"]);
  }else assert.equal(method,"OPTIONS");
  const forwarded={};
  for(const name of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])
    if(headers[name]!==undefined)forwarded[name]=headers[name];
  const response=await worker.worker.dispatchFetch(req.url(),{method,headers:forwarded,...(method==="POST"?{body:bodyText}:{})});
  requests.push({route:routeName,method,status:response.status});
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
}
async function makePage(role){
  const context=await browser.newContext({serviceWorkers:"block",permissions:["microphone"],acceptDownloads:true,locale:"en-US",timezoneId:"UTC"});
  contexts.push(context);
  await context.route("**/*",routeRequest);
  await context.addInitScript(()=>{
    const Original=window.RTCPeerConnection,trace={peers:[],configurations:[],frames:0,hello:0,blobs:0,nonFrame:0};
    Object.defineProperty(window,"__localFileTurnTrace",{value:trace});
    window.RTCPeerConnection=class extends Original{constructor(configuration){super(configuration);trace.peers.push(this);trace.configurations.push(configuration);}};
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(value){
      try{const envelope=JSON.parse(value);if(envelope.type==="frame")trace.frames++;else if(envelope.type==="hello")trace.hello++;else trace.nonFrame++;}
      catch{trace.nonFrame++;}
      return send.call(this,value);
    };
    const create=URL.createObjectURL;
    URL.createObjectURL=function(value){if(value instanceof Blob)trace.blobs++;return create.call(this,value);};
  });
  const page=await context.newPage();
  page.setDefaultTimeout(25000);
  page.on("pageerror",()=>errors.push("page error"));
  let downloads=0;page.on("download",()=>downloads++);
  await page.goto(local+"/file-pair");
  await page.getByRole("radio",{name:role==="owner"?"Gönderici":"Alıcı"}).check();
  await page.getByLabel("HTTPS sinyal servisi (origin)").fill(worker.origin);
  assert.equal(await page.locator("#ice-mode").inputValue(),"host-only");
  assert.equal(await page.locator("#ice-server-fields").isVisible(),false);
  assert.equal(await page.locator("#ice-path").getAttribute("role"),"status");
  assert.equal(await page.locator("#ice-path").getAttribute("aria-live"),"polite");
  assert.equal(await page.locator("#turn-secret").getAttribute("type"),"password");
  return {page,context,downloads:()=>downloads,trace:()=>page.evaluate(()=>{const t=window.__localFileTurnTrace;return {peers:t.peers.length,frames:t.frames,hello:t.hello,blobs:t.blobs,nonFrame:t.nonFrame};})};
}
async function fillTurn(side,mode,expiresAt=turn.relay.expiresAt,consent=true,overrides={}){
  const p=side.page;
  expiryValues.add(expiryText(expiresAt));expiryValues.add(String(expiresAt));
  await p.locator("#ice-mode").selectOption(mode);
  await p.locator("#turn-url").fill(overrides.url??turn.relay.url);
  await p.locator("#turn-user").fill(overrides.user??turn.relay.username);
  await p.locator("#turn-secret").fill(overrides.credential??turn.relay.credential);
  await p.locator("#turn-expiry").fill(overrides.expiry??expiryText(expiresAt));
  if(consent)await p.locator("#turn-consent").check();
}
async function fillOwner(side,grant){
  await side.page.getByLabel("HTTPS sinyal servisi (origin)").fill(worker.origin);
  await side.page.getByLabel("Tek oda için kısa ömürlü create kodu").fill(grant);
  await side.page.getByLabel("Gönderilecek tek dosya (en çok 1 MiB)").setInputFiles({name:filename,mimeType:"application/octet-stream",buffer:payload});
}
async function fieldsCleared(side){
  for(const id of ids)assert.equal(await side.page.locator("#"+id).inputValue(),"","temporary field cleared");
  assert.equal(await side.page.locator("#turn-consent").isChecked(),false);
  const text=await side.page.locator("body").textContent();
  for(const privateValue of turn.privateValues)safeAssert(!text.includes(privateValue),"no TURN credentials rendered");
}
async function closed(side,expiryDeadline=null){
  // The 30s actual expiry scenario may become ready in <5s. The ordinary
  // 25s page timeout must not expire before the declared wall-clock deadline.
  // Await at most the remaining time + 5s; keep every cleanup assertion.
  const remaining=()=>expiryDeadline===null?undefined:{timeout:Math.max(1,expiryDeadline+5000-Date.now())};
  await side.page.waitForFunction(()=>document.querySelector("#status")?.textContent.includes("Dosya eşi kapandı"),undefined,remaining());
  if(expiryDeadline!==null)safeAssert(Date.now()>=expiryDeadline-100,"closed no earlier than declared expiry");
  await fieldsCleared(side);
  assert.equal(await side.page.locator("#ice-mode").inputValue(),"host-only");
  assert.equal(await side.page.locator("#ice-path").textContent(),"Ölçülen ağ yolu: doğrulanmadı.");
  assert.equal(await side.page.locator("#offer-card").isVisible(),false);
  for(const id of ["offer-name","offer-mime","offer-size","offer-hash"])assert.equal(await side.page.locator("#"+id).textContent(),"");
  assert.equal(await side.page.locator("#download").isVisible(),false);
  assert.equal(await side.page.locator("#owner-invite").inputValue(),"");
  assert.equal(await side.page.locator("#guest-invite").inputValue(),"");
  assert.equal(await side.page.locator("#close").isDisabled(),true);
  await side.page.waitForFunction(()=>window.__localFileTurnTrace.peers.every(pc=>pc.connectionState==="closed"),undefined,remaining());
  if(expiryDeadline!==null)safeAssert(Date.now()<=expiryDeadline+5000,"native close and cleanup within five seconds of declared expiry");
}
async function validate(){
  const side=await makePage("owner"),p=side.page;
  const inertGrant="uapg1_"+"A".repeat(43);
  await fillOwner(side,inertGrant);await fillTurn(side,"relay-only",turn.relay.expiresAt,false);
  const before=requests.length;
  await p.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  assert.equal(await p.locator("#turn-consent").evaluate(el=>el.validity.valueMissing),true);
  assert.equal(requests.length,before);assert.equal((await side.trace()).peers,0);
  // Switching away discards credentials/consent before any submission.
  await p.locator("#ice-mode").selectOption("host-only");
  await fieldsCleared(side);
  for(const overrides of [
    {expiry:expiryText(Date.now()-1000)},
    {expiry:expiryText(Date.now()+61*60_000)},
    {expiry:"2026-02-30T00:00:00Z"},
    {url:"turn:127.0.0.1:5349?transport=tcp"},
    {url:"turns:user:password@localhost:5349?transport=tcp"},
    {credential:inertGrant},
    {credential:"B".repeat(42)+"A"},
  ]){
    await fillOwner(side,inertGrant);await fillTurn(side,"relay-only",turn.relay.expiresAt,true,overrides);
    await p.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
    await p.getByRole("alert").waitFor({state:"visible"});
    assert.equal(requests.length,before);assert.equal((await side.trace()).peers,0);
    await fieldsCleared(side);assert.equal(await p.locator("#ice-mode").inputValue(),"host-only");
  }
  await side.context.close();
}
async function evidence(side,mode){
  const page=side.page;
  try{await page.waitForFunction(()=>document.querySelector("#ice-path")?.textContent.includes("doğrudan bağlantı")||
    document.querySelector("#ice-path")?.textContent.includes("TURN rölesi"),undefined,{timeout:12000});}
  catch(error){
    const diagnostic=await page.evaluate(async()=>{
      const pc=window.__localFileTurnTrace.peers.at(-1),report=await pc.getStats(),transports=[...report.values()].filter(x=>x.type==="transport"&&x.selectedCandidatePairId);
      return {ui:document.querySelector("#ice-path").textContent,peer:pc.connectionState,ice:pc.iceConnectionState,
        transports:transports.length,candidates:transports.map(t=>{const pair=report.get(t.selectedCandidatePairId);return {pair:pair?.state,local:report.get(pair?.localCandidateId)?.candidateType,remote:report.get(pair?.remoteCandidateId)?.candidateType};}),
        connectedPair:document.querySelector("#pair-status").textContent};
    });
    throw Error("Selected path evidence unavailable: "+JSON.stringify(diagnostic));
  }
  const actual=await page.evaluate(async()=>{
    const peers=window.__localFileTurnTrace.peers,pc=peers.at(-1);
    const report=await pc.getStats(),t=[...report.values()].find(s=>s.type==="transport"&&s.selectedCandidatePairId),
      pair=report.get(t?.selectedCandidatePairId),l=report.get(pair?.localCandidateId),r=report.get(pair?.remoteCandidateId);
    return {state:pair?.state,policy:pc.getConfiguration().iceTransportPolicy,
      configuredServers:pc.getConfiguration().iceServers.length,appConfigCleared:window.__localFileTurnTrace.configurations.every(c=>c.iceServers?.length===0),local:l?.candidateType,remote:r?.candidateType,
      protocol:l?.relayProtocol??null};
  });
  assert.equal(actual.state,"succeeded");assert.equal(actual.configuredServers,1);assert.equal(actual.appConfigCleared,true);
  assert.equal(actual.policy,mode==="relay-only"?"relay":"all");
  const relay=actual.local==="relay"||actual.remote==="relay";
  const ui=await page.locator("#ice-path").textContent();
  safeAssert(ui.includes(relay?"TURN rölesi":"doğrudan bağlantı"),"UI path equals actual selected stats");
  if(mode==="relay-only"){
    assert.equal(actual.local,"relay");assert.equal(actual.remote,"relay");assert.equal(actual.protocol,"tls");
    safeAssert(ui.includes("yerel TLS doğrulandı"),"actual local TLS evidence rendered");
  }
  await fieldsCleared(side);
  return {kind:relay?"relay":"direct",local:actual.local,remote:actual.remote,protocol:actual.protocol};
}
async function pair(mode,expiresAt=turn.relay.expiresAt){
  const owner=await makePage("owner"),guest=await makePage("guest");
  const grant=await worker.issueGrant();await fillOwner(owner,grant);await fillTurn(owner,mode,expiresAt);
  await owner.page.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  await owner.page.waitForFunction(()=>!!document.querySelector("#owner-invite")?.value||!document.querySelector("#error")?.hidden);
  const invitation=await owner.page.locator("#owner-invite").inputValue();
  safeAssert(!!invitation,"owner invitation available");
  for(const value of [...turn.privateValues,expiryText(expiresAt)])safeAssert(!invitation.includes(value),"no TURN values in invitation");
  await fieldsCleared(owner);
  // Guest independently sets the relay and has separate consent. A mismatched
  // origin is rejected before constructing the guest RTC or joining.
  const invite=JSON.parse(invitation),start=requests.length;
  await fillTurn(guest,mode,expiresAt);
  await guest.page.locator("#guest-invite").fill(JSON.stringify({...invite,origin:"https://wrong-file-turn.invalid"}));
  await guest.page.getByRole("button",{name:"Dosya davetine katıl"}).click();
  await guest.page.getByRole("alert").waitFor({state:"visible"});
  assert.equal(requests.slice(start).filter(x=>x.route==="join").length,0);assert.equal((await guest.trace()).peers,0);
  await fieldsCleared(guest);
  await fillTurn(guest,mode,expiresAt);
  await guest.page.locator("#guest-invite").fill(invitation);
  await guest.page.getByRole("button",{name:"Dosya davetine katıl"}).click();
  for(const side of [owner,guest])await side.page.waitForFunction(text=>document.querySelector("#pair-status")?.textContent.includes(text),readyText);
  const paths=[await evidence(owner,mode),await evidence(guest,mode)];
  await guest.page.getByRole("button",{name:"Dosya aktarımını başlat"}).click();
  await owner.page.getByRole("button",{name:"Dosya aktarımını başlat"}).click();
  await guest.page.getByRole("article",{name:"Gelen dosya teklifi"}).waitFor({state:"visible"});
  assert.equal(await guest.page.locator("#offer-name").textContent(),filename);
  assert.equal(await guest.page.locator("#offer-hash").textContent(),sha256);
  assert.equal(await guest.page.locator("#download").isVisible(),false);
  assert.equal(guest.downloads(),0);assert.equal((await guest.trace()).blobs,0);
  return {owner,guest,paths};
}
const closeBoth=async pair=>{
  await pair.owner.page.getByRole("button",{name:"Dosya eşini kapat ve temizle"}).click();
  for(const side of [pair.owner,pair.guest])await closed(side);
};
const disposePair=async pair=>{await pair.owner.context.close();await pair.guest.context.close();};
try{
  worker=await createLocalWorkerFixture(local);turn=await createLocalTurnFixture();
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:chromiumPath,
    env:{PATH:process.env.PATH,HOME:turn.home},args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection",
      "--disable-background-networking","--disable-component-update","--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  fixturePhase="invalid inputs before admission";await validate();
  fixturePhase="relay-only pair and download";const accepted=await pair("relay-only");
  // Screenshot only after credential fields cleared.
  await accepted.guest.page.screenshot({path:join(proofDir,"01-relay-authenticated-offer.png"),fullPage:true});
  const before=await accepted.owner.trace();
  await accepted.guest.page.getByRole("button",{name:"Bu dosyayı al"}).focus();
  assert.equal(await accepted.guest.page.evaluate(()=>document.activeElement.id),"accept");
  await accepted.guest.page.keyboard.press("Enter");
  await accepted.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).waitFor({state:"visible"});
  await accepted.owner.page.waitForFunction(()=>document.querySelector("#transfer-status")?.textContent.includes("Alıcı SHA-256 özetini doğruladı"));
  assert.equal((await accepted.owner.trace()).frames-before.frames,3);
  assert.equal(accepted.guest.downloads(),0);assert.equal((await accepted.guest.trace()).blobs,0);
  await accepted.guest.page.screenshot({path:join(proofDir,"02-relay-digest-ready.png"),fullPage:true});
  const pendingDownload=accepted.guest.page.waitForEvent("download");
  await accepted.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).click();
  const download=await pendingDownload;assert.equal(download.suggestedFilename(),filename);
  const chunks=[];for await(const chunk of await download.createReadStream())chunks.push(chunk);
  const downloaded=Buffer.concat(chunks);assert.deepEqual(downloaded,payload);assert.equal(createHash("sha256").update(downloaded).digest("hex"),sha256);
  assert.equal(accepted.guest.downloads(),1);assert.equal((await accepted.guest.trace()).blobs,1);
  assert.ok(await accepted.guest.page.locator("#download").isDisabled());
  await closeBoth(accepted);await disposePair(accepted);
  console.log(JSON.stringify({relayOnly:accepted.paths,bytes:downloaded.length,digestExact:true,oneExplicitDownload:true,clearedOnClose:true}));

  fixturePhase="direct-preferred pair and reject";const rejected=await pair("direct-preferred");
  const beforeReject=await rejected.owner.trace();
  await rejected.guest.page.getByRole("button",{name:"Reddet"}).click();
  await rejected.owner.page.waitForFunction(()=>document.querySelector("#transfer-status")?.textContent.includes("Alıcı dosya teklifini reddetti"));
  assert.equal((await rejected.owner.trace()).frames,beforeReject.frames);
  assert.equal(rejected.guest.downloads(),0);assert.equal(await rejected.guest.page.locator("#download").isVisible(),false);
  await rejected.guest.page.screenshot({path:join(proofDir,"03-direct-preferred-rejected.png"),fullPage:true});
  await closeBoth(rejected);await disposePair(rejected);
  console.log(JSON.stringify({directPreferred:rejected.paths,ownerPacketsAfterReject:0,downloaded:false}));

  // Actual wall-clock expiry while an offer awaits receiver consent. No
  // synthetic clock, no auto-reconnect or reinterpretation of a stale offer.
  fixturePhase="short-expiry admission and pending offer";
  const shortExpiry=Date.now()+30000;
  const expiring=await pair("relay-only",shortExpiry);
  const expiryBefore=await expiring.owner.trace();
  safeAssert(Date.now()<shortExpiry,"offer exists before local expiry");
  fixturePhase="actual deadline and native close";
  await Promise.all([closed(expiring.owner,shortExpiry),closed(expiring.guest,shortExpiry)]);
  const reasons=await Promise.all([expiring.owner.page.locator("#pair-status").textContent(),expiring.guest.page.locator("#pair-status").textContent()]);
  safeAssert(reasons.some(reason=>reason.includes("geçici TURN süresi doldu")),"local declared deadline caused close");
  assert.equal((await expiring.owner.trace()).frames,expiryBefore.frames);
  assert.equal(expiring.guest.downloads(),0);
  await expiring.guest.page.screenshot({path:join(proofDir,"04-expired-cleared.png"),fullPage:true});
  await disposePair(expiring);

  // Explicit cancellation while waiting for guest must also retire the
  // native ICE connection and clear temporary fields.
  fixturePhase="manual cancel while waiting for guest";
  const cancel=await makePage("owner");
  await fillOwner(cancel,await worker.issueGrant());await fillTurn(cancel,"relay-only");
  await cancel.page.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  await cancel.page.waitForFunction(()=>!!document.querySelector("#owner-invite")?.value);
  await cancel.page.getByRole("button",{name:"Dosya eşini kapat ve temizle"}).click();
  await closed(cancel);await cancel.context.close();
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  assert.ok(requests.some(x=>x.route==="close"&&x.status===200));
  console.log(JSON.stringify({passed:true,realChromiumRtc:true,realLocalTlsTurn:true,realWorkerdSqlite:true,
    noConsentNoNetwork:true,badOriginAndExpiryBeforeRtc:true,temporaryFieldsCleared:true,actualExpiryClosedPendingOffer:true,
    noPacketsAfterExpiry:true,manualCancelPending:true,noCredentialOrFileDataInSignaling:true,unexpectedHttpOrigins:outside.length,
    signalingCalls:requests.length,realAccounts:false,remoteWan:false}));
}catch(error){
  // Fixed assertions contain no secret values; omit raw stacks/URLs.
  let diagnostic=String(error?.message??"unknown fixture failure");
  for(const value of [...(turn?.privateValues??[]),worker?.operator,...(worker?.issuedGrants??[])].filter(Boolean))diagnostic=diagnostic.split(value).join("[redacted]");
  console.error("Dedicated file TURN fixture failed at "+fixturePhase+": "+diagnostic.slice(0,1000));
  process.exitCode=1;
}finally{
  await Promise.allSettled(contexts.map(c=>c.close()));
  await browser?.close();await turn?.dispose();await worker?.dispose();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
