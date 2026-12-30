/** Local Cloudflare workerd/Miniflare smoke. No Wrangler account, deployment,
 * real domain, remote binding, external fetch, or retained storage. */
import assert from "node:assert/strict";
import {readFile,lstat,realpath,readdir} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import {isAbsolute,resolve,dirname,basename} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath,pathToFileURL} from "node:url";
import {HttpSignalingProvider} from "../dist/collaboration/http-signaling.js";

export async function createLocalWorkerFixture(allowedOrigin="http://127.0.0.1:3000", {resourcePersistencePath} = {}) {
  if(!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(allowedOrigin))throw new Error("Only isolated local UI origin allowed");
  const modulePath=process.env.MINIFLARE_MODULE;
  if(!modulePath || !isAbsolute(modulePath))throw new Error("MINIFLARE_MODULE must identify an installed trusted Miniflare module");
  const mod=await import(pathToFileURL(modulePath).href);
  const Miniflare=mod.Miniflare ?? mod.default?.Miniflare;
  const operator=randomBytes(32).toString("base64url");
  const origin="https://uap-fixture.invalid";
  const root=fileURLToPath(new URL("../dist/collaboration/",import.meta.url));
  const modules=Object.fromEntries(await Promise.all(["cloudflare-signaling.js","device-enrollment.js","device-enrollment-invite.js","device-provisioning-proof.js","http-signaling-protocol.js","peer-sdp.js"].map(async file=>[file,{type:"esm",contents:await readFile(resolve(root,file),"utf8")}])));
  if(resourcePersistencePath!==undefined && (process.env.UAP_SIGNALING_STORAGE_AUDIT!=="1" || !isAbsolute(resourcePersistencePath)))
    throw new Error("Explicit isolated storage privacy fixture required");
  if(resourcePersistencePath!==undefined){
    const info=await lstat(resourcePersistencePath);
    const physical=await realpath(resourcePersistencePath);
    if(!info.isDirectory()||info.isSymbolicLink()||physical!==resolve(resourcePersistencePath)||
      dirname(physical)!==await realpath(tmpdir())||!basename(physical).startsWith("uap-signaling-privacy-")||
      (await readdir(physical)).length!==0)throw new Error("Only a fresh empty physical privacy fixture directory is allowed");
  }
  const worker=new Miniflare({
    ...(resourcePersistencePath===undefined?{}:{resourcePersistencePath}),
    host:"127.0.0.1",port:0,telemetry:{enabled:false},enableDevRegistry:false,logRequests:false,cf:false,
    workers:[{config:{
      name:"uap-local-fixture",compatibilityDate:"2026-12-26",workersDev:false,previewUrls:false,
      manifest:{mainModule:"cloudflare-signaling.js",modulesRoot:root,modules},
      env:{
        SIGNALING_OPERATOR_TOKEN:{type:"text",value:operator},
        SIGNALING_ALLOWED_ORIGIN:{type:"text",value:allowedOrigin},
        SIGNALING_MAILBOX:{type:"durable-object",worker:"uap-local-fixture",exportName:"SignalMailboxDurableObject"},
      },
      exports:{SignalMailboxDurableObject:{type:"durable-object",storage:"sqlite",state:"created"}},
    }}],
  });
  const bodies=[];
  try { await worker.ready; }
  catch(error){await worker.dispose();throw error;}
  const fetcher=async (url,init)=>{
    assert.ok(String(url).startsWith(origin+"/v1/signaling/"));
    assert.equal(init?.method,"POST");
    bodies.push(String(init.body));
    // dispatchFetch routes internally to local workerd; it does not resolve
    // this .invalid host. No TLS bypass or remote fetch is performed.
    const result=await worker.dispatchFetch(String(url),{method:init.method,headers:init.headers,body:init.body});
    const data=await result.arrayBuffer();
    if (!result.ok) console.log("Local worker response status",result.status);
    return new Response(data,{status:result.status,headers:result.headers});
  };
  const host=new HttpSignalingProvider({endpoint:origin,provisionToken:operator,fetcher});
  const guest=new HttpSignalingProvider({endpoint:origin,fetcher});
  const issuedGrants=[];
  // The fixture operator provisions a disposable short-lived bearer outside
  // Chromium. Only the scoped one-create grant is supplied to the owner UI.
  async function issueGrant(){
    const result=await worker.dispatchFetch(origin+"/v1/signaling/grant",{method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+operator},body:"{}"});
    assert.equal(result.status,201,"local operator grant issuance");
    const {grant,expiresAt}=await result.json();
    assert.match(grant,/^uapg1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
    assert.ok(expiresAt>Date.now() && expiresAt<=Date.now()+5*60_000);
    issuedGrants.push(grant);
    return grant;
  }
  return {worker,host,guest,bodies,operator,origin,issueGrant,issuedGrants,dispose:()=>worker.dispose()};
}
function sdp(id,type="offer"){
  return {type,sdp:[
    "v=0","o=- 123456789 2 IN IP4 127.0.0.1","s=-","t=0 0","a=group:BUNDLE 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel","c=IN IP4 0.0.0.0",
    "a=ice-ufrag:"+id,"a=ice-pwd:"+"a".repeat(24),"a=ice-options:trickle",
    "a=fingerprint:sha-256 "+Array.from({length:32},()=>"AA").join(":"),
    "a=setup:"+(type==="offer"?"actpass":"active"),"a=mid:0","a=sctp-port:5000","",
  ].join("\r\n")};
}
async function main(){
  const f=await createLocalWorkerFixture();
  try {
    const {host,guest,worker,origin,operator,bodies}=f;
    const dispatch=(route,token,body={},originHeader)=>worker.dispatchFetch(origin+"/v1/signaling/"+route,{
      method:"POST",headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(originHeader?{Origin:originHeader}:{})},body:JSON.stringify(body)});
    assert.equal((await dispatch("grant",undefined)).status,403);
    assert.equal((await dispatch("grant",operator,{},"https://wrong-fixture.invalid")).status,403);
    const grant=await f.issueGrant();
    assert.equal((await dispatch("grant",grant)).status,403);
    assert.equal((await dispatch("revoke-grant",grant,{grant})).status,403);
    const wins=await Promise.all([dispatch("create",grant),dispatch("create",grant)]);
    assert.deepEqual(wins.map(r=>r.status).sort((a,b)=>a-b),[201,403]);
    const winner=await wins.find(r=>r.status===201).json();
    assert.equal((await dispatch("create",grant)).status,403);
    await host.close(winner.owner);
    const revoked=await f.issueGrant();
    assert.equal((await dispatch("revoke-grant",operator,{grant:revoked})).status,200);
    assert.equal((await dispatch("create",revoked)).status,403);
    console.log("PASS real local workerd scoped create grant: unauthorized issue/revoke, wrong Origin, one concurrent winner, replay/revoke denial");
    const provision=await host.create();
    await host.publish(provision.owner,sdp("abcd"));
    const joins=await Promise.allSettled([guest.join(provision.join),guest.join(provision.join)]);
    assert.equal(joins.filter(r=>r.status==="fulfilled").length,1);
    const ticket=joins.find(r=>r.status==="fulfilled").value;
    assert.deepEqual(await guest.poll(ticket),sdp("abcd"));
    await guest.publish(ticket,sdp("efgh","answer"));
    assert.deepEqual(await host.poll(provision.owner),sdp("efgh","answer"));
    const preflight=await worker.dispatchFetch(origin+"/v1/signaling/join",{method:"OPTIONS",headers:{
      Origin:"http://127.0.0.1:3000","Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"authorization, content-type"}});
    assert.equal(preflight.status,204);
    const bad=await worker.dispatchFetch(origin+"/v1/signaling/messages",{method:"POST",headers:{Authorization:"Bearer "+operator,"Content-Type":"application/json"},body:JSON.stringify({message:"must not relay"})});
    assert.equal(bad.status,404);
    for(const key of [operator,provision.owner.token,provision.join.ticket,ticket.token])assert.ok(!bodies.join("").includes(key));
    await host.close(provision.owner);
    await assert.rejects(guest.poll(ticket));
    console.log("PASS real local workerd + SQLite Durable Object: create, one-use concurrent join, SDP two-way, exact CORS, no message route, close invalidates peer");
  }finally{await f.dispose();}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
