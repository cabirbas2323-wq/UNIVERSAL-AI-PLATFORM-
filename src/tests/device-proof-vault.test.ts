import assert from "node:assert/strict";
import { test } from "node:test";
import { createBrowserDeviceProofVault } from "../collaboration/device-proof-vault.js";
import { makeDeviceGrantChallenge } from "../collaboration/device-provisioning-proof.js";

const origin = "https://fixture.invalid", id = "a".repeat(32), fingerprint = "b".repeat(64);
test("browser proof vault is lazy, rejects noncanonical scope, and cannot create persistent identity in Node", async () => {
  const vault = createBrowserDeviceProofVault();
  for (const value of ["http://fixture.invalid", "https://fixture.invalid/", "https://fixture.invalid/path", "https://user@fixture.invalid"]) {
    await assert.rejects(vault.read(value), /invalid or unavailable/);
    await assert.rejects(vault.create(value), /invalid or unavailable/);
  }
  await assert.rejects(vault.create(origin), /invalid or unavailable/);
  await assert.rejects(vault.read(origin), /invalid or unavailable/);
});
test("approved challenge rejects cross-origin, wrong ID, extension or getters before storage", async () => {
  const vault = createBrowserDeviceProofVault();
  const challenge = makeDeviceGrantChallenge(origin, id);
  let got = false;
  const getter = { ...challenge };
  Object.defineProperty(getter, "nonce", { enumerable: true, get() { got = true; return challenge.nonce; } });
  for (const value of [getter, { ...challenge, extra: true }, { ...challenge, origin: "https://other.invalid" }, { ...challenge, deviceId: "c".repeat(32) }]) {
    await assert.rejects(vault.sign(origin, fingerprint, id, value), /invalid or unavailable/);
  }
  assert.equal(got, false);
});

test("device challenge request requires exact local scope and a fresh explicit timestamp before storage",async()=>{
  const vault=createBrowserDeviceProofVault();
  const now=Date.now();
  for(const issuedAt of [now-30_000,now+1000,-1,NaN,Infinity,1.5]){
    await assert.rejects(vault.signChallengeRequest(origin,fingerprint,id,issuedAt),/invalid or unavailable/);
  }
  await assert.rejects(vault.signChallengeRequest(origin,fingerprint,id,Date.now()),/invalid or unavailable/);
  await assert.rejects(vault.signChallengeRequest("http://fixture.invalid",fingerprint,id,Date.now()),/invalid or unavailable/);
});
