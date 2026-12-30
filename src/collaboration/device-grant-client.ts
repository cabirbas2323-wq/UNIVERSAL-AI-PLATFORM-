/** Explicit browser-local staging flow for an already operator-approved device.
 * No enrollment authority, auto discovery, operator credential or persistence. */
import type { BrowserDeviceProofVault, BrowserDeviceProofMetadata } from "./device-proof-vault.js";
import type { DeviceGrantChallenge } from "./device-provisioning-proof.js";

const MAX_BODY=4096, TIMEOUT=15_000, GRANT_TTL=5*60_000, CHALLENGE_TTL=60_000;
const canonicalNonce=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const canonicalSignature=/^[A-Za-z0-9_-]{85}[AQgw]$/;
const canonicalGrant=/^uapg1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const hexId=/^[a-f0-9]{32}$/,fingerprint=/^[a-f0-9]{64}$/;
type Failure="scope"|"unavailable"|"challenge_unverified"|"grant_unverified";
export class DeviceGrantClientError extends Error {
  constructor(readonly reason:Failure){super("Approved device grant could not be verified.");this.name="DeviceGrantClientError";}
}
export interface DeviceGrantRequest {
  readonly origin:string;
  readonly deviceId:string;
  readonly fingerprint:string;
  readonly vault:Pick<BrowserDeviceProofVault,"read"|"sign"|"signChallengeRequest">;
  readonly signal?:AbortSignal;
  readonly fetcher?:typeof fetch;
}
export interface DeviceScopedGrant {readonly grant:string;readonly expiresAt:number}
function reject(reason:Failure):never{throw new DeviceGrantClientError(reason);}
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>Boolean(v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v as object,k)));
function validOrigin(origin:unknown):origin is string {
 if(typeof origin!=="string"||origin.length>253)return false;
 try{const u=new URL(origin);return u.protocol==="https:"&&u.origin===origin&&!u.username&&!u.password;}catch{return false;}
}
function matches(m:BrowserDeviceProofMetadata|null,origin:string,id:string,fp:string){
 return m!==null&&m.origin===origin&&m.deviceId===id&&m.fingerprint===fp;
}
function validTime(value:unknown,maximum:number):value is number {
 return typeof value==="number"&&Number.isSafeInteger(value)&&value>Date.now()&&value<=Date.now()+maximum;
}
function wait<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,rejectWait)=>{
  const abort=()=>{cleanup();rejectWait(new Error("Aborted"));};
  const cleanup=()=>signal.removeEventListener("abort",abort);
  if(signal.aborted){void work.catch(()=>{});abort();return;}
  signal.addEventListener("abort",abort,{once:true});
  work.then(v=>{cleanup();resolve(v);},e=>{cleanup();rejectWait(e);});
 });
}
// Both response shapes are flat primitive records. Reject duplicate decoded
// JSON keys before interpreting a signed challenge even if a malformed
// endpoint sends last-key-wins JSON.
function flatJson(text:string):unknown{
 const parsed:unknown=JSON.parse(text);
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||Object.values(parsed).some(v=>v!==null&&typeof v==="object"))throw Error("Response shape");
 const keys=new Set<string>();
 for(let i=0;i<text.length;i++){
  if(text[i]!==String.fromCharCode(34))continue;
  const start=i;
  for(i++;i<text.length;i++){if(text[i]===String.fromCharCode(92))i++;else if(text[i]===String.fromCharCode(34))break;}
  let next=i+1;while(next<text.length&&/[ \t\r\n]/.test(text[next]))next++;
  if(text[next]===":"){const key:string=JSON.parse(text.slice(start,i+1));if(keys.has(key))throw Error("Duplicate key");keys.add(key);}
 }
 return parsed;
}
async function readJson(response:Response,signal:AbortSignal):Promise<unknown>{
 const content=response.headers.get("content-type"),length=response.headers.get("content-length");
 if(response.status!==201||response.redirected||!content||!/^application\/json(?:\s*;|$)/i.test(content)||
   (length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BODY))||!response.body)throw Error("Response");
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let n=0,complete=false;
 try{
  for(;;){const item=await wait(reader.read(),signal);if(item.done){complete=true;break;}
   n+=item.value.length;if(n>MAX_BODY)throw Error("Response");chunks.push(item.value);}
  const bytes=new Uint8Array(n);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return flatJson(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
 }finally{if(!complete)void reader.cancel().catch(()=>{});else reader.releaseLock();}
}

/** One explicit challenge + grant attempt. No automatic retry, redirect,
 * localStorage or operator token. On a lost grant response success is unknown. */
