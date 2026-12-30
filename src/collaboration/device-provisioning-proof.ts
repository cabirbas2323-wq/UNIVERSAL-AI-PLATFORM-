/** Experimental device proof primitive for an operator-approved signaling
 * pilot. No enrollment, credential storage, grant issuance or network route.
 * A valid signature is NOT authorization; the Worker must separately check
 * approved device state and consume the exact issued challenge atomically. */
export const DEVICE_PROOF_TTL_MS = 60_000;
export const DEVICE_PROOF_DOMAIN = "uap-device-grant-proof-v1";
export type DeviceGrantChallenge = Readonly<{
  v: 1; action: "create-grant"; origin: string; deviceId: string;
  nonce: string; expiresAt: number;
}>;
export type DevicePublicIdentity = Readonly<{ spki: string; fingerprint: string }>;
const encoder = new TextEncoder();
const FIELDS = ["v","action","origin","deviceId","nonce","expiresAt"] as const;

function fail(): never { throw new Error("Device provisioning proof invalid or unavailable."); }
function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
}
function decode(value:unknown, max:number, expected?:number):Uint8Array<ArrayBuffer>{
  if(typeof value!=="string"||!value.length||value.length>Math.ceil(max*4/3)||
    !/^[A-Za-z0-9_-]+$/.test(value)||value.length%4===1)return fail();
  try {
    const bytes=Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")),x=>x.charCodeAt(0));
    if(bytes.length>max||(expected!==undefined&&bytes.length!==expected)||encode(bytes)!==value)return fail();
    return bytes;
  }catch{return fail();}
}
function origin(value:unknown):value is string {
  if(typeof value!=="string"||value.length>253)return false;
  try {const url=new URL(value);return url.protocol==="https:"&&url.origin===value&&!url.username&&!url.password;}catch{return false;}
}
function deviceId(value:unknown):value is string { return typeof value==="string"&&/^[a-f0-9]{32}$/.test(value); }
function hex(bytes:Uint8Array):string {return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function challenge(value:unknown,now:number):DeviceGrantChallenge {
  try {
    if(typeof value!=="object"||value===null||Array.isArray(value)||!Number.isSafeInteger(now)||now<0)return fail();
    const proto=Object.getPrototypeOf(value),keys=Reflect.ownKeys(value);
    if((proto!==Object.prototype&&proto!==null)||keys.length!==FIELDS.length||
      keys.some(k=>typeof k!=="string"||!FIELDS.includes(k as typeof FIELDS[number])))return fail();
    const record:Record<string,unknown>=Object.create(null);
    for(const key of FIELDS){const descriptor=Object.getOwnPropertyDescriptor(value,key);
      if(!descriptor||!("value" in descriptor)||!descriptor.enumerable)return fail();record[key]=descriptor.value;}
    if(record.v!==1||record.action!=="create-grant"||!origin(record.origin)||!deviceId(record.deviceId)||
      typeof record.nonce!=="string"||!Number.isSafeInteger(record.expiresAt))return fail();
    decode(record.nonce,32,32).fill(0);
    const expiresAt=record.expiresAt as number;
    if(expiresAt<=now||expiresAt-now>DEVICE_PROOF_TTL_MS)return fail();
    return Object.freeze({v:1,action:"create-grant",origin:record.origin,deviceId:record.deviceId,nonce:record.nonce,expiresAt});
  }catch{return fail();}
}
function canonical(ch:DeviceGrantChallenge):Uint8Array<ArrayBuffer>{
  return encoder.encode(JSON.stringify([DEVICE_PROOF_DOMAIN,ch.v,ch.action,ch.origin,ch.deviceId,ch.nonce,ch.expiresAt]));
}
export function makeDeviceGrantChallenge(ownerOrigin:string,id:string,now=Date.now()):DeviceGrantChallenge{
  if(!origin(ownerOrigin)||!deviceId(id)||!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+DEVICE_PROOF_TTL_MS))return fail();
  return Object.freeze({v:1,action:"create-grant",origin:ownerOrigin,deviceId:id,
    nonce:encode(crypto.getRandomValues(new Uint8Array(32))),expiresAt:now+DEVICE_PROOF_TTL_MS});
}
async function publicKey(spki:unknown):Promise<{key:CryptoKey;identity:DevicePublicIdentity}>{
  const encoded=decode(spki,256);
  try{
    const key=await crypto.subtle.importKey("spki",encoded,{name:"ECDSA",namedCurve:"P-256"},true,["verify"]);
    const canonicalSpki=new Uint8Array(await crypto.subtle.exportKey("spki",key));
    const canonicalText=encode(canonicalSpki);
    if(canonicalText!==spki)return fail();
    const fingerprint=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",canonicalSpki)));
    return {key,identity:Object.freeze({spki:canonicalText,fingerprint})};
  }catch{return fail();}
  finally{encoded.fill(0);}
}
/** Operator enrollment candidate validation. Do not enroll automatically. */
export async function inspectDevicePublicIdentity(spki:unknown):Promise<DevicePublicIdentity>{
  return (await publicKey(spki)).identity;
}
export async function generateDeviceProofIdentity():Promise<Readonly<{identity:DevicePublicIdentity;privateKey:CryptoKey}>>{
  // Non-extractable private key, only public SPKI leaves this caller.
  const keys=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  const identity=await inspectDevicePublicIdentity(encode(new Uint8Array(await crypto.subtle.exportKey("spki",keys.publicKey))));
  return Object.freeze({identity,privateKey:keys.privateKey});
}
/** Caller must show the trusted signaling origin and exact device enrollment. */
export async function signDeviceGrantProof(key:CryptoKey,input:unknown,expectedOrigin:string,expectedDeviceId:string,now=Date.now()):Promise<string>{
  const ch=challenge(input,now);
  if(ch.origin!==expectedOrigin||ch.deviceId!==expectedDeviceId||key.type!=="private"||key.extractable||
    key.algorithm.name!=="ECDSA"||(key.algorithm as EcKeyAlgorithm).namedCurve!=="P-256"||
    !key.usages.includes("sign"))return fail();
  const signature=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,canonical(ch)));
  if(signature.length!==64)return fail();
  return encode(signature);
}
/** Verification binds exact expected origin/device and the operator-enrolled
 * public key fingerprint. The caller MUST check expiry again and atomically
 * consume the stored issued nonce before any grant creation. */
