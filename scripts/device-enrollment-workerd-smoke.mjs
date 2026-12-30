/** Real local Miniflare/workerd + SQLite Durable Object device staging.
 * Synthetic operator/keys, .invalid dispatch only; no deployment/account/network. */
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import {isAbsolute,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {generateDeviceProofIdentity,signDeviceChallengeRequest,signDeviceGrantProof} from "../dist/collaboration/device-provisioning-proof.js";
const modulePath=process.env.MINIFLARE_MODULE;
if(!modulePath||!isAbsolute(modulePath)||process.env.UAP_DEVICE_WORKER_FIXTURE!=="1")throw Error("Explicit isolated local workerd fixture and trusted module required.");
const mod=await import(pathToFileURL(modulePath).href),Miniflare=mod.Miniflare??mod.default?.Miniflare;
const root=fileURLToPath(new URL("../dist/collaboration/",import.meta.url));
const modules=Object.fromEntries(await Promise.all(["cloudflare-signaling.js","device-enrollment.js","device-enrollment-invite.js","device-provisioning-proof.js","http-signaling-protocol.js","peer-sdp.js"].map(async file=>[file,{type:"esm",contents:await readFile(resolve(root,file),"utf8")}])));
const origin="https://uap-device-fixture.invalid",operator=randomBytes(32).toString("base64url");
export async function createDeviceWorkerFixture(enabled,rate,allowedOrigin="http://127.0.0.1:3000"){
 if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(allowedOrigin))throw Error("Only synthetic local UI origin");
 const worker=new Miniflare({host:"127.0.0.1",port:0,telemetry:{enabled:false},enableDevRegistry:false,logRequests:false,cf:false,
  workers:[{config:{name:"uap-device-fixture",compatibilityDate:"2026-12-26",workersDev:false,previewUrls:false,
   manifest:{mainModule:"cloudflare-signaling.js",modulesRoot:root,modules},
   env:{SIGNALING_OPERATOR_TOKEN:{type:"text",value:operator},SIGNALING_ALLOWED_ORIGIN:{type:"text",value:allowedOrigin},
    ...(enabled?{SIGNALING_DEVICE_PILOT:{type:"text",value:"staging"},SIGNALING_DEVICE_ORIGIN:{type:"text",value:origin}}:{}),
    ...(rate?{SIGNAL_LIMIT:{type:"rate-limit",namespace:"1001",simple:{limit:30,period:60}}}:{}),
    SIGNALING_MAILBOX:{type:"durable-object",worker:"uap-device-fixture",exportName:"SignalMailboxDurableObject"}},
   exports:{SignalMailboxDurableObject:{type:"durable-object",storage:"sqlite",state:"created"}}}}]});
 try{await worker.ready;}catch(e){await worker.dispose();throw e;}
 const call=(route,auth,body={},requestOrigin)=>worker.dispatchFetch(origin+"/v1/signaling/"+route,{method:"POST",
  headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer "+auth}:{}),...(requestOrigin?{Origin:requestOrigin}:{})},body:JSON.stringify(body)});
 return {worker,call,origin,operator,dispose:()=>worker.dispose()};
}
const expect=async(r,code,label)=>{assert.equal(r.status,code,label);return r;};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){try{
 const disabled=await createDeviceWorkerFixture(false,false);
 try{
  const key=await generateDeviceProofIdentity();
  await expect(await disabled.call("enroll-device",operator,key.identity),404,"feature default off");
  await expect(await disabled.call("grant",operator),201,"legacy grant available default off");
 }finally{await disabled.dispose();}
 const missingRate=await createDeviceWorkerFixture(true,false);
 try{await expect(await missingRate.call("enroll-device",operator,{}),404,"flag without rate binding off");}
 finally{await missingRate.dispose();}
 console.log("PASS real local Worker default-off routes, missing edge limiter fail-closed, legacy grant works");
 const f=await createDeviceWorkerFixture(true,true);
 try{
  const a=await generateDeviceProofIdentity(),b=await generateDeviceProofIdentity();
  await expect(await f.call("enroll-device",undefined,a.identity),403,"operator required");
  await expect(await f.call("enroll-device",operator,a.identity,"https://other-fixture.invalid"),403,"wrong browser Origin denied");
  const enrolledA=await(await expect(await f.call("enroll-device",operator,a.identity),201,"operator device A")).json();
  const enrolledB=await(await expect(await f.call("enroll-device",operator,b.identity),201,"operator device B")).json();
  assert.deepEqual(Object.keys(enrolledA),["deviceId"]);assert.notEqual(enrolledA.deviceId,enrolledB.deviceId);
  await expect(await f.call("enroll-device",operator,a.identity),403,"duplicate device key rejected");
  const requestChallenge=async(key,id)=>{
   const issuedAt=Date.now(),auth="uapd1_"+await signDeviceChallengeRequest(key.privateKey,origin,id,issuedAt);
   return {auth,body:{deviceId:id,issuedAt}};
  };
  const requestGrant=async(key,challenge)=>({body:challenge,auth:"uapd1_"+await signDeviceGrantProof(key.privateKey,challenge,origin,challenge.deviceId)});
  const ch=await requestChallenge(a,enrolledA.deviceId);
  const parallelCh=await Promise.all([f.call("device-challenge",ch.auth,ch.body),f.call("device-challenge",ch.auth,ch.body)]);
  assert.deepEqual(parallelCh.map(x=>x.status).sort((x,y)=>x-y),[201,403],"one challenge from same proof");
  const challenge=await parallelCh.find(x=>x.status===201).json();
  const wrong=await requestGrant(b,challenge);
  await expect(await f.call("device-grant",wrong.auth,wrong.body),403,"different key cannot grant");
  const proof=await requestGrant(a,challenge);
  const grants=await Promise.all([f.call("device-grant",proof.auth,proof.body),f.call("device-grant",proof.auth,proof.body)]);
  assert.deepEqual(grants.map(x=>x.status).sort((x,y)=>x-y),[201,403],"one grant from exact proof");
  const grant=await grants.find(x=>x.status===201).json();assert.match(grant.grant,/^uapg1_/);
  const wins=await Promise.all([f.call("create",grant.grant),f.call("create",grant.grant)]);
  assert.deepEqual(wins.map(x=>x.status).sort((x,y)=>x-y),[201,403],"atomic grant consume");
  const room=await wins.find(x=>x.status===201).json();
  async function secondGrant(key,id){
   await pause(5);const c=await requestChallenge(key,id),r=await expect(await f.call("device-challenge",c.auth,c.body),201,"second fresh challenge");
   const p=await requestGrant(key,await r.json());
   return (await(await expect(await f.call("device-grant",p.auth,p.body),201,"fresh grant")).json()).grant;
  }
  const unusedA=await secondGrant(a,enrolledA.deviceId),unusedB=await secondGrant(b,enrolledB.deviceId);
  await expect(await f.call("revoke-device",operator,{deviceId:enrolledA.deviceId}),200,"device specific revoke");
  await expect(await f.call("create",unusedA),403,"revoked unused grant denied");
  const other=await(await expect(await f.call("create",unusedB),201,"other device grant retained")).json();
  const stale=await requestChallenge(a,enrolledA.deviceId);
  await expect(await f.call("device-challenge",stale.auth,stale.body),403,"revoked device unavailable");
  // Existing owner capabilities remain valid; revoke only unused grants.
  await expect(await f.call("close",room.owner.token,{connectionId:room.owner.connectionId}),200,"existing owner room still closable");
  await expect(await f.call("close",other.owner.token,{connectionId:other.owner.connectionId}),200,"other room closable");
  const legacy=await(await expect(await f.call("grant",operator),201,"old operator grant compatible")).json();
  const legacyRoom=await(await expect(await f.call("create",legacy.grant),201,"legacy create works")).json();
  await expect(await f.call("close",legacyRoom.owner.token,{connectionId:legacyRoom.owner.connectionId}),200,"legacy close works");
  console.log("PASS real local workerd SQLite DO + edge rate limiter: operator enroll, exact signed challenge, concurrent one-use grant/create, isolated device revoke, active/other/legacy room compatibility");
 }finally{await f.dispose();}
}catch(error){console.error("Local device Worker fixture failed: "+String(error?.message??error));process.exitCode=1;}}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
