import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { FileCapabilityNegotiatorV4, FILE_CHUNK_BYTES } from "../collaboration/peer-file-share-contract.js";
import { ExperimentalFileSenderV4 } from "../collaboration/peer-file-sender.js";
import { ExperimentalFileReceiverV4 } from "../collaboration/experimental-file-receiver-v4.js";

function pair() {
  const owner = new FileCapabilityNegotiatorV4("a".repeat(32),"owner");
  const guest = new FileCapabilityNegotiatorV4("a".repeat(32),"guest");
  const nonce = (n:number) => Buffer.alloc(16,n).toString("base64url");
  const at=1_800_000_000_000;
  const initial=owner.offer(nonce(1),at);
  const accept=guest.answer(initial,true,nonce(2),at+1);
  const confirm=owner.confirm(accept,at+2);guest.finish(confirm,at+3);
  assert.equal(owner.ready,true);assert.equal(guest.ready,true);
  const authority=new AbortController();
  const sender=new ExperimentalFileSenderV4(owner,authority.signal),receiver=new ExperimentalFileReceiverV4();
  // A future real encrypted transport must wire its membership cancellation.
  authority.signal.addEventListener("abort",()=>receiver.revoke(),{once:true});
  return {sender,receiver,authority};
}

test("isolated v4 contracts compose: bilateral opt-in, exact chunks, ACK, native SHA, one-time take",async()=>{
  const {sender,receiver}=pair();
  const source=Uint8Array.from({length:FILE_CHUNK_BYTES*2+1},(_,i)=>i%251);
  const original=Buffer.from(source);
  const offer=await sender.prepare({bytes:source,name:"Türkçe örnek.txt",mediaType:"text/plain"},true);
  assert.equal(receiver.allocatedBytes,0);assert.equal(receiver.accept(offer,true),true);
  sender.accept(offer.transferId,true);
  for(let i=0;i<offer.chunks;i++){
    const chunk=sender.nextChunk();receiver.receive(chunk);sender.acknowledge(offer.transferId,i);
  }
  assert.equal(sender.state,"awaiting-verification");assert.equal(receiver.state,"receiving");
  await receiver.finish(offer.transferId);assert.equal(receiver.state,"verified");
  sender.confirmDigest(offer.transferId,offer.sha256);assert.equal(sender.state,"digest-acknowledged");
  const received=receiver.take(offer.transferId);
  assert.deepEqual(Buffer.from(received),original);
  assert.equal(createHash("sha256").update(received).digest("hex"),offer.sha256);
  assert.equal(receiver.allocatedBytes,0);
  assert.throws(()=>receiver.take(offer.transferId));
});
test("isolated v4 compose: tampered content cannot verify or expose bytes; revoke cleans both sides",async()=>{
  const {sender,receiver,authority}=pair();
  const offer=await sender.prepare({bytes:new Uint8Array([0]),name:"fixture.txt",mediaType:"text/plain"},true);
  receiver.accept(offer,true);sender.accept(offer.transferId,true);
  const chunk=sender.nextChunk();receiver.receive({...chunk,data:"AQ"});sender.acknowledge(offer.transferId,0);
  await assert.rejects(receiver.finish(offer.transferId));assert.equal(receiver.state,"failed");
  assert.throws(()=>receiver.take(offer.transferId));assert.equal(sender.state,"awaiting-verification");
  authority.abort();assert.equal(sender.state,"closed");assert.equal(receiver.allocatedBytes,0);
});
