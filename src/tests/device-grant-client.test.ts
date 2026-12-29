import assert from "node:assert/strict";
import test from "node:test";
import {requestApprovedDeviceGrant,DeviceGrantClientError,type DeviceGrantRequest} from "../collaboration/device-grant-client.js";
import {makeDeviceGrantChallenge} from "../collaboration/device-provisioning-proof.js";
const origin="https://fixture-device.invalid",id="a".repeat(32),fp="b".repeat(64),sig="A".repeat(86),grant="uapg1_"+"A".repeat(43);
const metadata={origin,deviceId:id,fingerprint:fp,spki:"synthetic-public"};
const json=(value:unknown,status=201)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
function fixture(behavior:"ok"|"lost"|"wrong"|"duplicate"|"oversize"|"scope"="ok"){
 const calls:string[]=[];let signCount=0,readCount=0,proofCount=0;let challenged:unknown;
 const vault:DeviceGrantRequest["vault"]={
  async read(){readCount++;return behavior==="scope"&&readCount>=5?null:metadata;},
  async signChallengeRequest(o,f,i,t){assert.equal(o,origin);assert.equal(f,fp);assert.equal(i,id);assert.ok(Number.isSafeInteger(t));signCount++;return sig;},
  async sign(o,f,i,ch){assert.equal(o,origin);assert.equal(f,fp);assert.equal(i,id);assert.deepEqual(ch,challenged);proofCount++;return sig;},
 };
 const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const path=String(input);calls.push(path);
  assert.equal(init?.redirect,"error");assert.equal(init?.credentials,"omit");assert.equal(init?.headers&&new Headers(init.headers).get("Authorization"),"Bearer uapd1_"+sig);
  if(path.endsWith("/device-challenge")){
   const request=JSON.parse(String(init?.body));assert.equal(request.deviceId,id);
   assert.ok(Number.isSafeInteger(request.issuedAt));challenged=makeDeviceGrantChallenge(origin,id);
   if(behavior==="wrong")return json({...challenged as object,deviceId:"c".repeat(32)});
   if(behavior==="duplicate")return new Response('{"v":1,"v":1}',{status:201,headers:{"content-type":"application/json"}});
   if(behavior==="oversize")return new Response("x".repeat(5000),{status:201,headers:{"content-type":"application/json"}});
   return json(challenged);
  }
  assert.equal(path,origin+"/v1/signaling/device-grant");assert.deepEqual(JSON.parse(String(init?.body)),challenged);
  if(behavior==="lost")throw Error("private-fixture-response-should-not-escape");
  return json({grant,expiresAt:Date.now()+60_000});
 };
 return {vault,fetcher,calls,stats:()=>({signCount,proofCount,readCount})};
}
function reason(expected:string){return (e:unknown)=>e instanceof DeviceGrantClientError&&e.reason===expected&&!e.message.includes("private-fixture");}
test("explicit approved device client signs exactly the two staged routes, returns only a verified short grant",async()=>{
 const f=fixture(),result=await requestApprovedDeviceGrant({origin,deviceId:id,fingerprint:fp,vault:f.vault,fetcher:f.fetcher});
 assert.equal(result.grant,grant);assert.ok(result.expiresAt>Date.now());assert.deepEqual(f.calls,[origin+"/v1/signaling/device-challenge",origin+"/v1/signaling/device-grant"]);assert.equal(f.stats().proofCount,1);
});
test("invalid scope and duplicate, oversized, mismatched challenge never reach grant; no retries",async()=>{
 const initial=fixture();await assert.rejects(requestApprovedDeviceGrant({origin:origin+"/",deviceId:id,fingerprint:fp,vault:initial.vault,fetcher:initial.fetcher}),reason("scope"));assert.deepEqual(initial.calls,[]);
 for(const mode of ["wrong","duplicate","oversize"] as const){const f=fixture(mode);await assert.rejects(requestApprovedDeviceGrant({origin,deviceId:id,fingerprint:fp,vault:f.vault,fetcher:f.fetcher}),reason("challenge_unverified"));assert.equal(f.calls.length,1);assert.equal(f.stats().proofCount,0);}
});
test("lost grant and changed local identity suppress output rather than retrying or calling another origin",async()=>{
 for(const mode of ["lost","scope"] as const){const f=fixture(mode);await assert.rejects(requestApprovedDeviceGrant({origin,deviceId:id,fingerprint:fp,vault:f.vault,fetcher:f.fetcher}),reason("grant_unverified"));assert.equal(f.calls.length,2);}
 const f=fixture(),controller=new AbortController();controller.abort();await assert.rejects(requestApprovedDeviceGrant({origin,deviceId:id,fingerprint:fp,vault:f.vault,fetcher:f.fetcher,signal:controller.signal}),reason("scope"));assert.equal(f.calls.length,0);
});
