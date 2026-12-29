import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { BrowserPeerHandshake, createBrowserPeerInvitation } from "../collaboration/peer-webcrypto.js";
import { FileCapabilityNegotiatorV4, FILE_CHUNK_BYTES, type FileCapabilityAcceptV4, type FileCapabilityConfirmV4, type FileOfferV4 } from "../collaboration/peer-file-share-contract.js";
import { ExperimentalFileSenderV4 } from "../collaboration/peer-file-sender.js";
import { ExperimentalFileReceiverV4 } from "../collaboration/experimental-file-receiver-v4.js";
import { envelopeFileBodyV4, normalizeFileEnvelopeV4 } from "../collaboration/peer-file-wire-contract.js";
const pair="a".repeat(32),id=Buffer.alloc(16,1).toString("base64url"),nonce=(n:number)=>Buffer.alloc(16,n).toString("base64url");
async function channels(){
  const invite=createBrowserPeerInvitation(pair);
  const a=new BrowserPeerHandshake(invite,"owner"),b=new BrowserPeerHandshake(invite,"guest");
  const [ah,bh]=await Promise.all([a.hello(),b.hello()]);
  const [owner,guest]=await Promise.all([a.complete(bh),b.complete(ah)]);
  const membership=new AbortController(),expires=Date.now()+60_000;
  return {owner,guest,membership,scope:{pair,expires,membership:membership.signal}};
}
test("v4 dedicated wire uses existing AES-GCM; bilateral negotiation and exact synthetic file exchange",async()=>{
  const {owner,guest,scope,membership}=await channels();
  const a=owner.experimentalFile(scope,true),b=guest.experimentalFile(scope,true);
  const ac=new FileCapabilityNegotiatorV4(pair,"owner"),bc=new FileCapabilityNegotiatorV4(pair,"guest"),now=Date.now();
  const offerFrame=await a.send(ac.offer(nonce(1),now));assert.doesNotMatch(JSON.stringify(offerFrame),/file-capability|offerNonce/);
  const capOffer=await b.receive(offerFrame);
  const capAccepted=bc.answer(capOffer,true,nonce(2),now+1);
  const capConfirm=ac.confirm(await a.receive(await b.send(capAccepted)),now+2);assert.ok(capConfirm);
  bc.finish(await b.receive(await a.send(capConfirm)),now+3);
  const sender=new ExperimentalFileSenderV4(ac,membership.signal),receiver=new ExperimentalFileReceiverV4();
  membership.signal.addEventListener("abort",()=>receiver.revoke(),{once:true});
  const source=Uint8Array.from({length:FILE_CHUNK_BYTES+5},(_,i)=>i%251);
  const metadata=await sender.prepare({bytes:source,name:"Türkçe örnek.txt",mediaType:"text/plain"},true);
  const frame=await a.send(metadata);assert.doesNotMatch(JSON.stringify(frame),/Türkçe|text\/plain|file-offer/);
  const receivedOffer=await b.receive(frame);assert.equal(receivedOffer.kind,"file-offer");
  assert.equal(receiver.accept(receivedOffer,true),true);
  const decision=await a.receive(await b.send({kind:"file-decision",v:4,transferId:metadata.transferId,accepted:true}));
  assert.equal(decision.kind,"file-decision");if(decision.kind!=="file-decision")throw new Error();
  sender.accept(decision.transferId,decision.accepted);
  for(let i=0;i<metadata.chunks;i++){
    const chunk=await b.receive(await a.send(sender.nextChunk()));assert.equal(chunk.kind,"file-chunk");receiver.receive(chunk);
    const ack=await a.receive(await b.send({kind:"file-ack",v:4,transferId:metadata.transferId,index:i}));
    assert.equal(ack.kind,"file-ack");if(ack.kind!=="file-ack")throw new Error();
    sender.acknowledge(ack.transferId,ack.index);
  }
  await receiver.finish(metadata.transferId);
  const verified=await a.receive(await b.send({kind:"file-result",v:4,transferId:metadata.transferId,sha256:metadata.sha256}));
  assert.equal(verified.kind,"file-result");if(verified.kind!=="file-result")throw new Error();
  sender.confirmDigest(verified.transferId,verified.sha256);
  assert.deepEqual(receiver.take(metadata.transferId),source);
  assert.equal(sender.state,"digest-acknowledged");
  await assert.rejects(owner.seal("private text cannot share the dedicated pair"));
  a.close();b.close();
});
test("v4 dedicated wire does not upgrade or mix legacy text and fails closed on replay/tampering",async()=>{
  const first=await channels(),frame=await first.owner.seal("legacy text");
  assert.equal((await first.guest.open(frame)).text,"legacy text");
  assert.throws(()=>first.owner.experimentalFile(first.scope,true));
  assert.throws(()=>first.guest.experimentalFile(first.scope,true));
  const second=await channels(),a=second.owner.experimentalFile(second.scope,true),b=second.guest.experimentalFile(second.scope,true);
  const packet=await a.send({kind:"file-abort",v:4,transferId:id,reason:"cancelled"});
  assert.equal((await b.receive(packet)).kind,"file-abort");
  await assert.rejects(b.receive(packet));assert.equal(second.guest.closed,true);
  const third=await channels(),fa=third.owner.experimentalFile(third.scope,true),fb=third.guest.experimentalFile(third.scope,true);
  const tampered=await fa.send({kind:"file-ack",v:4,transferId:id,index:0});
  await assert.rejects(fb.receive({...tampered,ciphertext:(tampered.ciphertext[0]==="A"?"B":"A")+tampered.ciphertext.slice(1)}));
  assert.equal(third.guest.closed,true);
});
test("v4 wire strict envelope binds pair, role, exact fields and canonical data",()=>{
  const body={kind:"file-chunk",v:4,transferId:id,index:0,data:"AA"} as const;
  assert.deepEqual(normalizeFileEnvelopeV4(envelopeFileBodyV4(body,pair,"owner"),pair,"owner").body,body);
  assert.throws(()=>envelopeFileBodyV4({...body,data:"AB"},pair,"owner"));
  assert.throws(()=>envelopeFileBodyV4({...body,index:88},pair,"owner"));
  assert.throws(()=>envelopeFileBodyV4({...body,transferId:"A".repeat(21)+"B"},pair,"owner"));
  const valid=envelopeFileBodyV4(body,pair,"owner");
  assert.throws(()=>normalizeFileEnvelopeV4(valid,"b".repeat(32),"owner"));
  assert.throws(()=>normalizeFileEnvelopeV4(valid,pair,"guest"));
  assert.throws(()=>normalizeFileEnvelopeV4({...valid,extra:"secret"},pair,"owner"));
  const unknown={kind:"file-ack",v:4,transferId:id,index:0,secret:"raw"};
  assert.throws(()=>envelopeFileBodyV4(unknown,pair,"owner"));
});
test("v4 membership withdrawal during asynchronous file send invalidates the dedicated channel",async()=>{
  const {owner,guest,scope,membership}=await channels();const a=owner.experimentalFile(scope,true),b=guest.experimentalFile(scope,true);
  const pending=a.send({kind:"file-ack",v:4,transferId:id,index:0});
  membership.abort();await assert.rejects(pending);assert.equal(owner.closed,true);assert.equal(guest.closed,true);
  await assert.rejects(b.send({kind:"file-abort",v:4,transferId:id,reason:"cancelled"}));
});

