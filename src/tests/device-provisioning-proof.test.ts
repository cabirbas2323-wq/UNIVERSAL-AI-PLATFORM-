import assert from "node:assert/strict";
import test from "node:test";
import { DEVICE_PROOF_TTL_MS,generateDeviceProofIdentity,inspectDevicePublicIdentity,
  makeDeviceGrantChallenge,signDeviceGrantProof,verifyDeviceGrantProof } from "../collaboration/device-provisioning-proof.js";
const origin="https://signaling.example",id="a".repeat(32),at=1_800_000_000_000;
test("device proof public fingerprint and nonextractable local P256 key, exact challenge proof",async()=>{
  const device=await generateDeviceProofIdentity();
  assert.equal(device.privateKey.extractable,false);await assert.rejects(crypto.subtle.exportKey("pkcs8",device.privateKey));
  assert.deepEqual(await inspectDevicePublicIdentity(device.identity.spki),device.identity);
  const ch=makeDeviceGrantChallenge(origin,id,at),signed=await signDeviceGrantProof(device.privateKey,ch,origin,id,at+1);
  const request={challenge:ch,signature:signed,enrolledSpki:device.identity.spki,enrolledFingerprint:device.identity.fingerprint,expectedOrigin:origin,expectedDeviceId:id,now:at+2};
  assert.equal(await verifyDeviceGrantProof(request),true);
  // Signature verification intentionally does not consume state. The Worker
  // must make this exact challenge single-use in a storage transaction.
  assert.equal(await verifyDeviceGrantProof(request),true);
  assert.equal(await verifyDeviceGrantProof({...request,now:at+DEVICE_PROOF_TTL_MS}),false);
});
test("signature cannot move to another device, origin, nonce, key, expiry or action",async()=>{
  const [device,other]=await Promise.all([generateDeviceProofIdentity(),generateDeviceProofIdentity()]);
  const ch=makeDeviceGrantChallenge(origin,id,at),signature=await signDeviceGrantProof(device.privateKey,ch,origin,id,at);
  const r={challenge:ch,signature,enrolledSpki:device.identity.spki,enrolledFingerprint:device.identity.fingerprint,expectedOrigin:origin,expectedDeviceId:id,now:at+1};
  for(const invalid of [
    {...r,expectedOrigin:"https://different.example"},{...r,expectedDeviceId:"b".repeat(32)},
    {...r,challenge:{...ch,origin:"https://different.example"},expectedOrigin:"https://different.example"},
    {...r,challenge:{...ch,deviceId:"b".repeat(32)},expectedDeviceId:"b".repeat(32)},
    {...r,challenge:{...ch,nonce:makeDeviceGrantChallenge(origin,id,at).nonce}},
    {...r,challenge:{...ch,expiresAt:ch.expiresAt-1}},{...r,challenge:{...ch,action:"join"}},
    {...r,enrolledSpki:other.identity.spki,enrolledFingerprint:other.identity.fingerprint},
    {...r,enrolledFingerprint:other.identity.fingerprint},{...r,signature:signature+"="},
  ])assert.equal(await verifyDeviceGrantProof(invalid),false);
  await assert.rejects(signDeviceGrantProof(device.privateKey,ch,"https://different.example",id,at));
});
test("malformed device metadata, oversized/noncanonical encodings, wrong curve and accessors fail closed",async()=>{
  const device=await generateDeviceProofIdentity();
  for(const bad of ["http://signaling.example","https://signaling.example/path","https://signaling.example:443","https://x:y@signaling.example"])
    assert.throws(()=>makeDeviceGrantChallenge(bad,id,at));
  assert.throws(()=>makeDeviceGrantChallenge(origin,"short",at));
  await assert.rejects(inspectDevicePublicIdentity(device.identity.spki+"="));
  await assert.rejects(inspectDevicePublicIdentity("A".repeat(500)));
  const wrong=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-384"},true,["sign","verify"]);
  await assert.rejects(inspectDevicePublicIdentity(Buffer.from(await crypto.subtle.exportKey("spki",wrong.publicKey)).toString("base64url")));
  const ch=makeDeviceGrantChallenge(origin,id,at);
  let touched=false;const getter={...ch};Object.defineProperty(getter,"nonce",{enumerable:true,get(){touched=true;return ch.nonce}});
  await assert.rejects(signDeviceGrantProof(device.privateKey,getter,origin,id,at));
  assert.equal(touched,false);
});

test("proof verifier snapshots authority fields before async import and ignores getters",async()=>{
  const device=await generateDeviceProofIdentity(),other=await generateDeviceProofIdentity();
  const ch=makeDeviceGrantChallenge(origin,id,at);
  const signature=await signDeviceGrantProof(device.privateKey,ch,origin,id,at);
  const request={challenge:ch,signature,enrolledSpki:device.identity.spki,enrolledFingerprint:device.identity.fingerprint,expectedOrigin:origin,expectedDeviceId:id,now:at};
  const pending=verifyDeviceGrantProof(request);
  request.enrolledFingerprint=other.identity.fingerprint;request.expectedDeviceId="b".repeat(32);
  assert.equal(await pending,true,"verification uses the previously captured caller authority");
  const bad={...request,expectedDeviceId:id,enrolledFingerprint:device.identity.fingerprint};let touched=false;
  Object.defineProperty(bad,"enrolledSpki",{enumerable:true,get(){touched=true;return device.identity.spki}});
  assert.equal(await verifyDeviceGrantProof(bad),false);assert.equal(touched,false);
});
