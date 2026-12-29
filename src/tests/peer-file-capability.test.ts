import assert from "node:assert/strict";
import test from "node:test";
import {FILE_CAPABILITY_TTL_MS,FileCapabilityNegotiatorV4} from "../collaboration/peer-file-share-contract.js";

const pair="a".repeat(32),offerNonce="A".repeat(22),acceptNonce=Buffer.alloc(16,1).toString("base64url"),start=1_800_000_000_000;

test("v4 file capability requires a three-step, scope-bound explicit bilateral opt-in",()=>{
  const sender=new FileCapabilityNegotiatorV4(pair,"owner"),receiver=new FileCapabilityNegotiatorV4(pair,"guest");
  const offer=sender.offer(offerNonce,start);
  assert.equal(sender.ready,false);assert.equal(receiver.ready,false);
  assert.throws(()=>sender.offer("C".repeat(22),start+1));
  const accept=receiver.answer(offer,true,acceptNonce,start+1);
  assert.equal(receiver.state,"awaiting-confirm");assert.equal(receiver.ready,false);
  const confirm=sender.confirm(accept,start+2);
  assert.equal(sender.ready,true);assert.equal(confirm?.step,"confirm");assert.equal(receiver.ready,false);
  receiver.finish(confirm,start+3);
  assert.equal(receiver.ready,true);
  assert.throws(()=>receiver.answer(offer,true,"D".repeat(22),start+4),/invalid/);
  assert.throws(()=>sender.confirm(accept,start+4),/unavailable/);
  assert.throws(()=>receiver.finish(confirm,start+4),/unavailable/);
});

test("v4 peer decline never enables a file capability",()=>{
  const sender=new FileCapabilityNegotiatorV4(pair,"owner"),receiver=new FileCapabilityNegotiatorV4(pair,"guest");
  const offer=sender.offer(offerNonce,start);
  const reject=receiver.answer(offer,false,"",start+1);
  assert.equal(reject.step,"reject");assert.equal(receiver.ready,false);
  assert.equal(sender.confirm(reject,start+2),null);
  assert.equal(sender.state,"rejected");assert.equal(sender.ready,false);
});

test("v4 negotiation rejects scope, role, nonce, version and expiry mismatch",()=>{
  const sender=new FileCapabilityNegotiatorV4(pair,"owner"),offer=sender.offer(offerNonce,start);
  const receiver=new FileCapabilityNegotiatorV4("b".repeat(32),"guest");
  assert.throws(()=>receiver.answer(offer,true,acceptNonce,start+1),/invalid/);
  assert.throws(()=>new FileCapabilityNegotiatorV4(pair,"other" as "guest"));
  const late=new FileCapabilityNegotiatorV4(pair,"guest");
  assert.throws(()=>late.answer(offer,true,acceptNonce,start+FILE_CAPABILITY_TTL_MS),/invalid/);
  const receiver2=new FileCapabilityNegotiatorV4(pair,"guest");
  assert.throws(()=>receiver2.answer({...offer,role:"guest"},true,acceptNonce,start+1),/invalid/);
  assert.throws(()=>receiver2.answer({...offer,v:3},true,acceptNonce,start+1),/invalid/);
  assert.throws(()=>receiver2.answer({...offer,expiresAt:start+FILE_CAPABILITY_TTL_MS+2},true,acceptNonce,start+1),/invalid/);
  assert.throws(()=>receiver2.answer(offer,true,offerNonce,start+1),/nonce/);
});

test("v4 accept and final confirm are replay-resistant and close retires readiness",()=>{
  const sender=new FileCapabilityNegotiatorV4(pair,"owner"),receiver=new FileCapabilityNegotiatorV4(pair,"guest");
  const offer=sender.offer(offerNonce,start),accept=receiver.answer(offer,true,acceptNonce,start+1);
  assert.throws(()=>receiver.answer(offer,true,"C".repeat(22),start+2));
  const confirm=sender.confirm(accept,start+2);
  assert.throws(()=>receiver.finish({...confirm,acceptNonce:"C".repeat(22)},start+3),/invalid/);
  receiver.finish(confirm,start+3);
  sender.close();receiver.close();
  assert.equal(sender.ready,false);assert.equal(receiver.ready,false);
  assert.equal(sender.state,"closed");
  assert.throws(()=>receiver.finish(confirm,start+4),/unavailable/);
});

test("expired capability is retired and cannot be revived by a clock value before expiry",()=>{
  const sender=new FileCapabilityNegotiatorV4(pair,"owner"),receiver=new FileCapabilityNegotiatorV4(pair,"guest");
  const offer=sender.offer(offerNonce,start),accept=receiver.answer(offer,true,acceptNonce,start+1);
  assert.throws(()=>sender.confirm(accept,start+FILE_CAPABILITY_TTL_MS),/expired/);
  assert.equal(sender.state,"expired");
  assert.throws(()=>sender.confirm(accept,start+2),/unavailable/);
});

test("local clock rollback retires a pending negotiation",()=>{
  const sender=new FileCapabilityNegotiatorV4(pair,"owner"),receiver=new FileCapabilityNegotiatorV4(pair,"guest");
  const offer=sender.offer(offerNonce,start),accept=receiver.answer(offer,true,acceptNonce,start+5);
  const confirm=sender.confirm(accept,start+6);
  assert.throws(()=>receiver.finish(confirm,start+4),/backwards/);
  assert.equal(receiver.state,"expired");assert.equal(receiver.ready,false);
});


test("v4 capability rejects noncanonical nonce aliases and accessor steps without invoking them",()=>{
  const sender=new FileCapabilityNegotiatorV4(pair,"owner");
  assert.throws(()=>sender.offer("A".repeat(21)+"B",start),/unavailable/);
  const valid=new FileCapabilityNegotiatorV4(pair,"owner");
  const offer=valid.offer(offerNonce,start);
  const receiver=new FileCapabilityNegotiatorV4(pair,"guest");
  const accept=receiver.answer(offer,true,"A".repeat(21)+"Q",start+1);
  let touched=false;
  const bad={...accept};
  Object.defineProperty(bad,"step",{enumerable:true,get(){touched=true;return "accept"}});
  assert.throws(()=>valid.confirm(bad,start+2),/invalid/);
  assert.equal(touched,false);
  assert.equal(valid.state,"offered");
});
