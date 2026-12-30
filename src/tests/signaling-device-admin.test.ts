import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { generateDeviceProofIdentity,inspectDevicePublicIdentity } from "../collaboration/device-provisioning-proof.js";

type AdminInput={mode:string;env:Record<string,string|undefined>;confirmOrigin:string;fetcher?:(url:string,options:RequestInit)=>Response|Promise<Response>};
const {administerDevice}=await import(new URL("../../scripts/signaling-device-admin.mjs",import.meta.url).href) as {
  administerDevice:(input:AdminInput)=>Promise<Record<string,unknown>>;
};
const origin="https://device-admin.fixture.invalid",master=randomBytes(32).toString("base64url"),id=randomBytes(16).toString("hex");
const {identity}=await generateDeviceProofIdentity();
const exportValue={origin,...identity,deviceId:null};
const env={SIGNALING_ORIGIN:origin,SIGNALING_OPERATOR_TOKEN:master,
  SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:JSON.stringify(exportValue)};
const revokeEnv={SIGNALING_ORIGIN:origin,SIGNALING_OPERATOR_TOKEN:master,SIGNALING_DEVICE_ID:id};
const CONFIG=/No network request was sent/;
const UNKNOWN=/outcome is unknown/;
const safeError=(pattern:RegExp)=>(error:unknown)=>{
  assert.ok(error instanceof Error);assert.match(error.message,pattern);
  for(const secret of [master,origin,identity.spki,identity.fingerprint,id,"PRIVATE_ERROR","SECRET_ARG"])
    assert.ok(!error.message.includes(secret),"private diagnostic leaked");
  return true;
};
const json=(value:unknown,status:number)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json; charset=utf-8"}});

test("device approval check validates an unbound, origin-matched canonical P-256 public identity and makes no network calls",async()=>{
  let calls=0;
  const noFetch=()=>{calls++;throw Error("No network in check mode.");};
  const check=(overrides:Partial<AdminInput>={})=>administerDevice({mode:"check-enroll",env,confirmOrigin:origin,fetcher:noFetch,...overrides});
  assert.deepEqual(await inspectDevicePublicIdentity(identity.spki),identity);
  assert.deepEqual(await check(),{configured:true,networkChecked:false});
  assert.deepEqual(await check({mode:"check-revoke",env:revokeEnv}),{configured:true,networkChecked:false});
  for(const value of [
    "http://device-admin.fixture.invalid",origin+"/",origin+"/x",origin+"?query=1",origin+"#frag",
    "https://user:password@device-admin.fixture.invalid","https://DEVICE-ADMIN.fixture.invalid",
    "https://another.fixture.invalid","https://"+master.toLowerCase()+".invalid",
  ])await assert.rejects(check({confirmOrigin:value}),safeError(CONFIG));
  for(const value of ["",master+"\n","X".repeat(43),"uapg1_"+master])await assert.rejects(check({env:{...env,SIGNALING_OPERATOR_TOKEN:value}}),safeError(CONFIG));
  for(const value of [
    {...exportValue,origin:"https://other.invalid"},
    {...exportValue,origin:origin+"/"},
    {...exportValue,deviceId:id},{...exportValue,deviceId:undefined},
    {...exportValue,privateKey:"PRIVATE_ERROR"},{...exportValue,token:master},
    {...exportValue,spki:identity.spki+"="},{...exportValue,spki:identity.spki.slice(0,-1)+"B"},
    {...exportValue,spki:identity.spki+"\n"},
    {...exportValue,fingerprint:"0".repeat(64)},
    {...exportValue,fingerprint:identity.fingerprint.toUpperCase()},{...exportValue,fingerprint:identity.fingerprint+"\n"},
    {spki:identity.spki,fingerprint:identity.fingerprint},
    {origin,spki:identity.spki,fingerprint:identity.fingerprint},
  ])await assert.rejects(check({env:{...env,SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:JSON.stringify(value)}}),safeError(CONFIG));
  const p384=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-384"},true,["sign","verify"]);
  const der384=new Uint8Array(await crypto.subtle.exportKey("spki",p384.publicKey));
  await assert.rejects(check({env:{...env,SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:JSON.stringify({...exportValue,
    spki:Buffer.from(der384).toString("base64url"),fingerprint:Buffer.from(await crypto.subtle.digest("SHA-256",der384)).toString("hex")})}}),safeError(CONFIG));
  const badP256=Buffer.from(identity.spki,"base64url");
  badP256.fill(0,badP256.length-64); // point (0,0) is not on P-256
  const badFingerprint=Buffer.from(await crypto.subtle.digest("SHA-256",new Uint8Array(badP256))).toString("hex");
  await assert.rejects(check({env:{...env,SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:JSON.stringify({...exportValue,spki:badP256.toString("base64url"),fingerprint:badFingerprint})}}),safeError(CONFIG));
  for(const raw of [
    "{bad","null","[]"," ".repeat(2049)+JSON.stringify(exportValue),
    JSON.stringify(exportValue).slice(0,-1)+',"deviceId":null}',
    JSON.stringify(exportValue).slice(0,-1)+',"\\u0064eviceId":null}',
    JSON.stringify(exportValue).slice(0,-1)+',"fingerprint":"'+identity.fingerprint+'"}',
  ])await assert.rejects(check({env:{...env,SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:raw}}),safeError(CONFIG));
  await assert.rejects(check({env:{...env,SIGNALING_DEVICE_ID:id}}),safeError(CONFIG));
  await assert.rejects(check({mode:"check-revoke",env:{...revokeEnv,SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON:JSON.stringify(exportValue)}}),safeError(CONFIG));
  for(const bad of [id.toUpperCase(),id+"\n",id.slice(1),"../something",undefined])
    await assert.rejects(check({mode:"check-revoke",env:{...revokeEnv,SIGNALING_DEVICE_ID:bad}}),safeError(CONFIG));
  await assert.rejects(check({mode:"unknown"}),safeError(CONFIG));
  assert.equal(calls,0);
});

