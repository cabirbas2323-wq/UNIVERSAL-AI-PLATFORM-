import assert from "node:assert/strict";
import test from "node:test";
type GrantConfig = {mode:string;env:Record<string,string|undefined>;confirmOrigin:string;now?:number;fetcher?:(url:string,options:RequestInit)=>Response|Promise<Response>};
const { administerGrant,validateGrantAdminConfig } = await import(new URL("../../scripts/signaling-grant-admin.mjs",import.meta.url).href) as {
  administerGrant:(input:GrantConfig)=>Promise<Record<string,unknown>>;
  validateGrantAdminConfig:(mode:string,env:Record<string,string|undefined>,confirmOrigin:string)=>unknown;
};
const origin="https://signaling.fixture.invalid",master="A".repeat(43),grant="uapg1_"+"B".repeat(42)+"A",at=1_800_000_000_000;
const env={SIGNALING_ORIGIN:origin,SIGNALING_OPERATOR_TOKEN:master,SIGNALING_CREATE_GRANT:grant};
const response=(data:unknown,status:number)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
test("local check performs no network, requires explicit exact HTTPS origin",async()=>{
  const noFetch=()=>{throw Error("must not fetch")};
  assert.deepEqual(await administerGrant({mode:"check",env,confirmOrigin:origin,fetcher:noFetch}),{configured:true,networkChecked:false});
  for(const invalid of ["http://signaling.fixture.invalid",origin+"/",origin+"/path","https://u:p@signaling.fixture.invalid","https://different.invalid"])
    assert.throws(()=>validateGrantAdminConfig("issue",env,invalid));
  assert.throws(()=>validateGrantAdminConfig("issue",{...env,SIGNALING_OPERATOR_TOKEN:"short"},origin));
});
test("explicit issue and revoke use TLS origin, no redirects or URL secret, only exact safe output",async()=>{
  const calls: [string,RequestInit][]=[];
  const fetcher=async(url:string,options:RequestInit)=>{calls.push([url,options]);return url.endsWith("/grant")?response({grant,expiresAt:at+300000},201):response({ok:true},200)};
  const issue=await administerGrant({mode:"issue",env,confirmOrigin:origin,fetcher,now:at});
  assert.deepEqual(issue,{grant,expiresAt:at+300000});assert.ok(!JSON.stringify(issue).includes(master));
  assert.deepEqual(await administerGrant({mode:"revoke",env,confirmOrigin:origin,fetcher,now:at}),{revoked:true});
  assert.equal(calls.length,2);assert.equal(calls[0][0],origin+"/v1/signaling/grant");assert.equal(calls[1][0],origin+"/v1/signaling/revoke-grant");
  assert.equal(new Headers(calls[0][1].headers).get("authorization"),"Bearer "+master);assert.equal(calls[0][1].redirect,"error");assert.equal(calls[0][1].body,"{}");
  assert.deepEqual(JSON.parse(String(calls[1][1].body)),{grant});assert.ok(calls.every(([url])=>!url.includes(master)&&!url.includes(grant)));
});
test("unexpected response, expired/overlong grant, redirect/fetch failure fail generic without secret or retry",async()=>{
  const failures=[
    ()=>response({grant,expiresAt:at-1},201),()=>response({grant,expiresAt:at+400000},201),
    ()=>response({grant,expiresAt:at+300000,extra:master},201),()=>response({error:master},403),
    ()=>new Response("X".repeat(3000),{status:201,headers:{"content-type":"application/json"}}),
    ()=>{throw new Error(master)},
  ];
  for(const fail of failures){let calls=0;await assert.rejects(administerGrant({mode:"issue",env,confirmOrigin:origin,now:at,fetcher:async()=>{calls++;return fail()}}),
    error=>!String(error).includes(master)&&/outcome is unknown/.test(String(error)));assert.equal(calls,1)}
});
