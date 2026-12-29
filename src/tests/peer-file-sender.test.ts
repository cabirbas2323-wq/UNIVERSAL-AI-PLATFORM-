import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { ExperimentalFileSenderV4 } from "../collaboration/peer-file-sender.js";
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES, isFileOfferV4, isFileChunkV4 } from "../collaboration/peer-file-share-contract.js";
const data = (size: number) => Uint8Array.from({length:size}, (_, n) => n % 251);
const make = () => { const capability = { ready: true }, revocation = new AbortController();
  return { capability, revocation, sender: new ExperimentalFileSenderV4(capability, revocation.signal) }; };
const input = (bytes: Uint8Array) => ({bytes, name:"fixture.txt", mediaType:"text/plain"});

test("v4 sender bounds memory, uses actual digest and canonical generated IDs, waits for recipient accept and ordered ACK", async () => {
  for (const size of [1, FILE_CHUNK_BYTES+1, MAX_FILE_BYTES]) {
    const {sender}=make(), source=data(size), expected=createHash("sha256").update(source).digest("hex");
    const offer=await sender.prepare(input(source),true);
    assert.equal(isFileOfferV4(offer),true); assert.equal(offer.sha256,expected);
    assert.equal(Buffer.from(offer.transferId,"base64url").toString("base64url"),offer.transferId);
    source.fill(255); // sender captures an independent selection before hashing.
    sender.accept(offer.transferId,true);
    const received: Buffer[]=[];
    for(let index=0;index<offer.chunks;index++){
      const packet=sender.nextChunk();
      assert.equal(isFileChunkV4(packet,offer,index),true);
      received.push(Buffer.from(packet.data,"base64url"));
      assert.equal(sender.state,"awaiting-ack");
      sender.acknowledge(offer.transferId,index);
    }
    assert.equal(sender.state,"awaiting-verification");
    assert.equal(createHash("sha256").update(Buffer.concat(received)).digest("hex"),expected);
    sender.confirmDigest(offer.transferId,expected); assert.equal(sender.state,"digest-acknowledged");
    assert.throws(()=>sender.nextChunk()); assert.equal(sender.state,"digest-acknowledged");
  }
});
test("v4 sender refuses unexpected early send or a second outstanding chunk", async()=>{
  const one=make().sender;await one.prepare(input(data(10)),true);
  assert.throws(()=>one.nextChunk());assert.equal(one.state,"failed");
  const two=make().sender,o=await two.prepare(input(data(FILE_CHUNK_BYTES+1)),true);two.accept(o.transferId,true);two.nextChunk();
  assert.throws(()=>two.nextChunk());assert.equal(two.state,"failed");
});
test("v4 sender validates local consent, input bounds and receiver rejection", async()=>{
  for(const [bytes,consent] of [[data(1),false],[data(0),true],[data(MAX_FILE_BYTES+1),true]] as const){
    const {sender}=make();await assert.rejects(sender.prepare(input(bytes),consent));assert.equal(sender.state,"failed");
  }
  const bad=make().sender;await assert.rejects(bad.prepare({...input(data(1)),name:"../bad.txt"},true));
  const {sender}=make(),offer=await sender.prepare(input(data(1)),true);
  sender.accept(offer.transferId,false);assert.equal(sender.state,"rejected");assert.throws(()=>sender.nextChunk());
});
test("v4 sender rejects wrong transfer, duplicate or future ACK and mismatched digest",async()=>{
  for (const wrong of ["wrong-id","wrong-index","early-digest","wrong-digest"]){
    const {sender}=make(),o=await sender.prepare(input(data(1)),true);sender.accept(o.transferId,true);
    if(wrong==="early-digest"){assert.throws(()=>sender.confirmDigest(o.transferId,o.sha256));continue}
    sender.nextChunk();
    if(wrong==="wrong-id")assert.throws(()=>sender.acknowledge("A".repeat(22),0));
    else if(wrong==="wrong-index")assert.throws(()=>sender.acknowledge(o.transferId,1));
    else{sender.acknowledge(o.transferId,0);assert.throws(()=>sender.confirmDigest(o.transferId,"b".repeat(64)))}
    assert.equal(sender.state,"failed");
  }
  const {sender}=make(),o=await sender.prepare(input(data(FILE_CHUNK_BYTES+1)),true);sender.accept(o.transferId,true);
  sender.nextChunk();sender.acknowledge(o.transferId,0);sender.nextChunk();
  assert.throws(()=>sender.acknowledge(o.transferId,0));assert.equal(sender.state,"failed");
});
test("v4 actual WebCrypto digest cannot publish after membership abort or capability withdrawal", async()=>{
  const a=make(),pending=a.sender.prepare(input(data(MAX_FILE_BYTES)),true);
  a.revocation.abort();await assert.rejects(pending);assert.equal(a.sender.state,"closed");
  const b=make(),late=b.sender.prepare(input(data(MAX_FILE_BYTES)),true);
  b.capability.ready=false;await assert.rejects(late);assert.equal(b.sender.state,"closed");
  const c=make(),offer=await c.sender.prepare(input(data(2)),true);c.sender.accept(offer.transferId,true);
  c.revocation.abort();assert.throws(()=>c.sender.nextChunk());assert.equal(c.sender.state,"closed");
});

test("v4 sender rejects accessor input and cannot revive a sender closed during capture", async()=>{
  const {sender}=make();let touched=false;
  const value=input(data(2));
  Object.defineProperty(value,"name",{enumerable:true,get(){touched=true;sender.close();return "fixture.txt"}});
  await assert.rejects(sender.prepare(value,true));assert.equal(touched,false);assert.equal(sender.state,"failed");
  const second=make().sender, plain=input(data(2));
  const proxy=new Proxy(plain,{getOwnPropertyDescriptor(target,key){second.close();return Reflect.getOwnPropertyDescriptor(target,key)}});
  await assert.rejects(second.prepare(proxy,true));assert.equal(second.state,"closed");
});