test("device enrollment and revocation send exactly one operator HTTPS request, with explicit approval shape and minimal output",async()=>{
  const requests:{url:string;options:RequestInit}[]=[];
  const fetcher=async(url:string,options:RequestInit)=>{
    requests.push({url,options});return url.endsWith("/enroll-device")?json({deviceId:id},201):json({ok:true},200);
  };
  const added=await administerDevice({mode:"enroll",env,confirmOrigin:origin,fetcher});
  assert.deepEqual(added,{deviceId:id});
  const removed=await administerDevice({mode:"revoke",env:revokeEnv,confirmOrigin:origin,fetcher});
  assert.deepEqual(removed,{revoked:true});
  assert.equal(requests.length,2);
  assert.deepEqual(requests.map(x=>x.url),[origin+"/v1/signaling/enroll-device",origin+"/v1/signaling/revoke-device"]);
  for(const {url,options} of requests){
    assert.equal(options.method,"POST");
    assert.equal(new Headers(options.headers).get("authorization"),"Bearer "+master);
    assert.equal(new Headers(options.headers).get("origin"),null);
    assert.equal(new Headers(options.headers).get("content-type"),"application/json");
    assert.equal(options.redirect,"error");assert.equal(options.credentials,"omit");assert.equal(options.cache,"no-store");
    assert.ok(options.signal instanceof AbortSignal);assert.equal(options.signal.aborted,false);
    assert.ok(!url.includes(master));assert.ok(!String(options.body).includes(master));
  }
  assert.deepEqual(JSON.parse(String(requests[0].options.body)),identity);
  assert.deepEqual(JSON.parse(String(requests[1].options.body)),{deviceId:id});
  for(const output of [added,removed])for(const forbidden of [master,identity.spki,identity.fingerprint,origin])
    assert.ok(!JSON.stringify(output).includes(forbidden));
});