export async function requestApprovedDeviceGrant(input:DeviceGrantRequest):Promise<DeviceScopedGrant>{
 const {origin,deviceId,fingerprint:fp,vault,signal:outer,fetcher=globalThis.fetch}=input;
 if(!validOrigin(origin)||typeof deviceId!=="string"||!hexId.test(deviceId)||typeof fp!=="string"||!fingerprint.test(fp)||typeof fetcher!=="function"||outer?.aborted)reject("scope");
 const controller=new AbortController(),signal=controller.signal;
 const abort=()=>controller.abort();
 outer?.addEventListener("abort",abort,{once:true});if(outer?.aborted)abort();
 const timer=setTimeout(abort,TIMEOUT);
 let phase:Failure="unavailable";
 async function check(){
  signal.throwIfAborted();
  if(!matches(await wait(vault.read(origin),signal),origin,deviceId,fp))reject("scope");
  signal.throwIfAborted();
 }
 async function post(route:"device-challenge"|"device-grant",signature:string,body:object){
  if(typeof signature!=="string"||!canonicalSignature.test(signature))throw Error("Signature");
  const response=await wait(fetcher(origin+"/v1/signaling/"+route,{
   method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer uapd1_"+signature},
   body:JSON.stringify(body),signal,redirect:"error",credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",
  }),signal);
  return readJson(response,signal);
 }
 try{
  await check();
  const issuedAt=Date.now();
  const requestSignature=await wait(vault.signChallengeRequest(origin,fp,deviceId,issuedAt),signal);
  await check();
  phase="challenge_unverified";
  const raw=await post("device-challenge",requestSignature,{deviceId,issuedAt});
  if(!exact(raw,["v","action","origin","deviceId","nonce","expiresAt"])||raw.v!==1||raw.action!=="create-grant"||raw.origin!==origin||
     raw.deviceId!==deviceId||typeof raw.nonce!=="string"||!canonicalNonce.test(raw.nonce)||!validTime(raw.expiresAt,CHALLENGE_TTL))throw Error("Challenge");
  const challenge:DeviceGrantChallenge=Object.freeze({v:1,action:"create-grant",origin,deviceId,nonce:raw.nonce,expiresAt:raw.expiresAt});
  await check();
  const proof=await wait(vault.sign(origin,fp,deviceId,challenge),signal);
  await check();
  phase="grant_unverified";
  const result=await post("device-grant",proof,challenge);
  if(!exact(result,["grant","expiresAt"])||typeof result.grant!=="string"||!canonicalGrant.test(result.grant)||!validTime(result.expiresAt,GRANT_TTL))throw Error("Grant");
  await check();
  if(!validTime(result.expiresAt,GRANT_TTL))throw Error("Expired");
  return Object.freeze({grant:result.grant,expiresAt:result.expiresAt});
 }catch(error){
  if(phase==="unavailable"&&error instanceof DeviceGrantClientError&&error.reason==="scope")throw error;
  return reject(phase);
 }finally{clearTimeout(timer);outer?.removeEventListener("abort",abort);}
}

const canonicalEnrollmentInvite=/^uapi1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export class DeviceEnrollmentInviteClientError extends Error {
  constructor(readonly reason:"scope"|"unavailable"|"redeem_unverified"){
    super("Approved device enrollment invitation could not be verified.");
    this.name="DeviceEnrollmentInviteClientError";
  }
}
export interface DeviceEnrollmentInviteRequest {
  readonly origin:string;
  readonly fingerprint:string;
  readonly invitation:string;
  readonly vault:Pick<BrowserDeviceProofVault,"read"|"signEnrollmentInvite">;
  readonly signal?:AbortSignal;
  readonly fetcher?:typeof fetch;
}
/** One explicit redemption against the exact approved HTTPS origin. A
 * successful response is only a remote approval ID; local bind is separate.
 * No operator bearer, secret persistence, automatic retry or room creation. */
export async function requestDeviceEnrollmentInvite(input:DeviceEnrollmentInviteRequest):Promise<{readonly deviceId:string}> {
  const {origin,fingerprint:fp,invitation,vault,signal:outer,fetcher=globalThis.fetch}=input;
  const fail=(reason:"scope"|"unavailable"|"redeem_unverified"):never=>{throw new DeviceEnrollmentInviteClientError(reason);};
  if(!validOrigin(origin)||typeof fp!=="string"||!fingerprint.test(fp)||typeof invitation!=="string"||
      !canonicalEnrollmentInvite.test(invitation)||typeof fetcher!=="function"||outer?.aborted)fail("scope");
  const controller=new AbortController(),signal=controller.signal;
  const abort=()=>controller.abort();
  outer?.addEventListener("abort",abort,{once:true});if(outer?.aborted)abort();
  const timer=setTimeout(abort,TIMEOUT);
  let dispatched=false;
  async function readUnbound() {
    signal.throwIfAborted();
    const metadata=await wait(vault.read(origin),signal);
    if(!metadata||metadata.origin!==origin||metadata.fingerprint!==fp||metadata.deviceId!==null||
        typeof metadata.spki!=="string"||! /^[A-Za-z0-9_-]{1,342}$/.test(metadata.spki))return fail("scope");
    signal.throwIfAborted();return metadata;
  }
  try {
    const before=await readUnbound();
    const signature=await wait(vault.signEnrollmentInvite(origin,fp,invitation),signal);
    if(typeof signature!=="string"||!canonicalSignature.test(signature))return fail("scope");
    const after=await readUnbound();
    if(before.spki!==after.spki)return fail("scope");
    dispatched=true;
    const response=await wait(fetcher(origin+"/v1/signaling/redeem-device-invite",{
      method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+invitation},
      body:JSON.stringify({spki:before.spki,fingerprint:fp,signature}),signal,redirect:"error",credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",
    }),signal);
    const result=await readJson(response,signal);
    if(!exact(result,["deviceId"])||typeof result.deviceId!=="string"||!hexId.test(result.deviceId))return fail("redeem_unverified");
    const final=await readUnbound();
    if(final.spki!==before.spki)return fail("redeem_unverified");
    return Object.freeze({deviceId:result.deviceId});
  }catch(error){
    if(dispatched)return fail("redeem_unverified");
    if(error instanceof DeviceEnrollmentInviteClientError&&error.reason==="scope")throw error;
    return fail("unavailable");
  }finally{clearTimeout(timer);outer?.removeEventListener("abort",abort);}
}
