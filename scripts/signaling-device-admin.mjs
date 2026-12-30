/** Explicit operator-only device approval/revocation helper for the staging
 * signaling device pilot. It never invokes a browser or auto-starts UAP.
 * Standard TLS validation; no redirects, retries, URL credentials or logging. */
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const MODES = new Set(["check-enroll", "enroll", "check-revoke", "revoke", "check-issue-invite", "issue-invite", "check-revoke-invite", "revoke-invite"]);
const MAX_JSON_BYTES = 2048;
const REQUEST_TIMEOUT_MS = 10_000;
const CONFIG_ERROR = "Invalid device approval configuration. No network request was sent.";
const UNKNOWN_ERROR = "Signaling device operation failed or its outcome is unknown. Verify before retrying.";
const tokenPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const invitePattern = /^uapi1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const publicPattern = /^[A-Za-z0-9_-]{121}[AQgw]$/;
const idPattern = /^[a-f0-9]{32}$/;
const fingerprintPattern = /^[a-f0-9]{64}$/;
function configError(){return new Error(CONFIG_ERROR);}
function unknownError(){return new Error(UNKNOWN_ERROR);}
function exact(value,keys){
  return !!value && typeof value==="object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value)===Object.prototype &&
    Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
}
function validId(value){return typeof value==="string"&&value.length===32&&idPattern.test(value);}
function validInvite(value){return typeof value==="string"&&value.length===49&&invitePattern.test(value);}
function validToken(value){return typeof value==="string"&&value.length===43&&tokenPattern.test(value);}
function safeOrigin(value){
  if(typeof value!=="string"||!value.length||value.length>253)throw configError();
  try{
    const url=new URL(value);
    if(url.protocol!=="https:"||url.origin!==value||url.username||url.password)throw configError();
    return url.origin;
  }catch{throw configError();}
}
function containsMaster(value,master){
  const lowered=value.toLowerCase(), fingerprint=createHash("sha256").update(master,"utf8").digest("hex");
  return lowered.includes(master.toLowerCase())||lowered.includes(fingerprint);
}
/** Bounded JSON parser with decoded duplicate-key rejection. All callers
 * already supply at most 2 KiB of UTF-8 and expect exact flat DTOs.
 * A duplicate key is ambiguous even when escaped. */
function strictJson(text){
  if(typeof text!=="string"||Buffer.byteLength(text,"utf8")>MAX_JSON_BYTES)throw Error("Invalid JSON.");
  const value=JSON.parse(text),levels=[];
  for(let i=0;i<text.length;i++){
    const char=text[i];
    if(char==="{")levels.push(new Set());
    else if(char==="[")levels.push(null);
    else if(char==="}"||char==="]")levels.pop();
    else if(char==='"'){
      const start=i;
      for(i++;i<text.length;i++){
        if(text[i]==="\\")i++;
        else if(text[i]==='"')break;
      }
      let next=i+1;while(next<text.length&&/[ \t\r\n]/.test(text[next]))next++;
      if(text[next]===":"){
        const keys=levels.at(-1),key=JSON.parse(text.slice(start,i+1));
        if(!keys||keys.has(key))throw Error("Invalid JSON.");
        keys.add(key);
      }
    }
    if(levels.length>8)throw Error("Invalid JSON.");
  }
  return value;
}
/** Equivalent to the app's inspectDevicePublicIdentity: this standalone
 * Node script must also work before any dist build. Re-import and export
 * canonical P-256 SPKI using WebCrypto, recompute SHA-256 over DER bytes.
 * The public key is compared, never a private key accepted/generated. */