test("unexpected/malformed/oversized/redirected responses or lost mutations fail generically without retry",async()=>{
  const malformed=[
    ()=>json({deviceId:id,master},201),()=>json({deviceId:id+"\n"},201),()=>json({deviceId:id.toUpperCase()},201),
    ()=>json({deviceId:id},200),()=>json({deviceId:id},403),()=>json({private:master},503),
    ()=>new Response("{}",{status:302,headers:{location:origin+"/other"}}),
    ()=>new Response('{"deviceId":"'+id+'","deviceId":"'+id+'"}',{status:201,headers:{"content-type":"application/json"}}),
    ()=>new Response('{"deviceId":"'+id+'","\\u0064eviceId":"'+id+'"}',{status:201,headers:{"content-type":"application/json"}}),
    ()=>new Response(JSON.stringify({deviceId:id}),{status:201,headers:{"content-type":"text/plain"}}),
    ()=>new Response("{not json",{status:201,headers:{"content-type":"application/json"}}),
    ()=>new Response(new Uint8Array([0xff,0xfe]),{status:201,headers:{"content-type":"application/json"}}),
    ()=>new Response("x".repeat(2050),{status:201,headers:{"content-type":"application/json"}}),
    ()=>new Response("{}",{status:201,headers:{"content-type":"application/json","content-length":"9999"}}),
    ()=>new Response(JSON.stringify({deviceId:id}),{status:201,headers:{"content-type":"application/json","content-length":"2"}}),
    ()=>new Response(JSON.stringify({deviceId:id}),{status:201,headers:{"content-type":"application/json","content-encoding":"gzip"}}),
    ()=>{const r=json({deviceId:id},201);Object.defineProperty(r,"redirected",{value:true});return r;},
    ()=>{const r=json({deviceId:id},201);Object.defineProperty(r,"url",{value:"https://wrong.invalid/"+master});return r;},
    ()=>{throw Error(master+" PRIVATE_ERROR");},
  ];
  for(const fail of malformed){
    let calls=0;
    await assert.rejects(administerDevice({mode:"enroll",env,confirmOrigin:origin,fetcher:()=>{calls++;return fail();}}),safeError(UNKNOWN));
    assert.equal(calls,1);
  }
  let closed=false;
  const streamed=()=>new Response(new ReadableStream<Uint8Array>({
    start(controller){controller.enqueue(new Uint8Array(1100));controller.enqueue(new Uint8Array(1100));},
    cancel(){closed=true;},
  }),{status:201,headers:{"content-type":"application/json"}});
  await assert.rejects(administerDevice({mode:"enroll",env,confirmOrigin:origin,fetcher:streamed}),safeError(UNKNOWN));
  assert.equal(closed,true,"oversized stream must be cancelled");
  for(const response of [()=>json({ok:false},200),()=>json({ok:true,token:master},200),()=>json({ok:true},201),()=>json({ok:true},503),
    ()=>{throw Error("PRIVATE_ERROR "+id);}]){
    let count=0;
    await assert.rejects(administerDevice({mode:"revoke",env:revokeEnv,confirmOrigin:origin,fetcher:()=>{count++;return response()}}),safeError(UNKNOWN));
    assert.equal(count,1);
  }
});

test("operator mutation uses the fixed ten-second deadline without retransmission",{timeout:14000},async()=>{
  let calls=0,aborted=false;
  const keepAlive=setInterval(()=>{},1000);
  const start=performance.now();
  try{
    await assert.rejects(administerDevice({mode:"enroll",env,confirmOrigin:origin,fetcher:(_url,options)=>{
      calls++;return new Promise<Response>((_resolve,reject)=>{
        assert.ok(options.signal);
        options.signal.addEventListener("abort",()=>{aborted=true;reject(Error("PRIVATE_ERROR "+master));},{once:true});
      });
    }}),safeError(UNKNOWN));
    assert.equal(calls,1);assert.equal(aborted,true);assert.ok(performance.now()-start>=9800);
  }finally{clearInterval(keepAlive);}
});

test("actual standalone CLI check and invalid commands emit only sanitized JSON or fixed diagnostic, no build dependency",async()=>{
  const script=fileURLToPath(new URL("../../scripts/signaling-device-admin.mjs",import.meta.url));
  const run=async(args:string[],configuration:Record<string,string|undefined>)=>{
    const child=spawn(process.execPath,[script,...args],{stdio:["ignore","pipe","pipe"],shell:false,
      env:{PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,SystemRoot:process.env.SystemRoot,
        TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,...configuration}});
    let stdout="",stderr="";
    child.stdout.on("data",value=>stdout+=String(value));child.stderr.on("data",value=>stderr+=String(value));
    const timer=setTimeout(()=>child.kill("SIGKILL"),7000);
    try{
      const [code,signal]=await once(child,"close");
      assert.equal(signal,null);
      for(const value of [master,identity.spki,identity.fingerprint,id,origin,"SECRET_ARG","PRIVATE_ERROR",script]){
        assert.ok(!(stdout+stderr).includes(value),"CLI exposed private configuration");
      }
      return {code,stdout,stderr};
    }finally{clearTimeout(timer);}
  };
  const a=await run(["--check-enroll","--confirm-origin",origin],env);
  assert.equal(a.code,0);assert.equal(a.stderr,"");assert.deepEqual(JSON.parse(a.stdout),{configured:true,networkChecked:false});
  const b=await run(["--check-revoke","--confirm-origin",origin],revokeEnv);
  assert.equal(b.code,0);assert.equal(b.stderr,"");assert.deepEqual(JSON.parse(b.stdout),{configured:true,networkChecked:false});
  const bad=await run(["--enroll","--confirm-origin","https://wrong.invalid"],env);
  assert.equal(bad.code,1);assert.equal(bad.stdout,"");assert.match(bad.stderr,CONFIG);
  const usage=await run(["--enroll","--confirm-origin",origin,"SECRET_ARG"],env);
  assert.equal(usage.code,2);assert.equal(usage.stdout,"");assert.match(usage.stderr,/^Usage:/);
});