test("v4 dedicated channel snapshots primitive packet and frame fields before asynchronous module/crypto work",async()=>{
  const {owner,guest,scope}=await channels();
  const a=owner.experimentalFile(scope,true),b=guest.experimentalFile(scope,true);
  const body={kind:"file-ack" as const,v:4 as const,transferId:id,index:0};
  const pending=a.send(body);body.index=7;
  const frame=await pending;
  const mutable={...frame};const read=b.receive(mutable);mutable.ciphertext="bad";
  const packet=await read;assert.equal(packet.kind,"file-ack");
  if(packet.kind!=="file-ack")throw new Error();
  assert.equal(packet.index,0);
  const accessor={kind:"file-ack" as const,v:4 as const,transferId:id,index:1};let touched=false;
  Object.defineProperty(accessor,"index",{enumerable:true,get(){touched=true;return 1}});
  await assert.rejects(a.send(accessor));assert.equal(touched,false);assert.equal(owner.closed,true);
});

test("v4 dedicated scope captures one safe own snapshot and cannot mix an in-flight private pair",async()=>{
  const {owner,guest,scope}=await channels();
  let reads=0;
  const getter={...scope};
  Object.defineProperty(getter,"pair",{enumerable:true,get(){reads++;return reads===1?pair:"b".repeat(32)}});
  assert.throws(()=>owner.experimentalFile(getter,true));
  assert.equal(reads,0);
  const frame=await owner.seal("legacy pair still works");assert.equal((await guest.open(frame)).text,"legacy pair still works");
  const other=await channels();
  let started:Promise<unknown>|undefined;
  const proxy=new Proxy(other.scope,{getOwnPropertyDescriptor(target,key){if(!started)started=other.owner.seal("in flight");return Reflect.getOwnPropertyDescriptor(target,key)}});
  assert.throws(()=>other.owner.experimentalFile(proxy,true));assert.ok(started);
  assert.equal((await other.guest.open(await started)).text,"in flight");
});
