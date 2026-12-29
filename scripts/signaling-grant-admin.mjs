/** Explicit operator-only helper. Never invoked by the platform/browser.
 * TLS validation is default Node fetch; no redirects, no network retries.
 * Master secret is passed in a local environment variable, never argv. */
import { pathToFileURL } from "node:url";
const tokenPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const grantPattern=/^uapg1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
function fail(){throw new Error("Signaling grant operation failed or outcome is unknown. Verify before retrying.");}
function safeOrigin(value){
  if(typeof value!=="string"||value.length>253)return fail();
  try{const u=new URL(value);if(u.protocol!=="https:"||u.origin!==value||u.username||u.password)return fail();return u.origin}catch{return fail()}
}
function exact(value,keys){
  return typeof value==="object"&&value!==null&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
async function boundedJson(response){
  if(!response.body||!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))return fail();
  const length=response.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>2048))return fail();
  const reader=response.body.getReader();let total=0;const chunks=[];
  try{
    for(;;){const next=await reader.read();if(next.done)break;
      total+=next.value.byteLength;if(total>2048){await reader.cancel();return fail()}chunks.push(next.value);
    }
    const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))}finally{bytes.fill(0)}
  }finally{reader.releaseLock()}
}
export function validateGrantAdminConfig(mode,env,confirmOrigin){
  if(!["check","issue","revoke"].includes(mode))return fail();
  const origin=safeOrigin(env.SIGNALING_ORIGIN);
  if(origin!==safeOrigin(confirmOrigin))return fail();
  const operatorToken=env.SIGNALING_OPERATOR_TOKEN;
  if(typeof operatorToken!=="string"||!tokenPattern.test(operatorToken))return fail();
  const grant=mode==="revoke"?env.SIGNALING_CREATE_GRANT:undefined;
  if(mode==="revoke"&&(typeof grant!=="string"||!grantPattern.test(grant)))return fail();
  return {origin,operatorToken,grant};
}
export async function administerGrant({mode,env,confirmOrigin,fetcher=globalThis.fetch,now=Date.now()}){
  try{
    const {origin,operatorToken,grant}=validateGrantAdminConfig(mode,env,confirmOrigin);
    if(mode==="check")return {configured:true,networkChecked:false};
    if(!Number.isSafeInteger(now)||now<0)return fail();
    const route=mode==="issue"?"grant":"revoke-grant";
    const response=await fetcher(origin+"/v1/signaling/"+route,{method:"POST",
      headers:{"content-type":"application/json",authorization:"Bearer "+operatorToken},
      body:JSON.stringify(mode==="issue"?{}:{grant}),redirect:"error",credentials:"omit",cache:"no-store",
      signal:AbortSignal.timeout(10000)});
    if(response.status!==(mode==="issue"?201:200))return fail();
    const data=await boundedJson(response);
    if(mode==="issue"){
      if(!exact(data,["grant","expiresAt"])||typeof data.grant!=="string"||!grantPattern.test(data.grant)||
        !Number.isSafeInteger(data.expiresAt)||data.expiresAt<=now||data.expiresAt>now+330000)return fail();
      return {grant:data.grant,expiresAt:data.expiresAt};
    }
    if(!exact(data,["ok"])||data.ok!==true)return fail();
    return {revoked:true};
  }catch{return fail()}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const args=process.argv.slice(2);
  if(args.length!==3||!["--check","--issue","--revoke"].includes(args[0])||args[1]!=="--confirm-origin"){
    console.error("Usage: node scripts/signaling-grant-admin.mjs --check|--issue|--revoke --confirm-origin https://your-worker-origin");
    process.exitCode=2;
  }else{
    try{
      const result=await administerGrant({mode:args[0].slice(2),env:process.env,confirmOrigin:args[2]});
      // Only an explicitly requested successful issue returns the short-lived
      // grant. Do not send this output to logs or paste the master token.
      console.log(JSON.stringify(result));
    }catch(error){console.error("Signaling grant operation failed or outcome is unknown. Verify before retrying.");process.exitCode=1}
  }
}
