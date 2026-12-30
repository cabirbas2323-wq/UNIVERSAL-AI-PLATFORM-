/** Explicit local-only integration of the operator helper and actual staging
 * Workerd/SQLite DO. The imported fixture also requires trusted Miniflare,
 * UAP_DEVICE_WORKER_FIXTURE=1 and a clean build. No external fetch or master
 * output, no real accounts or live deployment. */
import assert from "node:assert/strict";
import { administerDevice } from "./signaling-device-admin.mjs";
import { createDeviceWorkerFixture } from "./device-enrollment-workerd-smoke.mjs";
import { generateDeviceProofIdentity,signDeviceChallengeRequest,signDeviceEnrollmentInvite } from "../dist/collaboration/device-provisioning-proof.js";

let fixture;
try{
  fixture=await createDeviceWorkerFixture(true,true);
  const {origin,operator,worker}=fixture;
  const requests=[];
  const fetcher=async(url,options)=>{
    assert.ok(["enroll-device","revoke-device","issue-device-invite","revoke-device-invite"].some(route=>url===origin+"/v1/signaling/"+route),"fixed local fixture route");
    assert.equal(options.redirect,"error","redirect disabled");
    assert.equal(new Headers(options.headers).get("authorization"),"Bearer "+operator,"exact operator authorization");
    requests.push(url.split("/").at(-1));
    return worker.dispatchFetch(url,options);
  };
  const baseEnv={SIGNALING_ORIGIN:origin,SIGNALING_OPERATOR_TOKEN:operator};
  const first=await generateDeviceProofIdentity(),second=await generateDeviceProofIdentity();
  const envFor=identity=>({...baseEnv,SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:JSON.stringify({origin,...identity,deviceId:null})});
  const check=await administerDevice({mode:"check-enroll",env:envFor(first.identity),confirmOrigin:origin,fetcher});
  assert.deepEqual(check,{configured:true,networkChecked:false});assert.deepEqual(requests,[]);
  const a=await administerDevice({mode:"enroll",env:envFor(first.identity),confirmOrigin:origin,fetcher});
  const b=await administerDevice({mode:"enroll",env:envFor(second.identity),confirmOrigin:origin,fetcher});
  assert.deepEqual(Object.keys(a),["deviceId"]);assert.deepEqual(Object.keys(b),["deviceId"]);
  assert.match(a.deviceId,/^[a-f0-9]{32}$/);assert.match(b.deviceId,/^[a-f0-9]{32}$/);
  assert.notEqual(a.deviceId,b.deviceId,"separate approvals");
  const before=requests.length;
  await assert.rejects(administerDevice({mode:"enroll",env:envFor(first.identity),confirmOrigin:origin,fetcher}),/outcome is unknown/);
  assert.equal(requests.length,before+1,"duplicate rejected with no retry");
  const revokeEnv={...baseEnv,SIGNALING_DEVICE_ID:a.deviceId};
  assert.deepEqual(await administerDevice({mode:"check-revoke",env:revokeEnv,confirmOrigin:origin,fetcher}),{configured:true,networkChecked:false});
  assert.deepEqual(await administerDevice({mode:"revoke",env:revokeEnv,confirmOrigin:origin,fetcher}),{revoked:true});
  // Independent actual Worker proof: the revoked exact device can no longer
  // challenge; the other enrolled device still can. No room/grant mutation.
  const challenge=async(key,id)=>{
    const issuedAt=Date.now();
    const auth="uapd1_"+await signDeviceChallengeRequest(key.privateKey,origin,id,issuedAt);
    return fixture.call("device-challenge",auth,{deviceId:id,issuedAt});
  };
  assert.equal((await challenge(first,a.deviceId)).status,403);
  assert.equal((await challenge(second,b.deviceId)).status,201);
  assert.deepEqual(requests,["enroll-device","enroll-device","enroll-device","revoke-device"]);
  const third=await generateDeviceProofIdentity(),fourth=await generateDeviceProofIdentity();
  const invite=await administerDevice({mode:"issue-invite",env:envFor(third.identity),confirmOrigin:origin,fetcher});
  const signed={...third.identity,signature:await signDeviceEnrollmentInvite(third.privateKey,origin,invite.invitation,third.identity.fingerprint)};
  const redeemed=await fixture.call("redeem-device-invite",invite.invitation,signed);
  assert.equal(redeemed.status,201);const enrolled=await redeemed.json();
  assert.equal((await challenge(third,enrolled.deviceId)).status,201);
  const canceled=await administerDevice({mode:"issue-invite",env:envFor(fourth.identity),confirmOrigin:origin,fetcher});
  const canceledEnv={...baseEnv,SIGNALING_ENROLLMENT_INVITE:canceled.invitation};
  assert.deepEqual(await administerDevice({mode:"check-revoke-invite",env:canceledEnv,confirmOrigin:origin,fetcher}),{configured:true,networkChecked:false});
  assert.deepEqual(await administerDevice({mode:"revoke-invite",env:canceledEnv,confirmOrigin:origin,fetcher}),{revoked:true});
  assert.equal((await fixture.call("redeem-device-invite",canceled.invitation,{...fourth.identity,signature:await signDeviceEnrollmentInvite(fourth.privateKey,origin,canceled.invitation,fourth.identity.fingerprint)})).status,403);
  assert.deepEqual(requests.slice(4),["issue-device-invite","issue-device-invite","revoke-device-invite"]);
  console.log("PASS local Workerd + SQLite DO operator CLI helper: no-network check, origin-bound P-256 enrollment, duplicate rejected without retry, exact device revoke, other device remains approved; fingerprint-only issue/redeem and revoke verified.");
}catch{
  // Do not print fixture errors; may include request or credentials.
  console.error("Local signaling device admin Workerd fixture failed.");process.exitCode=1;
}finally{await fixture?.dispose();}