export async function verifyDeviceGrantProof(input:Readonly<{
  challenge:unknown; signature:unknown; enrolledSpki:unknown; enrolledFingerprint:unknown;
  expectedOrigin:string; expectedDeviceId:string; now:number;
}>):Promise<boolean>{
  try {
    const fields=["challenge","signature","enrolledSpki","enrolledFingerprint","expectedOrigin","expectedDeviceId","now"];
    const proto=Object.getPrototypeOf(input),keys=Reflect.ownKeys(input);
    if((proto!==Object.prototype&&proto!==null)||keys.length!==fields.length||
      keys.some(key=>typeof key!=="string"||!fields.includes(key)))return false;
    const captured:Record<string,unknown>=Object.create(null);
    for(const key of fields){
      const descriptor=Object.getOwnPropertyDescriptor(input,key);
      if(!descriptor||!("value" in descriptor)||!descriptor.enumerable)return false;
      captured[key]=descriptor.value;
    }
    const {expectedOrigin,expectedDeviceId,enrolledSpki,enrolledFingerprint,signature,now}=captured;
    if(!origin(expectedOrigin)||!deviceId(expectedDeviceId)||typeof now!=="number"||
       typeof enrolledFingerprint!=="string"||!/^[a-f0-9]{64}$/.test(enrolledFingerprint))return false;
    const ch=challenge(captured.challenge,now);
    if(ch.origin!==expectedOrigin||ch.deviceId!==expectedDeviceId)return false;
    const sig=decode(signature,64,64);
    try{
      const enrolled=await publicKey(enrolledSpki);
      if(enrolled.identity.fingerprint!==enrolledFingerprint)return false;
      return await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},enrolled.key,sig,canonical(ch));
    }finally{sig.fill(0);}
  }catch{return false;}
}

function requestBytes(target:string,id:string,issuedAt:number):Uint8Array<ArrayBuffer> {
  if(!origin(target)||!deviceId(id)||!Number.isSafeInteger(issuedAt)||issuedAt<0)return fail();
  return encoder.encode(JSON.stringify(["uap-device-challenge-request-v1","create-grant",target,id,issuedAt]));
}
export async function signDeviceChallengeRequest(key:CryptoKey,target:string,id:string,issuedAt=Date.now()):Promise<string>{
  if(key.type!=="private"||key.extractable||key.algorithm.name!=="ECDSA"||
    (key.algorithm as EcKeyAlgorithm).namedCurve!=="P-256"||!key.usages.includes("sign"))return fail();
  const bytes=requestBytes(target,id,issuedAt);
  return encode(new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,bytes)));
}
export async function verifyDeviceChallengeRequest(identity:DevicePublicIdentity,target:string,id:string,
  issuedAt:number,signature:string):Promise<boolean>{
  try {
    const bytes=requestBytes(target,id,issuedAt), sig=decode(signature,64,64);
    const enrolled=await publicKey(identity.spki);
    return enrolled.identity.fingerprint===identity.fingerprint &&
      await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},enrolled.key,sig,bytes);
  } catch {return false;}
}


/** Separate enrollment proof: token hash, exact HTTPS Worker origin and the
 * operator-approved candidate fingerprint. It cannot authorize room creation,
 * grant issuance or another invitation. The Worker still checks its ledger. */
async function enrollmentInviteBytes(target: string, invitation: string, fingerprint: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!origin(target) || typeof invitation !== "string" || !/^uapi1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(invitation) ||
      typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)) return fail();
  const tokenHash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(invitation))));
  return encoder.encode(JSON.stringify(["uap-device-enrollment-invite-v1", "enroll-device", target, fingerprint, tokenHash]));
}
export async function signDeviceEnrollmentInvite(key: CryptoKey, target: string, invitation: string, fingerprint: string): Promise<string> {
  if (key.type !== "private" || key.extractable || key.algorithm.name !== "ECDSA" ||
      (key.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" || !key.usages.includes("sign")) return fail();
  const bytes = await enrollmentInviteBytes(target, invitation, fingerprint);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, bytes));
  if (signature.length !== 64) return fail();
  return encode(signature);
}
/** Return only the canonical verified public identity, or null. Never retain the bearer. */
export async function verifyDeviceEnrollmentInvite(spki: unknown, fingerprint: string, target: string,
  invitation: string, signature: unknown): Promise<DevicePublicIdentity | null> {
  try {
    const bytes = await enrollmentInviteBytes(target, invitation, fingerprint), sig = decode(signature, 64, 64);
    try {
      const candidate = await publicKey(spki);
      return candidate.identity.fingerprint === fingerprint &&
        await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, candidate.key, sig, bytes) ? candidate.identity : null;
    } finally { sig.fill(0); }
  } catch { return null; }
}
