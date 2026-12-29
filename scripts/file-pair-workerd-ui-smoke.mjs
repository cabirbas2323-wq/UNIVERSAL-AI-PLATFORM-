/** Real local workerd SQLite DO + actual Chromium RTC file pair UI; own synthetic bytes only. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";

const modulePath=process.env.PLAYWRIGHT_MODULE, chromiumPath=process.env.CHROMIUM_EXECUTABLE_PATH,
  proofDir=process.env.UAP_FILE_PAIR_PROOF_DIR;
if(process.env.UAP_FILE_PAIR_WORKER_SMOKE!=="1"||!modulePath||!chromiumPath||!proofDir||
  ![modulePath,chromiumPath,proofDir].every(isAbsolute))throw new Error("Explicit isolated local workerd file-pair fixture and absolute paths required");
await mkdir(proofDir,{recursive:true});
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";
process.env.UAP_STORAGE="memory";
delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const appOrigin="http://127.0.0.1:"+server.address().port;
const payload=Buffer.alloc(24001);
for(let i=0;i<payload.length;i++)payload[i]=(i*73+(i>>>4))&255;
const sentinel=Buffer.from("UAP-SYNTHETIC-FILE-PAIR-PRIVATE-MARKER");
sentinel.copy(payload,0);sentinel.copy(payload,payload.length-sentinel.length);
const sha256=createHash("sha256").update(payload).digest("hex");
const filename="synthetic-worker-file.bin";
let worker,browser;
const requests=[], outside=[], errors=[];
const contexts=[];
const allowedRoutes=new Set(["create","join","publish","poll","close"]);
const safeForbidden=[filename,sha256,sentinel.toString("utf8"),sentinel.toString("hex"),sentinel.toString("base64"),
  sentinel.toString("base64url"),payload.toString("base64"),payload.toString("hex")];
function inspectRequest(method,path,headers,bodyText) {
  const route=path.slice("/v1/signaling/".length);
  assert.ok(allowedRoutes.has(route),"ordinary signaling-only route");
  const joined=JSON.stringify(headers)+"\n"+bodyText;
  assert.ok(!joined.includes(worker.operator),"browser must never send synthetic operator master");
  for(const privateValue of safeForbidden)assert.ok(!joined.includes(privateValue),"file bytes, filename or digest reached signaling");
  if(method==="OPTIONS")return {route,method,fields:[]};
  assert.equal(method,"POST");
  const body=JSON.parse(bodyText);
  assert.ok(body&&typeof body==="object"&&!Array.isArray(body));
  const fields=Object.keys(body).sort();
  if(route==="create"){
    assert.deepEqual(fields,[]);
    const token=headers.authorization?.replace(/^Bearer /,"");
    assert.ok(worker.issuedGrants.includes(token),"only explicitly scoped create grant passed to UI");
  }else if(route==="publish"){
    assert.deepEqual(fields,["connectionId","description"]);
    assert.deepEqual(Object.keys(body.description).sort(),["sdp","type"]);
    assert.ok(body.description.type==="offer"||body.description.type==="answer");
  }else assert.deepEqual(fields,["connectionId"]);
  return {route,method,fields};
}
async function routeRequest(route) {
  const req=route.request(), url=new URL(req.url());
  if(url.origin===appOrigin)return route.continue();
  if(url.origin!==worker.origin){outside.push(url.origin);return route.abort();}
  const headers=await req.allHeaders(), bodyText=req.postData()||"";
  const record=inspectRequest(req.method(),url.pathname,headers,bodyText);
  const headersToWorker={};
  for(const name of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"]){
    if(headers[name]!==undefined)headersToWorker[name]=headers[name];
  }
  const response=await worker.worker.dispatchFetch(req.url(),{method:req.method(),headers:headersToWorker,
    ...(req.method()==="POST"?{body:bodyText}:{})});
  record.status=response.status;
  requests.push(record);
  const outHeaders=Object.fromEntries(response.headers);
  const body=Buffer.from(await response.arrayBuffer());
  return route.fulfill({status:response.status,headers:outHeaders,body});
}
async function makePage(role, label) {
  const context=await browser.newContext({serviceWorkers:"block",acceptDownloads:true,permissions:["microphone"],locale:"en-US"});
  contexts.push(context);
  await context.route("**/*",routeRequest);
  await context.addInitScript(()=>{
    const trace={hello:0,frames:0,other:0,blobUrls:0,peers:[],channels:[],receivedHello:0,receivedFrames:0};
    const Original=window.RTCPeerConnection;
    const watchChannel=channel=>{const history=[channel.readyState];trace.channels.push(history);for(const event of ['open','close','error'])channel.addEventListener(event,()=>{if(history.length<8)history.push(event+':'+channel.readyState);});channel.addEventListener('message',event=>{try{const type=JSON.parse(event.data).type;if(type==='hello')trace.receivedHello++;else if(type==='frame')trace.receivedFrames++;}catch{}});};
    window.RTCPeerConnection=class extends Original { constructor(configuration){super(configuration);const states=[];trace.peers.push(states);const observe=()=>{if(states.length<32)states.push([this.connectionState,this.iceConnectionState]);};observe();this.addEventListener('connectionstatechange',observe);this.addEventListener('iceconnectionstatechange',observe);this.addEventListener('datachannel',event=>watchChannel(event.channel));}createDataChannel(...args){const channel=super.createDataChannel(...args);watchChannel(channel);return channel;} };
    Object.defineProperty(window,"__syntheticFilePairTrace",{value:trace});
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(data){
      if(typeof data==="string"){
        try{const envelope=JSON.parse(data);if(envelope.type==="hello")trace.hello++;else if(envelope.type==="frame")trace.frames++;else trace.other++;}
        catch{trace.other++;}
      }else trace.other++;
      return send.call(this,data);
    };
    const create=URL.createObjectURL;
    URL.createObjectURL=function(value){if(value instanceof Blob)trace.blobUrls++;return create.call(this,value);};
  });
  const page=await context.newPage();page.setDefaultTimeout(30000);
  page.on("pageerror",error=>errors.push({label,kind:error.name}));
  let downloadCount=0;page.on("download",()=>downloadCount++);
  await page.goto(appOrigin+"/file-pair");
  const roleRadio=page.getByRole("radio",{name:role==="owner"?"Gönderici":"Alıcı"});
  await roleRadio.check();
  await page.getByLabel("HTTPS sinyal servisi (origin)").fill(worker.origin);
  assert.equal(await page.getByRole("heading",{name:"Özel P2P dosya aktarımı"}).count(),1);
  assert.equal(await page.locator("#status").getAttribute("aria-live"),"polite");
  assert.equal(await page.locator("#pair-status").getAttribute("role"),"status");
  assert.equal(await page.locator("#transfer-status").getAttribute("aria-live"),"polite");
  assert.equal(await page.locator("#error").getAttribute("role"),"alert");
  assert.ok(await page.getByRole("button",{name:"Dosya aktarımını başlat"}).isDisabled());
  return {context,page,label,downloads:()=>downloadCount,trace:()=>page.evaluate(()=>({...window.__syntheticFilePairTrace}))};
}
const state=async p=>p.page.evaluate(()=>({
  status:document.querySelector("#status").textContent,
  pair:document.querySelector("#pair-status").textContent,
  transfer:document.querySelector("#transfer-status").textContent,
  invite:!!document.querySelector("#owner-invite").value,
  offer:!document.querySelector("#offer-card").hidden,
  download:!document.querySelector("#download").hidden,
  error:!document.querySelector("#error").hidden,
}));
async function readyPair(owner,guest) {
  try {
    await owner.page.waitForFunction(()=>document.querySelector("#pair-status")?.textContent.includes("Yeni doğrulanmış dosya eşi hazır"),undefined,{timeout:30000});
    await guest.page.waitForFunction(()=>document.querySelector("#pair-status")?.textContent.includes("Yeni doğrulanmış dosya eşi hazır"),undefined,{timeout:30000});
  }catch {throw new Error("Fresh pair readiness not verified: "+JSON.stringify({owner:await state(owner),guest:await state(guest),ownerTrace:await owner.trace(),guestTrace:await guest.trace(),requestStates:requests.map(r=>[r.route,r.status]),errorKinds:errors.map(e=>e.kind)}));}
}
async function validation() {
  const owner=await makePage("owner","invalid-owner");
  const before=requests.length;
  await owner.page.getByLabel("HTTPS sinyal servisi (origin)").fill("http://127.0.0.1:1");
  await owner.page.getByLabel("Tek oda için kısa ömürlü create kodu").fill("uapg1_"+"A".repeat(43));
  await owner.page.getByLabel("Gönderilecek tek dosya (en çok 1 MiB)").setInputFiles({name:filename,mimeType:"application/octet-stream",buffer:payload});
  await owner.page.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  await owner.page.getByRole("alert").waitFor({state:"visible"});
  assert.equal(requests.length,before);
  assert.equal(await owner.page.locator("#provision").inputValue(),"");
  assert.equal(await owner.page.locator("#offer-card").isVisible(),false);
  // Empty required field blocks submission and is semantically labelled.
  assert.equal(await owner.page.getByLabel("Tek oda için kısa ömürlü create kodu").getAttribute("required"),"");
  await owner.context.close();
}
async function createPair(label, ownerReuse, guestReuse) {
  const owner=ownerReuse??await makePage("owner",label+"-owner");
  const guest=guestReuse??await makePage("guest",label+"-guest");
  await owner.page.getByLabel("HTTPS sinyal servisi (origin)").fill(worker.origin);
  await guest.page.getByLabel("HTTPS sinyal servisi (origin)").fill(worker.origin);
  const grant=await worker.issueGrant();
  await owner.page.getByLabel("Tek oda için kısa ömürlü create kodu").fill(grant);
  await owner.page.getByLabel("Gönderilecek tek dosya (en çok 1 MiB)").setInputFiles({name:filename,mimeType:"application/octet-stream",buffer:payload});
  await owner.page.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  try{
    await owner.page.waitForFunction(()=>!!document.querySelector("#owner-invite")?.value||!document.querySelector("#error")?.hidden,undefined,{timeout:30000});
    assert.ok(await owner.page.locator("#owner-invite").inputValue(),"owner invite available");
  }catch(error){throw new Error("Owner UI handshake start: "+JSON.stringify(await state(owner))+"; request states:"+JSON.stringify(requests.map(r=>[r.route,r.status])));}
  const invite=await owner.page.locator("#owner-invite").inputValue();
  const parsed=JSON.parse(invite);
  assert.equal(parsed.origin,worker.origin);
  assert.equal(await owner.page.locator("#provision").inputValue(),"");
  // Exact origin mismatch must fail locally with no signaling request.
  const start=requests.filter(r=>r.route==="join").length;
  await guest.page.getByLabel("Göndericinin özel daveti").fill(JSON.stringify({...parsed,origin:"https://wrong-fixture.invalid"}));
  await guest.page.getByRole("button",{name:"Dosya davetine katıl"}).click();
  await guest.page.getByRole("alert").waitFor({state:"visible"});
  assert.equal(requests.filter(r=>r.route==="join").length,start);
  await guest.page.getByLabel("Göndericinin özel daveti").fill(invite);
  await guest.page.getByRole("button",{name:"Dosya davetine katıl"}).click();
  await readyPair(owner,guest);
  assert.equal(await owner.page.locator("#owner-invite").inputValue(),"");
  assert.equal(await guest.page.locator("#guest-invite").inputValue(),"");
  await guest.page.getByRole("button",{name:"Dosya aktarımını başlat"}).click();
  await owner.page.getByRole("button",{name:"Dosya aktarımını başlat"}).click();
  await guest.page.getByRole("article",{name:"Gelen dosya teklifi"}).waitFor({state:"visible"});
  assert.equal(await guest.page.locator("#offer-name").textContent(),filename);
  assert.equal(await guest.page.locator("#offer-size").textContent(),"24.001 bayt");
  assert.equal(await guest.page.locator("#offer-hash").textContent(),sha256);
  assert.equal(await guest.page.locator("#offer-mime").textContent(),"application/octet-stream");
  assert.equal(await guest.page.locator("#download").isVisible(),false);
  return {owner,guest,invite};
}
async function closeByOwner(pair){
  await pair.owner.page.getByRole("button",{name:"Dosya eşini kapat ve temizle"}).click();
  for(const side of [pair.owner,pair.guest]){
    await side.page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Dosya eşi kapandı"));
    assert.equal(await side.page.locator("#offer-card").isVisible(),false);
    assert.equal(await side.page.locator("#download").isVisible(),false);
    assert.equal(await side.page.locator("#owner-invite").inputValue(),"");
    assert.equal(await side.page.locator("#guest-invite").inputValue(),"");
    assert.equal(await side.page.locator("#origin").inputValue(),"");
    assert.ok(await side.page.locator("#close").isDisabled());
  }
}
const observations={};
try{
  worker=await createLocalWorkerFixture(appOrigin);
  browser=await chromium.launch({headless:true,executablePath:chromiumPath,
    chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",
    args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection",
      "--disable-background-networking","--disable-component-update","--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  await validation();
  const accepted=await createPair("accepted");
  await accepted.guest.page.screenshot({path:join(proofDir,"01-exact-offer.png"),fullPage:true});
  const before=await accepted.owner.trace();
  assert.equal((await accepted.guest.trace()).blobUrls,0);assert.equal(accepted.guest.downloads(),0);
  // Verify keyboard focus on real consent control, then explicit activation.
  await accepted.guest.page.getByRole("button",{name:"Bu dosyayı al"}).focus();
  assert.equal(await accepted.guest.page.evaluate(()=>document.activeElement.id),"accept");
  await accepted.guest.page.keyboard.press("Enter");
  await accepted.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).waitFor({state:"visible"});
  await accepted.guest.page.waitForFunction(()=>document.querySelector("#transfer-status").textContent.includes("SHA-256 doğrulandı"));
  await accepted.owner.page.waitForFunction(()=>document.querySelector("#transfer-status").textContent.includes("Alıcı SHA-256 özetini doğruladı"));
  assert.equal((await accepted.owner.trace()).frames-before.frames,3,"actual three encrypted file chunk sends");
  assert.equal(accepted.guest.downloads(),0);assert.equal((await accepted.guest.trace()).blobUrls,0);
  await accepted.guest.page.screenshot({path:join(proofDir,"02-verified-explicit-download.png"),fullPage:true});
  const downloading=accepted.guest.page.waitForEvent("download");
  await accepted.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).click();
  const download=await downloading;
  assert.equal(download.suggestedFilename(),filename);
  const chunks=[];for await(const chunk of await download.createReadStream())chunks.push(chunk);
  const bytes=Buffer.concat(chunks);assert.deepEqual(bytes,payload);assert.equal(createHash("sha256").update(bytes).digest("hex"),sha256);
  assert.ok(await accepted.guest.page.locator("#download").isDisabled());
  assert.equal(accepted.guest.downloads(),1);assert.equal((await accepted.guest.trace()).blobUrls,1);
  observations.accepted={bytes:bytes.length,chunks:3,digestExact:true,downloadCount:1,preConsentNoDownload:true};
  await closeByOwner(accepted);
  await accepted.guest.page.screenshot({path:join(proofDir,"03-owner-closed-cleared.png"),fullPage:true});
  // Reusing the old invitation must fail at the actual local Worker.
  const stale=await makePage("guest","stale");
  const start=requests.length;
  await stale.page.getByLabel("Göndericinin özel daveti").fill(accepted.invite);
  await stale.page.getByRole("button",{name:"Dosya davetine katıl"}).click();
  await stale.page.getByRole("alert").waitFor({state:"visible"});
  const staleJoin=requests.slice(start).find(r=>r.route==="join"&&r.method==="POST");
  assert.ok(staleJoin&&[403,404,409,410].includes(staleJoin.status),"actual Worker stale join denial");
  observations.staleJoinStatus=staleJoin.status;
  await stale.context.close();
  // Reuse the same two already-cleared pages for a new independent pair.
  // One-download-only must be scoped to the old pair, not the page lifetime.
  const reused=await createPair("reused",accepted.owner,accepted.guest);
  await reused.guest.page.getByRole("button",{name:"Bu dosyayı al"}).click();
  await reused.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).waitFor({state:"visible"});
  await reused.guest.page.waitForFunction(()=>document.querySelector("#transfer-status").textContent.includes("SHA-256 doğrulandı"));
  await reused.owner.page.waitForFunction(()=>document.querySelector("#transfer-status").textContent.includes("Alıcı SHA-256 özetini doğruladı"));
  await reused.guest.page.screenshot({path:join(proofDir,"05-fresh-pair-same-page.png"),fullPage:true});
  assert.equal(await reused.guest.page.locator("#download").isDisabled(),false,"fresh independent pair permits a new verified download on reused page");
  const downloadingAgain=reused.guest.page.waitForEvent("download");
  await reused.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).click();
  const again=await downloadingAgain;
  const secondChunks=[];for await(const chunk of await again.createReadStream())secondChunks.push(chunk);
  assert.deepEqual(Buffer.concat(secondChunks),payload);
  assert.equal(reused.guest.downloads(),2);assert.equal((await reused.guest.trace()).blobUrls,2);
  assert.ok(await reused.guest.page.locator("#download").isDisabled());
  observations.samePageFreshPair={secondDownloadExact:true,totalDownloadsAcrossTwoPairs:2,onePerPair:true};
  await closeByOwner(reused);await reused.owner.context.close();await reused.guest.context.close();

  const rejected=await createPair("rejected");
  const beforeReject=await rejected.owner.trace();
  await rejected.guest.page.getByRole("button",{name:"Reddet"}).click();
  await rejected.owner.page.waitForFunction(()=>document.querySelector("#transfer-status").textContent.includes("Alıcı dosya teklifini reddetti"));
  await rejected.guest.page.waitForFunction(()=>document.querySelector("#transfer-status").textContent.includes("Teklif reddedildi"));
  const afterReject=await rejected.owner.trace();
  assert.equal(afterReject.frames,beforeReject.frames,"no owner file frames after explicit reject");
  assert.equal(await rejected.guest.page.locator("#download").isVisible(),false);
  assert.equal(rejected.guest.downloads(),0);assert.equal((await rejected.guest.trace()).blobUrls,0);
  observations.rejected={ownerFramesAfterDecision:afterReject.frames-beforeReject.frames,downloadCount:0,blobUrls:0};
  await rejected.guest.page.screenshot({path:join(proofDir,"04-rejected-no-download.png"),fullPage:true});
  await closeByOwner(rejected);await rejected.owner.context.close();await rejected.guest.context.close();

  const pending=await createPair("pending");
  const beforeClose=await pending.owner.trace();
  await closeByOwner(pending);
  assert.equal((await pending.owner.trace()).frames,beforeClose.frames);
  assert.equal(pending.guest.downloads(),0);assert.equal((await pending.guest.trace()).blobUrls,0);
  observations.ownerClosePending={guestOfferCleared:true,downloadCount:0,ownerFileFramesAfterClose:0};
  await pending.owner.context.close();await pending.guest.context.close();
  assert.deepEqual(errors,[]);
  assert.deepEqual(outside,[],"no external origin navigations/requests");
  assert.ok(requests.filter(r=>r.route==="create"&&r.status===201).length===4);
  assert.ok(requests.some(r=>r.route==="close"&&r.status===200));
  console.log(JSON.stringify({passed:true,realWorkerd:true,sqliteDurableObject:true,realChromiumRtc:true,explicitLocalFixtureOnly:true,
    scopes:4,observations,validations:{wrongHttpsOriginBeforeSignaling:true,wrongInviteOriginBeforeJoin:true,accessibleLabels:true,liveStatus:true,keyboardConsent:true},
    workerBrowserRequests:requests.length,workerRouteStatusCounts:Object.fromEntries([...new Set(requests.map(r=>r.route+":"+r.method+":"+r.status))].map(k=>[k,requests.filter(r=>r.route+":"+r.method+":"+r.status===k).length])),
    browserMasterTokenSeen:false,filePayloadMetadataDigestInSignaling:false,externalRequests:0,realAccounts:false,remoteWan:false}));
} finally {
  for(const c of contexts)await c.close().catch(()=>{});
  await browser?.close().catch(()=>{});
  await worker?.dispose().catch(()=>{});
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
