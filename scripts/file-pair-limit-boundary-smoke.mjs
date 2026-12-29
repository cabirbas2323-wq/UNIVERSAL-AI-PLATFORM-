/** Actual dedicated file-pair size/consent/ACK boundary regression.
 * Synthetic in-memory File selections only, local Chromium and Workerd.
 * Optional explicit local TLS coturn fixture; no real WAN or account. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isAbsolute,join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";
import { createLocalTurnFixture } from "./peer-local-turn-fixture.mjs";
const out=process.env.UAP_FILE_LIMIT_OUTPUT,modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(process.env.UAP_FILE_LIMIT_SMOKE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1"||
  !out||!modulePath||!executablePath||![out,modulePath,executablePath].every(isAbsolute))
  throw Error("Explicit local file size fixture and absolute trusted tool paths required.");
await mkdir(out,{recursive:true});
const {chromium}=await import(pathToFileURL(modulePath).href);
const localTls=process.env.UAP_FILE_LIMIT_TLS==="1",baselineRed=process.env.UAP_FILE_LIMIT_BASELINE_RED==="1";
if(localTls&&baselineRed)throw Error("Baseline reproduction and TLS fixture are separate.");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const local="http://127.0.0.1:"+server.address().port;
const limit=1048576,chunkBytes=12000,expectedChunks=88,filename="synthetic-boundary-max.bin";
const payload=Buffer.alloc(limit);
let state=0x12345678;
for(let i=0;i<payload.length;i++){state^=state<<13;state^=state>>>17;state^=state<<5;payload[i]=state&255;}
const syntheticMarker=Buffer.from("UAP FILE BOUNDARY SYNTHETIC PRIVATE MARKER");
syntheticMarker.copy(payload,0);syntheticMarker.copy(payload,payload.length-syntheticMarker.length);
const sha256=createHash("sha256").update(payload).digest("hex");
const contexts=[],requests=[],unexpected=[],errors=[];
let worker,browser,turn;
const safeForbidden=[filename,sha256,syntheticMarker.toString("utf8"),syntheticMarker.toString("hex"),
  syntheticMarker.toString("base64"),syntheticMarker.toString("base64url"),"CON.bin","NUL.txt","invalid-zero.bin","invalid-too-large.bin","invalid-type.html"];
const allowed=new Set(["create","join","publish","poll","close"]);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function routeRequest(route){
  const req=route.request(),url=new URL(req.url());
  if(url.origin===local){if(req.method()!=="GET"||url.pathname.startsWith("/api/")){unexpected.push("local mutation/API");return route.abort();}return route.continue();}
  if(url.origin!==worker.origin){unexpected.push("external origin");return route.abort();}
  const name=url.pathname.slice("/v1/signaling/".length),method=req.method(),headers=await req.allHeaders(),body=req.postData()||"";
  assert.ok(allowed.has(name),"only ordinary signaling");
  const combined=JSON.stringify(headers)+"\n"+body;
  for(const value of [...safeForbidden,worker.operator,...(turn?.privateValues??[])])
    assert.ok(!combined.includes(value),"no file content/metadata or master/relay credential in signaling");
  if(method==="POST"){
    const data=JSON.parse(body);
    if(name==="create"){assert.deepEqual(Object.keys(data),[]);assert.ok(worker.issuedGrants.includes(headers.authorization?.slice(7)),"scoped grant only");}
    else if(name==="publish"){assert.deepEqual(Object.keys(data).sort(),["connectionId","description"]);
      assert.deepEqual(Object.keys(data.description).sort(),["sdp","type"]);}
    else assert.deepEqual(Object.keys(data),["connectionId"]);
  }else assert.equal(method,"OPTIONS");
  const forward={};for(const key of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])
    if(headers[key]!==undefined)forward[key]=headers[key];
  const response=await worker.worker.dispatchFetch(req.url(),{method,headers:forward,...(method==="POST"?{body}:{})});
  requests.push({route:name,method,status:response.status});
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
}
async function makePage(role){
  const context=await browser.newContext({serviceWorkers:"block",permissions:["microphone"],acceptDownloads:true,locale:"en-US"});
  contexts.push(context);await context.route("**/*",routeRequest);
  await context.addInitScript(()=>{
    const trace={peers:[],frames:0,hellos:0,blobs:0,fileReads:0,chunkCalls:0,ackCalls:0,
      outstanding:0,maxOutstanding:0,boundViolation:false,ordered:true,lastChunkIndex:-1,lastAckIndex:-1,
      pendingChunk:0,pendingAck:false,replayAt:0,replays:0,holdAck:false,heldAcks:0,
      prepared:0,digestConfirmed:0,receiverAccepted:0,receiverRejected:0,receiverChunks:0,
      receiverMaxAllocated:0,receiverFinish:0,receiverTake:0,lastReceiver:null,sender:null};
    Object.defineProperty(window,"__fileBoundaryTrace",{value:trace});
    const Original=window.RTCPeerConnection;window.RTCPeerConnection=class extends Original{constructor(...args){super(...args);trace.peers.push(this);}};
    const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=function(...args){trace.fileReads++;return read.apply(this,args);};
    const create=URL.createObjectURL;URL.createObjectURL=function(value){if(value instanceof Blob)trace.blobs++;return create.call(this,value);};
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(value){
      let type="";
      try{type=JSON.parse(value).type;}catch{}
      if(type==="hello")trace.hellos++;
      if(type==="frame"){
        const pending=trace.pendingChunk;
        trace.pendingChunk=0;
        if(trace.pendingAck){trace.pendingAck=false;if(trace.holdAck&&trace.heldAcks===0){trace.heldAcks++;return;}}
        trace.frames++;
        const sent=send.call(this,value);
        if(pending&&trace.replayAt===pending&&trace.replays===0){
          trace.replays++;trace.frames++;send.call(this,value);
        }
        return sent;
      }
      return send.call(this,value);
    };
  });
  const page=await context.newPage();page.on("pageerror",error=>errors.push(error.name));page.setDefaultTimeout(35000);
  let downloads=0;page.on("download",()=>downloads++);
  await page.goto(local+"/file-pair");
  await page.getByRole("radio",{name:role==="owner"?"Gönderici":"Alıcı"}).check();
  await page.evaluate(async()=>{
    const trace=window.__fileBoundaryTrace;
    const {ExperimentalFileSenderV4:Sender}=await import("/peer-sdk/peer-file-sender.js");
    const {ExperimentalFileReceiverV4:Receiver}=await import("/peer-sdk/experimental-file-receiver-v4.js");
    const prepare=Sender.prototype.prepare;Sender.prototype.prepare=async function(...args){trace.sender=this;trace.prepared++;return prepare.apply(this,args);};
    const next=Sender.prototype.nextChunk;Sender.prototype.nextChunk=function(...args){
      if(trace.outstanding!==0)trace.boundViolation=true;
      const result=next.apply(this,args);
      if(result.index!==trace.lastChunkIndex+1)trace.ordered=false;
      trace.lastChunkIndex=result.index;trace.chunkCalls++;trace.outstanding++;
      trace.maxOutstanding=Math.max(trace.maxOutstanding,trace.outstanding);trace.pendingChunk=result.index+1;
      return result;
    };
    const ack=Sender.prototype.acknowledge;Sender.prototype.acknowledge=function(id,index){
      if(trace.outstanding!==1)trace.boundViolation=true;
      const result=ack.call(this,id,index);
      if(index!==trace.lastAckIndex+1)trace.ordered=false;
      trace.lastAckIndex=index;trace.ackCalls++;trace.outstanding--;return result;
    };
    const digest=Sender.prototype.confirmDigest;Sender.prototype.confirmDigest=function(...args){const result=digest.apply(this,args);trace.digestConfirmed++;return result;};
    const accept=Receiver.prototype.accept;Receiver.prototype.accept=function(offer,consent){
      trace.lastReceiver=this;const result=accept.call(this,offer,consent);
      if(consent)trace.receiverAccepted++;else trace.receiverRejected++;
      trace.receiverMaxAllocated=Math.max(trace.receiverMaxAllocated,this.allocatedBytes);return result;
    };
    const receive=Receiver.prototype.receive;Receiver.prototype.receive=function(...args){
      const result=receive.apply(this,args);trace.receiverChunks++;trace.pendingAck=true;return result;
    };
    const finish=Receiver.prototype.finish;Receiver.prototype.finish=async function(...args){trace.receiverFinish++;return finish.apply(this,args);};
    const take=Receiver.prototype.take;Receiver.prototype.take=function(...args){const result=take.apply(this,args);trace.receiverTake++;return result;};
  });
  return {page,context,downloads:()=>downloads};
}
const trace=side=>side.page.evaluate(()=>{
  const t=window.__fileBoundaryTrace;return {peers:t.peers.length,peerStates:t.peers.map(p=>p.connectionState),
    frames:t.frames,hellos:t.hellos,blobs:t.blobs,fileReads:t.fileReads,chunkCalls:t.chunkCalls,ackCalls:t.ackCalls,
    outstanding:t.outstanding,maxOutstanding:t.maxOutstanding,boundViolation:t.boundViolation,ordered:t.ordered,
    lastChunkIndex:t.lastChunkIndex,lastAckIndex:t.lastAckIndex,replays:t.replays,heldAcks:t.heldAcks,
    prepared:t.prepared,digestConfirmed:t.digestConfirmed,receiverAccepted:t.receiverAccepted,receiverRejected:t.receiverRejected,
    receiverChunks:t.receiverChunks,receiverMaxAllocated:t.receiverMaxAllocated,receiverFinish:t.receiverFinish,receiverTake:t.receiverTake,
    receiverAllocated:t.lastReceiver?.allocatedBytes??0,senderState:t.sender?.state??null,receiverState:t.lastReceiver?.state??null};
});
async function fillTurn(side){
  if(!turn)return;
  for(const [id,value] of [["ice-mode","relay-only"]])await side.page.locator("#"+id).selectOption(value);
  for(const [id,value] of [["turn-url",turn.relay.url],["turn-user",turn.relay.username],["turn-secret",turn.relay.credential],
    ["turn-expiry",new Date(turn.relay.expiresAt).toISOString()]])await side.page.locator("#"+id).fill(value);
  await side.page.locator("#turn-consent").check();
}
async function selectOwner(owner,file,grant){
  await owner.page.locator("#origin").fill(worker.origin);await owner.page.locator("#provision").fill(grant);
  await owner.page.locator("#file").setInputFiles(file);await fillTurn(owner);
}
const maxFile={name:filename,mimeType:"application/octet-stream",buffer:payload};
async function createPair(file=maxFile,owner,guest){
  owner=owner??await makePage("owner");guest=guest??await makePage("guest");
  await selectOwner(owner,file,await worker.issueGrant());
  await owner.page.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
  await owner.page.waitForFunction(()=>!!document.querySelector("#owner-invite")?.value||!document.querySelector("#error")?.hidden);
  const invite=await owner.page.locator("#owner-invite").inputValue();assert.ok(invite,"fresh invite exists");
  await guest.page.locator("#origin").fill(worker.origin);await guest.page.locator("#guest-invite").fill(invite);await fillTurn(guest);
  await guest.page.getByRole("button",{name:"Dosya davetine katıl"}).click();
  for(const side of [owner,guest])
    await side.page.waitForFunction(()=>document.querySelector("#pair-status")?.textContent.includes("Yeni doğrulanmış dosya eşi hazır"));
  return {owner,guest,invite};
}
async function enable(pair){
  await pair.guest.page.getByRole("button",{name:"Dosya aktarımını başlat"}).click();
  await pair.owner.page.getByRole("button",{name:"Dosya aktarımını başlat"}).click();
}
async function awaitOffer(pair){
  await pair.guest.page.getByRole("article",{name:"Gelen dosya teklifi"}).waitFor({state:"visible"});
  assert.equal(await pair.guest.page.locator("#offer-name").textContent(),filename);
  assert.equal(await pair.guest.page.locator("#offer-size").textContent(),"1.048.576 bayt");
  assert.equal(await pair.guest.page.locator("#offer-hash").textContent(),sha256);
  assert.equal(await pair.guest.page.locator("#download").isVisible(),false);
  assert.equal((await trace(pair.owner)).chunkCalls,0);
  assert.equal((await trace(pair.guest)).receiverAllocated,0);
}
async function awaitClosed(pair){
  for(const side of [pair.owner,pair.guest]){
    await side.page.waitForFunction(()=>document.querySelector("#status")?.textContent.includes("Dosya eşi kapandı"));
    assert.equal(await side.page.locator("#offer-card").isVisible(),false);
    assert.equal(await side.page.locator("#download").isVisible(),false);
    for(const id of ["offer-name","offer-size","offer-mime","offer-hash"])assert.equal(await side.page.locator("#"+id).textContent(),"");
    assert.equal(await side.page.locator("#owner-invite").inputValue(),"");
    assert.equal(await side.page.locator("#guest-invite").inputValue(),"");
    await side.page.waitForFunction(()=>window.__fileBoundaryTrace.peers.every(p=>p.connectionState==="closed"));
  }
}
async function closePair(pair){await pair.owner.page.getByRole("button",{name:"Dosya eşini kapat ve temizle"}).click();await awaitClosed(pair);}
async function dispose(pair){await pair.owner.context.close();await pair.guest.context.close();}
async function inspectTls(pair){
  if(!turn)return null;
  const values=[];
  for(const side of [pair.owner,pair.guest]){
    await side.page.waitForFunction(()=>document.querySelector("#ice-path")?.textContent.includes("yerel TLS doğrulandı"));
    const value=await side.page.evaluate(async()=>{
      const pc=window.__fileBoundaryTrace.peers.at(-1),stats=await pc.getStats(),transport=[...stats.values()].find(x=>x.type==="transport"&&x.selectedCandidatePairId);
      const c=stats.get(transport?.selectedCandidatePairId),l=stats.get(c?.localCandidateId),r=stats.get(c?.remoteCandidateId);
      return {local:l?.candidateType,remote:r?.candidateType,protocol:l?.relayProtocol,state:c?.state,policy:pc.getConfiguration().iceTransportPolicy};
    });
    assert.deepEqual(value,{local:"relay",remote:"relay",protocol:"tls",state:"succeeded",policy:"relay"});values.push(value);
  }
  return values;
}
async function invalidSelections(){
  const owner=await makePage("owner"),before=requests.length;
  const inertGrant="uapg1_"+"A".repeat(43);
  const samples=[
    {name:"invalid-zero.bin",mimeType:"application/octet-stream",buffer:Buffer.alloc(0)},
    {name:"invalid-too-large.bin",mimeType:"application/octet-stream",buffer:Buffer.alloc(limit+1)},
    {name:"CON.bin",mimeType:"application/octet-stream",buffer:Buffer.from("bad name")},
    {name:"invalid-type.html",mimeType:"text/html",buffer:Buffer.from("<p>synthetic</p>")},
  ];
  for(const file of samples){
    await selectOwner(owner,file,inertGrant);
    await owner.page.getByRole("button",{name:"Yeni dosya eşi aç"}).click();
    const alert=owner.page.getByRole("alert");await alert.waitFor({state:"visible"});
    assert.match(await alert.textContent(),/dosya/i);
    const t=await trace(owner);
    assert.equal(requests.length,before);assert.equal(t.peers,0);assert.equal(t.hellos,0);assert.equal(t.frames,0);assert.equal(t.fileReads,0);
    assert.equal(await owner.page.locator("#file").evaluate(el=>el.files.length),0);
    assert.equal(await owner.page.locator("#provision").inputValue(),"");
  }
  await owner.context.close();
  const changed=await createPair({name:"synthetic-small.bin",mimeType:"application/octet-stream",buffer:Buffer.from("safe local")});
  // Simulate a changed selection after setup, despite the actual UI control
  // being locked. Synthetic fixture only; production must recheck.
  await changed.owner.page.evaluate(()=>{
    const dt=new DataTransfer();dt.items.add(new File(["synthetic"],"NUL.txt",{type:"text/plain"}));
    document.querySelector("#file").files=dt.files;
  });
  await enable(changed);await awaitClosed(changed);
  const a=await trace(changed.owner),b=await trace(changed.guest);
  assert.equal(a.frames,0);assert.equal(b.frames,0);assert.equal(a.fileReads,0);assert.equal(a.chunkCalls,0);
  await dispose(changed);
}
try{
  worker=await createLocalWorkerFixture(local);
  if(localTls)turn=await createLocalTurnFixture();
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath,
    ...(turn?{env:{PATH:process.env.PATH,HOME:turn.home}}:{}),
    args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection","--disable-background-networking",
      "--disable-component-update","--disable-sync","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  if(baselineRed){
    const pair=await createPair({name:"CON.bin",mimeType:"application/octet-stream",buffer:Buffer.from("synthetic invalid filename")});
    await enable(pair);await awaitClosed(pair);
    const a=await trace(pair.owner),b=await trace(pair.guest);
    console.log(JSON.stringify({phase:"baseline-invalid-filename",ownerEncryptedFrames:a.frames,guestEncryptedFrames:b.frames,
      ownerFileReads:a.fileReads,ownerChunks:a.chunkCalls,guestAllocated:b.receiverAllocated,downloads:pair.guest.downloads()}));
    assert.equal(a.frames,0,"invalid local filename must be rejected before any encrypted file-mode frame");
  }else{
    if(!localTls)await invalidSelections();
    const accepted=await createPair(),paths=await inspectTls(accepted);
    await enable(accepted);await awaitOffer(accepted);
    const beforeA=await trace(accepted.owner),beforeB=await trace(accepted.guest);
    assert.equal(beforeA.frames,3,"capability offer/confirm/file offer before bytes");
    assert.equal(beforeB.frames,1,"capability accept only before file offer decision");
    assert.equal(beforeB.receiverAllocated,0);
    const start=performance.now();
    await accepted.guest.page.getByRole("button",{name:"Bu dosyayı al"}).focus();
    assert.equal(await accepted.guest.page.evaluate(()=>document.activeElement.id),"accept");
    await accepted.guest.page.keyboard.press("Enter");
    await accepted.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).waitFor({state:"visible"});
    await accepted.owner.page.waitForFunction(()=>document.querySelector("#transfer-status")?.textContent.includes("Alıcı SHA-256 özetini doğruladı"));
    const elapsedMs=Math.round(performance.now()-start),a=await trace(accepted.owner),b=await trace(accepted.guest);
    assert.equal(a.frames-beforeA.frames,expectedChunks);assert.equal(b.frames-beforeB.frames,expectedChunks+2);
    assert.equal(a.chunkCalls,expectedChunks);assert.equal(a.ackCalls,expectedChunks);
    assert.equal(a.maxOutstanding,1);assert.equal(a.outstanding,0);assert.equal(a.boundViolation,false);assert.equal(a.ordered,true);
    assert.equal(a.lastChunkIndex,87);assert.equal(a.lastAckIndex,87);assert.equal(a.digestConfirmed,1);
    assert.equal(b.receiverChunks,expectedChunks);assert.equal(b.receiverMaxAllocated,limit);assert.equal(b.receiverAllocated,0);
    assert.equal(b.receiverFinish,1);assert.equal(b.receiverTake,1);assert.equal(b.blobs,0);assert.equal(accepted.guest.downloads(),0);
    await accepted.guest.page.screenshot({path:join(out,"01-max-file-verified-before-download.png"),fullPage:true});
    const pending=accepted.guest.page.waitForEvent("download");
    await accepted.guest.page.getByRole("button",{name:"Doğrulanan dosyayı indir"}).click();
    const download=await pending;assert.equal(download.suggestedFilename(),filename);
    const chunks=[];for await(const data of await download.createReadStream())chunks.push(data);
    const bytes=Buffer.concat(chunks);assert.deepEqual(bytes,payload);assert.equal(createHash("sha256").update(bytes).digest("hex"),sha256);
    assert.ok(await accepted.guest.page.locator("#download").isDisabled());
    await accepted.guest.page.locator("#download").evaluate(el=>el.dispatchEvent(new MouseEvent("click",{bubbles:true})));
    await sleep(250);assert.equal(accepted.guest.downloads(),1);assert.equal((await trace(accepted.guest)).blobs,1);
    await closePair(accepted);await dispose(accepted);
    console.log(JSON.stringify({phase:"exact-max",bytes:bytes.length,ownerEncryptedChunkFrames:a.frames-beforeA.frames,
      receiverEncryptedDecisionAckDigestFrames:b.frames-beforeB.frames,acks:a.ackCalls,maxOutstanding:a.maxOutstanding,
      receiverAllocatedMax:b.receiverMaxAllocated,shaExact:true,oneExplicitDownload:true,elapsedMs,localTlsPaths:paths}));
    if(!localTls){
      const rejected=await createPair();await enable(rejected);await awaitOffer(rejected);
      const before=await trace(rejected.owner);
      await rejected.guest.page.getByRole("button",{name:"Reddet"}).click();
      await rejected.owner.page.waitForFunction(()=>document.querySelector("#transfer-status")?.textContent.includes("Alıcı dosya teklifini reddetti"));
      const rA=await trace(rejected.owner),rB=await trace(rejected.guest);
      assert.equal(rA.frames,before.frames);assert.equal(rA.chunkCalls,0);
      assert.equal(rB.receiverRejected,1);assert.equal(rB.receiverMaxAllocated,0);assert.equal(rB.receiverFinish,0);
      assert.equal(rB.blobs,0);assert.equal(rejected.guest.downloads(),0);
      await closePair(rejected);await dispose(rejected);

      // Actual same-channel ciphertext replay after the second chunk. Receiver
      // must fail closed; partial bytes cannot be exposed or falsely verified.
      const replay=await createPair();await replay.owner.page.evaluate(()=>window.__fileBoundaryTrace.replayAt=2);
      await enable(replay);await awaitOffer(replay);
      await replay.guest.page.getByRole("button",{name:"Bu dosyayı al"}).click();await awaitClosed(replay);
      const pA=await trace(replay.owner),pB=await trace(replay.guest);
      assert.equal(pA.replays,1);assert.ok(pA.chunkCalls<expectedChunks&&pB.receiverChunks<expectedChunks);
      assert.equal(pA.digestConfirmed,0);assert.equal(pB.receiverFinish,0);assert.equal(pB.receiverTake,0);
      assert.equal(pB.receiverAllocated,0);assert.equal(replay.guest.downloads(),0);assert.equal(pB.blobs,0);
      await replay.guest.page.screenshot({path:join(out,"02-replay-closed-no-download.png"),fullPage:true});
      await dispose(replay);

      const interrupted=await createPair();await interrupted.guest.page.evaluate(()=>window.__fileBoundaryTrace.holdAck=true);
      await enable(interrupted);await awaitOffer(interrupted);
      await interrupted.guest.page.getByRole("button",{name:"Bu dosyayı al"}).click();
      await interrupted.guest.page.waitForFunction(()=>window.__fileBoundaryTrace.heldAcks===1);
      const iStart=await trace(interrupted.owner),jStart=await trace(interrupted.guest);
      assert.equal(iStart.chunkCalls,1);assert.equal(iStart.outstanding,1);assert.equal(jStart.receiverAllocated,limit);
      await closePair(interrupted);
      const iEnd=await trace(interrupted.owner),jEnd=await trace(interrupted.guest);
      assert.equal(iEnd.digestConfirmed,0);assert.equal(iEnd.chunkCalls,1);assert.equal(jEnd.receiverAllocated,0);
      assert.equal(jEnd.receiverFinish,0);assert.equal(jEnd.receiverTake,0);assert.equal(interrupted.guest.downloads(),0);
      await interrupted.guest.page.screenshot({path:join(out,"03-partial-close-cleared.png"),fullPage:true});
      await dispose(interrupted);
      console.log(JSON.stringify({phase:"invalid-reject-replay-close",invalidPreflightBeforeRtcAndFrames:true,
        changedSelectionRechecked:true,rejectOwnerChunks:0,rejectAllocation:0,replayInjected:1,
        replayPartialChunks:pB.receiverChunks,replayCleared:true,partialCloseOwnerChunks:iEnd.chunkCalls,
        partialCloseAllocBefore:jStart.receiverAllocated,allocatedAfter:jEnd.receiverAllocated,noFalseCompletion:true,noDownloads:true}));
    }
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log(JSON.stringify({passed:true,realChromiumRtc:true,realWorkerdSqlite:true,localTls:!!turn,
      syntheticOnly:true,noFileMetadataInSignaling:true,noRemoteWan:true,signalingCalls:requests.length}));
  }
}catch(error){
  let message=String(error?.message??"fixture failed");
  for(const value of [worker?.operator,...(worker?.issuedGrants??[]),...(turn?.privateValues??[])].filter(Boolean))message=message.split(value).join("[redacted]");
  console.error("File boundary fixture failed: "+message.slice(0,1000));process.exitCode=1;
}finally{
  await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await turn?.dispose();await worker?.dispose();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
