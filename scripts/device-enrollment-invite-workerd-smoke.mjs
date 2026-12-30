/** Synthetic isolated Workerd + SQLite DO proof, no live URLs or credentials.
 * Requires the same trusted local Miniflare fixture as device-enrollment-workerd-smoke. */
import assert from "node:assert/strict";
import { createDeviceWorkerFixture } from "./device-enrollment-workerd-smoke.mjs";
import { generateDeviceProofIdentity, signDeviceEnrollmentInvite, signDeviceChallengeRequest, signDeviceGrantProof } from "../dist/collaboration/device-provisioning-proof.js";

const issueRoute="issue-device-invite",redeemRoute="redeem-device-invite",revokeRoute="revoke-device-invite";
const check=async (response,status,label)=>{assert.equal(response.status,status,label);return response;};
let fixture;
try {
  for(const [enabled,rate] of [[false,false],[true,false]]){
    fixture=await createDeviceWorkerFixture(enabled,rate);
    const key=await generateDeviceProofIdentity();
    for(const route of [issueRoute,redeemRoute,revokeRoute])
      await check(await fixture.call(route,fixture.operator,{fingerprint:key.identity.fingerprint}),404,"disabled without explicit staging edge gate");
    await check(await fixture.call("grant",fixture.operator),201,"legacy operator grant remains enabled");
    await fixture.dispose();fixture=undefined;
  }
  fixture=await createDeviceWorkerFixture(true,true);
  const {origin,operator,call}=fixture, a=await generateDeviceProofIdentity(),b=await generateDeviceProofIdentity();
  await check(await call(issueRoute,undefined,{fingerprint:a.identity.fingerprint}),403,"operator required");
  const issued=await (await check(await call(issueRoute,operator,{fingerprint:a.identity.fingerprint}),201,"fingerprint-specific invite")).json();
  const other=await (await check(await call(issueRoute,operator,{fingerprint:b.identity.fingerprint}),201,"second invite")).json();
  const body=async (key,inv,fingerprint=key.identity.fingerprint,target=origin)=>({
    ...key.identity,fingerprint,signature:await signDeviceEnrollmentInvite(key.privateKey,target,inv,fingerprint)
  });
  await check(await call(redeemRoute,issued.invitation,await body(b,issued.invitation,a.identity.fingerprint)),403,"wrong proof key");
  await check(await call(redeemRoute,issued.invitation,await body(a,issued.invitation,a.identity.fingerprint,"https://other.invalid")),403,"wrong proof origin");
  await check(await call(redeemRoute,issued.invitation,await body(a,other.invitation)),403,"wrong invitation proof");
  await check(await call("create",issued.invitation),403,"enrollment bearer is not a create capability");
  const selected=await body(a,issued.invitation);
  const race=await Promise.all([call(redeemRoute,issued.invitation,selected),call(redeemRoute,issued.invitation,selected)]);
  assert.deepEqual(race.map(r=>r.status).sort((x,y)=>x-y),[201,403],"one atomic enrollment");
  const {deviceId}=await race.find(r=>r.ok).json();
  await check(await call(redeemRoute,issued.invitation,selected),403,"replay denied");
  await check(await call(revokeRoute,operator,{invitation:other.invitation}),200,"operator revoke");
  await check(await call(redeemRoute,other.invitation,await body(b,other.invitation)),403,"revoked invite denied");
  const issuedAt=Date.now(),auth="uapd1_"+await signDeviceChallengeRequest(a.privateKey,origin,deviceId,issuedAt);
  const challenge=await (await check(await call("device-challenge",auth,{deviceId,issuedAt}),201,"approved device proof")).json();
  const signed="uapd1_"+await signDeviceGrantProof(a.privateKey,challenge,origin,deviceId);
  const grant=await (await check(await call("device-grant",signed,challenge),201,"scoped grant")).json();
  const room=await (await check(await call("create",grant.grant),201,"normal room creation without operator credential")).json();
  await check(await call("create",grant.grant),403,"one-use room grant");
  await check(await call("close",room.owner.token,{connectionId:room.owner.connectionId}),200,"owner close");
  await check(await call("revoke-device",operator,{deviceId}),200,"approved device revoke");
  await check(await call(redeemRoute,issued.invitation,selected),403,"old invitation cannot restore revoked device");
  console.log("PASS local Workerd/SQLite DO invite pilot: default-off and limiter gate, operator-specific fingerprint, wrong key/origin/invitation rejected, concurrent one-use proof, replay/revoke, no-operator grant/create/close, old code cannot restore revoked device.");
} catch {
  console.error("Local Workerd device enrollment invitation fixture failed.");
  process.exitCode=1;
} finally {await fixture?.dispose();}