test("operator invitation checks are offline and issuance is fingerprint-only, exact, bounded and never retried",async()=>{
  const invitation="uapi1_"+randomBytes(32).toString("base64url");
  const expiresAt=Date.now()+590_000;
  const inviteEnv={SIGNALING_ORIGIN:origin,SIGNALING_OPERATOR_TOKEN:master,SIGNALING_ENROLLMENT_INVITE:invitation};
  let calls=0;
  const fetcher=(url:string,options:RequestInit)=>{
    calls++;
    assert.equal(new Headers(options.headers).get("authorization"),"Bearer "+master);
    assert.equal(options.redirect,"error");
    if(url===origin+"/v1/signaling/issue-device-invite"){
      assert.deepEqual(JSON.parse(String(options.body)),{fingerprint:identity.fingerprint});
      return json({invitation,expiresAt},201);
    }
    assert.equal(url,origin+"/v1/signaling/revoke-device-invite");
    assert.deepEqual(JSON.parse(String(options.body)),{invitation});
    return json({ok:true},200);
  };
  const run=(mode:string,configuration=env as Record<string,string|undefined>,custom=fetcher)=>administerDevice({mode,env:configuration,confirmOrigin:origin,fetcher:custom});
  assert.deepEqual(await run("check-issue-invite"),{configured:true,networkChecked:false});
  assert.deepEqual(await run("check-revoke-invite",inviteEnv),{configured:true,networkChecked:false});
  assert.equal(calls,0);
  assert.deepEqual(await run("issue-invite"),{invitation,expiresAt});
  assert.deepEqual(await run("revoke-invite",inviteEnv),{revoked:true});
  assert.equal(calls,2);
  for(const bad of [invitation+"\n",invitation+"=",invitation.slice(0,-1)+"B",master,"",undefined])
    await assert.rejects(run("check-revoke-invite",{...inviteEnv,SIGNALING_ENROLLMENT_INVITE:bad}),safeError(CONFIG));
  await assert.rejects(run("check-issue-invite",{...env,SIGNALING_ENROLLMENT_INVITE:invitation}),safeError(CONFIG));
  await assert.rejects(run("check-revoke-invite",{...inviteEnv,SIGNALING_DEVICE_ID:id}),safeError(CONFIG));
  assert.equal(calls,2);
  for(const data of [{invitation,expiresAt,extra:master},{invitation,expiresAt:Date.now()-1},{invitation,expiresAt:Date.now()+700_000},{invitation:invitation+"\n",expiresAt}]){
    let attempt=0;
    await assert.rejects(run("issue-invite",env,()=>{attempt++;return json(data,201);}),error=>{
      assert.ok(safeError(UNKNOWN)(error));assert.ok(!(error as Error).message.includes(invitation));return true;
    });
    assert.equal(attempt,1);
  }
});

test("standalone issue invitation refuses noninteractive output before any network work",async()=>{
  const script=fileURLToPath(new URL("../../scripts/signaling-device-admin.mjs",import.meta.url));
  const child=spawn(process.execPath,[script,"--issue-invite","--confirm-origin",origin],{
    env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,...env},stdio:["ignore","pipe","pipe"],shell:false
  });
  let stdout="",stderr="";
  child.stdout.on("data",value=>stdout+=String(value));child.stderr.on("data",value=>stderr+=String(value));
  const timer=setTimeout(()=>child.kill("SIGKILL"),7000);
  try{
    const [code,signal]=await once(child,"close");assert.equal(signal,null);assert.equal(code,2);
    assert.equal(stdout,"");assert.match(stderr,/private interactive terminal.*No network request was sent/);
    assert.ok(!stderr.includes(master));assert.ok(!stderr.includes(identity.fingerprint));
  }finally{clearTimeout(timer);}
});
