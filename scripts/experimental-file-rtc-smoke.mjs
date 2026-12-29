/** Opt-in local actual Chromium, dedicated two-page RTC DataChannel, native
 * WebCrypto and synthetic bytes. App UI/text integration is deliberately
 * absent. SDP/hello exchange through the isolated test harness only. */
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Trusted browser paths and explicit local RTC fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin="http://127.0.0.1:"+server.address().port;
const errors=[],requests=[];let browser;
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,
    args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
  async function page(role){
    const context=await browser.newContext({serviceWorkers:"block",permissions:["microphone"]});
    await context.route("**/*",route=>{const request=route.request();if(!request.url().startsWith(origin+"/")){errors.push("external request");return route.abort()}
      requests.push([request.method(),new URL(request.url()).pathname]);return route.continue()});
    const p=await context.newPage();p.on("pageerror",error=>errors.push(error.message));p.setDefaultTimeout(25000);
    await p.goto(origin+"/peer-room");
    await p.evaluate(async role=>{
      const [crypto,contract,sender,receiver]=await Promise.all([
        import("/peer-sdk/peer-webcrypto.js"),import("/peer-sdk/peer-file-share-contract.js"),
        import("/peer-sdk/peer-file-sender.js"),import("/peer-sdk/experimental-file-receiver-v4.js")]);
      const state={crypto,contract,sender,receiver,pc:new RTCPeerConnection({iceServers:[]}),queue:[],role,pair:"a".repeat(32)};
      globalThis.fileFixture=state;
      const channel=dc=>{state.dc=dc;dc.onmessage=event=>state.queue.push(JSON.parse(event.data));};
      if(role==="owner")channel(state.pc.createDataChannel("synthetic-file-v4",{ordered:true}));
      else state.pc.ondatachannel=event=>channel(event.channel);
    },role);
    return p;
  }
  const [owner,guest]=await Promise.all([page("owner"),page("guest")]);
  async function localDescription(p,kind,sdp){
    return p.evaluate(async({kind,sdp})=>{
      const pc=fileFixture.pc;if(sdp)await pc.setRemoteDescription(sdp);
      await pc.setLocalDescription(kind==="offer"?await pc.createOffer():await pc.createAnswer());
      if(pc.iceGatheringState!=="complete")await new Promise((resolve,reject)=>{
        const onChange=()=>{if(pc.iceGatheringState==="complete"){clearTimeout(timer);pc.removeEventListener("icegatheringstatechange",onChange);resolve()}};
        const timer=setTimeout(()=>{pc.removeEventListener("icegatheringstatechange",onChange);reject(Error("fixture ICE wait exceeded"))},20000);
        pc.addEventListener("icegatheringstatechange",onChange);
      });
      return pc.localDescription.toJSON();
    },{kind,sdp});
  }
  const offer=await localDescription(owner,"offer");
  const answer=await localDescription(guest,"answer",offer);
  await owner.evaluate(sdp=>fileFixture.pc.setRemoteDescription(sdp),answer);
  for(const p of [owner,guest])await p.waitForFunction(()=>fileFixture.dc?.readyState==="open"&&fileFixture.pc.connectionState==="connected");
  const invite=await owner.evaluate(()=>fileFixture.crypto.createBrowserPeerInvitation(fileFixture.pair));
  async function hello(p){return p.evaluate(invite=>{const s=fileFixture;s.handshake=new s.crypto.BrowserPeerHandshake(invite,s.role);return s.handshake.hello()},invite)}
  const [ah,bh]=await Promise.all([hello(owner),hello(guest)]);
  for(const [p,other] of [[owner,bh],[guest,ah]]){
    await p.evaluate(async other=>{const s=fileFixture;s.membership=new AbortController();s.channel=await s.handshake.complete(other);
      s.wire=s.channel.experimentalFile({pair:s.pair,expires:Date.now()+120000,membership:s.membership.signal},true);
      s.negotiation=new s.contract.FileCapabilityNegotiatorV4(s.pair,s.role);
      s.nonce=n=>btoa(String.fromCharCode(...new Uint8Array(16).fill(n))).replace(/=+$/,"");
      s.send=async body=>{const frame=await s.wire.send(body);const encoded=JSON.stringify(frame);
        if(encoded.includes("Türkçe örnek")||encoded.includes("file-chunk")||encoded.includes("file-offer"))throw Error("plaintext fixture");
        if(s.dc.bufferedAmount>65536)throw Error("fixture send buffer occupied");s.dc.send(encoded)};
      s.read=()=>s.wire.receive(s.queue.shift());
    },other);
  }
  const wait=p=>p.waitForFunction(()=>fileFixture.queue.length===1);
  await owner.evaluate(()=>{const s=fileFixture;return s.send(s.negotiation.offer(s.nonce(1),Date.now()))});await wait(guest);
  await guest.evaluate(async()=>{const s=fileFixture;await s.send(s.negotiation.answer(await s.read(),true,s.nonce(2),Date.now()))});await wait(owner);
  await owner.evaluate(async()=>{const s=fileFixture;await s.send(s.negotiation.confirm(await s.read(),Date.now()))});await wait(guest);
  await guest.evaluate(async()=>{const s=fileFixture;s.negotiation.finish(await s.read(),Date.now())});
  await owner.evaluate(async()=>{const s=fileFixture;s.sendState=new s.sender.ExperimentalFileSenderV4(s.negotiation,s.membership.signal);
    s.bytes=Uint8Array.from({length:24001},(_,i)=>i%251);s.offer=await s.sendState.prepare({bytes:s.bytes,name:"Türkçe örnek.txt",mediaType:"text/plain"},true);await s.send(s.offer)});
  await wait(guest);
  await guest.evaluate(async()=>{const s=fileFixture;s.recvState=new s.receiver.ExperimentalFileReceiverV4();s.offer=await s.read();
    if(!s.recvState.accept(s.offer,true))throw Error("fixture accept rejected");
    s.membership.signal.addEventListener("abort",()=>s.recvState.revoke(),{once:true});
    await s.send({kind:"file-decision",v:4,transferId:s.offer.transferId,accepted:true})});
  await wait(owner);
  await owner.evaluate(async()=>{const s=fileFixture;const decision=await s.read();if(decision.kind!=="file-decision")throw Error("fixture order");s.sendState.accept(decision.transferId,decision.accepted)});
  const chunks=await owner.evaluate(()=>fileFixture.offer.chunks);assert.equal(chunks,3);
  for(let i=0;i<chunks;i++){
    await owner.evaluate(()=>fileFixture.send(fileFixture.sendState.nextChunk()));await wait(guest);
    await guest.evaluate(async()=>{const s=fileFixture,chunk=await s.read();s.recvState.receive(chunk);await s.send({kind:"file-ack",v:4,transferId:chunk.transferId,index:chunk.index})});
    await wait(owner);await owner.evaluate(async()=>{const s=fileFixture,ack=await s.read();s.sendState.acknowledge(ack.transferId,ack.index)});
  }
  assert.equal(await owner.evaluate(()=>fileFixture.sendState.state),"awaiting-verification");
  await guest.evaluate(async()=>{const s=fileFixture;await s.recvState.finish(s.offer.transferId);await s.send({kind:"file-result",v:4,transferId:s.offer.transferId,sha256:s.offer.sha256})});
  await wait(owner);
  const senderResult=await owner.evaluate(async()=>{const s=fileFixture,result=await s.read();s.sendState.confirmDigest(result.transferId,result.sha256);return {state:s.sendState.state,digest:s.offer.sha256}});
  const receiverResult=await guest.evaluate(async()=>{const s=fileFixture,bytes=s.recvState.take(s.offer.transferId);const digest=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
    return {digest,length:bytes.length,allExact:bytes.every((n,i)=>n===i%251),retained:s.recvState.allocatedBytes}});
  assert.equal(senderResult.state,"digest-acknowledged");assert.equal(receiverResult.digest,senderResult.digest);
  assert.equal(receiverResult.length,24001);assert.equal(receiverResult.allExact,true);assert.equal(receiverResult.retained,0);
  for(const p of [owner,guest])await p.evaluate(()=>{const s=fileFixture;s.membership.abort();s.dc.close();s.pc.close()});
  assert.ok(requests.every(([method])=>method==="GET"));assert.deepEqual(errors,[]);
  console.log("PASS two disposable Chromium contexts, actual RTC DataChannel, existing AES-GCM dedicated pair and v4 opt-in; 24,001 synthetic bytes in 3 ACKed chunks, exact SHA and one-time take; no application POST/live WAN/UI claim");
}finally{
  await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