async function inspectPublicIdentity(value){
  if(typeof value.spki!=="string"||value.spki.length!==122||!publicPattern.test(value.spki)||
    typeof value.fingerprint!=="string"||value.fingerprint.length!==64||!fingerprintPattern.test(value.fingerprint))throw configError();
  let raw;
  try{
    raw=Buffer.from(value.spki,"base64url");
    if(raw.length!==91||raw.toString("base64url")!==value.spki)throw configError();
    const key=await crypto.subtle.importKey("spki",new Uint8Array(raw),{name:"ECDSA",namedCurve:"P-256"},true,["verify"]);
    if(key.type!=="public"||key.algorithm.name!=="ECDSA"||key.algorithm.namedCurve!=="P-256")throw configError();
    const canonical=new Uint8Array(await crypto.subtle.exportKey("spki",key));
    if(Buffer.from(canonical).toString("base64url")!==value.spki)throw configError();
    const fingerprint=Buffer.from(await crypto.subtle.digest("SHA-256",canonical)).toString("hex");
    if(fingerprint!==value.fingerprint)throw configError();
    return Object.freeze({spki:value.spki,fingerprint});
  }catch{throw configError();}
  finally{raw?.fill(0);}
}

/** All configuration and public identity fields must be explicitly supplied.
 * The unbound browser export is origin-bound and has deviceId null.
 * Return only the data needed by the fixed route; no network here. */
async function validateDeviceAdminConfig(mode,env,confirmOrigin){
  try{
    if(!MODES.has(mode)||!env||typeof env!=="object")throw configError();
    const origin=safeOrigin(env.SIGNALING_ORIGIN);
    if(safeOrigin(confirmOrigin)!==origin)throw configError();
    const operatorToken=env.SIGNALING_OPERATOR_TOKEN;
    if(!validToken(operatorToken)||containsMaster(origin,operatorToken))throw configError();
    const issuing=mode==="issue-invite"||mode==="check-issue-invite";
    const enrolling=mode==="enroll"||mode==="check-enroll"||issuing;
    const revokingInvite=mode==="revoke-invite"||mode==="check-revoke-invite";
    if(!revokingInvite&&env.SIGNALING_ENROLLMENT_INVITE!==undefined&&env.SIGNALING_ENROLLMENT_INVITE!=="")throw configError();
    if(enrolling){
      // Do not accept unbound two-field Worker bodies, a previously bound
      // device, or competing revoke configuration. Public key transport is
      // intentional; confirmation is about the exact signaling origin.
      if(env.SIGNALING_DEVICE_ID!==undefined&&env.SIGNALING_DEVICE_ID!=="")throw configError();
      const raw=env.SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON;
      if(typeof raw!=="string"||Buffer.byteLength(raw,"utf8")>MAX_JSON_BYTES||containsMaster(raw,operatorToken))throw configError();
      const metadata=strictJson(raw);
      if(!exact(metadata,["origin","spki","fingerprint","deviceId"])||
        safeOrigin(metadata.origin)!==origin||metadata.deviceId!==null||
        containsMaster(JSON.stringify(metadata),operatorToken))throw configError();
      const identity=await inspectPublicIdentity(metadata);
      return {origin,operatorToken,route:issuing?"issue-device-invite":"enroll-device",body:issuing?Object.freeze({fingerprint:identity.fingerprint}):identity};
    }
    if(env.SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON!==undefined&&env.SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON!=="")throw configError();
    if(revokingInvite){
      if(env.SIGNALING_DEVICE_ID!==undefined&&env.SIGNALING_DEVICE_ID!=="")throw configError();
      const invitation=env.SIGNALING_ENROLLMENT_INVITE;
      if(!validInvite(invitation)||containsMaster(invitation,operatorToken))throw configError();
      return {origin,operatorToken,route:"revoke-device-invite",body:Object.freeze({invitation})};
    }
    const id=env.SIGNALING_DEVICE_ID;
    if(!validId(id))throw configError();
    return {origin,operatorToken,route:"revoke-device",body:Object.freeze({deviceId:id})};
  }catch{throw configError();}
}
async function responseJson(response){
  if(!response||!response.body||!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type")??""))throw unknownError();
  const encoded=response.headers.get("content-encoding"), length=response.headers.get("content-length");
  if((encoded!==null&&encoded!=="identity")||(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_JSON_BYTES)))throw unknownError();
  const reader=response.body.getReader(),chunks=[];
  let total=0,complete=false;
  try{
    for(;;){
      const next=await reader.read();if(next.done){complete=true;break;}
      if(!(next.value instanceof Uint8Array))throw unknownError();
      total+=next.value.byteLength;
      if(total>MAX_JSON_BYTES)throw unknownError();
      chunks.push(next.value);
    }
    if(length!==null&&Number(length)!==total)throw unknownError();
    const bytes=Buffer.concat(chunks,total);
    try{return strictJson(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}
    finally{bytes.fill(0);}
  }finally{
    if(!complete)try{await reader.cancel();}catch{/* fixed diagnostic only */}
    reader.releaseLock();
  }
}

export async function administerDevice({mode,env,confirmOrigin,fetcher=globalThis.fetch}){
  const config=await validateDeviceAdminConfig(mode,env,confirmOrigin);
  if(mode.startsWith("check-"))return {configured:true,networkChecked:false};
  let response;
  try{
    const endpoint=config.origin+"/v1/signaling/"+config.route;
    const signal=AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    response=await fetcher(endpoint,{method:"POST",headers:{"content-type":"application/json",
      accept:"application/json",authorization:"Bearer "+config.operatorToken},
      body:JSON.stringify(config.body),redirect:"error",credentials:"omit",cache:"no-store",
      referrerPolicy:"no-referrer",signal});
    if(!response||response.redirected===true||(response.url&&response.url!==endpoint)||
      response.status!==((mode==="enroll"||mode==="issue-invite")?201:200)){
      throw unknownError();
    }
    const data=await responseJson(response);
    signal.throwIfAborted();
    if(mode==="issue-invite"){
      if(!exact(data,["invitation","expiresAt"])||!validInvite(data.invitation)||
         containsMaster(data.invitation,config.operatorToken)||!Number.isSafeInteger(data.expiresAt)||
         data.expiresAt<=Date.now()||data.expiresAt>Date.now()+10*60_000+5_000)throw unknownError();
      return {invitation:data.invitation,expiresAt:data.expiresAt};
    }
    if(mode==="enroll"){
      if(!exact(data,["deviceId"])||!validId(data.deviceId))throw unknownError();
      return {deviceId:data.deviceId};
    }
    if(!exact(data,["ok"])||data.ok!==true)throw unknownError();
    return {revoked:true};
  }catch{throw unknownError();}
  finally{
    if(response?.body&&!response.body.locked)try{await response.body.cancel();}catch{/* no raw errors */}
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const args=process.argv.slice(2);
  if(args.length!==3||args[1]!=="--confirm-origin"||!args[0].startsWith("--")||!MODES.has(args[0].slice(2))){
    console.error("Usage: node scripts/signaling-device-admin.mjs --check-enroll|--enroll|--check-revoke|--revoke|--check-issue-invite|--issue-invite|--check-revoke-invite|--revoke-invite --confirm-origin https://your-worker-origin");
    process.exitCode=2;
  }else if(args[0]==="--issue-invite"&&!process.stdout.isTTY){
    // Never create a new bearer invitation destined for a pipe or log.
    console.error("Issuing a device invitation requires a private interactive terminal. No network request was sent.");
    process.exitCode=2;
  }else{
    const env={
      SIGNALING_ORIGIN:process.env.SIGNALING_ORIGIN,
      SIGNALING_OPERATOR_TOKEN:process.env.SIGNALING_OPERATOR_TOKEN,
      SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:process.env.SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON,
      SIGNALING_DEVICE_ID:process.env.SIGNALING_DEVICE_ID,
      SIGNALING_ENROLLMENT_INVITE:process.env.SIGNALING_ENROLLMENT_INVITE,
    };
    // This does not change the calling shell; it prevents this child
    // process from accidentally passing the credential through its env.
    delete process.env.SIGNALING_OPERATOR_TOKEN;
    delete process.env.SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON;
    delete process.env.SIGNALING_ENROLLMENT_INVITE;
    try{
      const result=await administerDevice({mode:args[0].slice(2),env,confirmOrigin:args[2]});
      if(args[0]==="--issue-invite")console.log("Short-lived device invitation. Share privately with the approved fingerprint holder only; do not log or publish.");
      console.log(JSON.stringify(result));
    }catch(error){
      console.error(error instanceof Error&&error.message===CONFIG_ERROR?CONFIG_ERROR:UNKNOWN_ERROR);
      process.exitCode=1;
    }
  }
}
