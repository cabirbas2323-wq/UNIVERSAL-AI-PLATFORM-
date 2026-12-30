import assert from "node:assert/strict";
import test from "node:test";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {createServer,request} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {localBearerFingerprint} from "../platform/local-identity.js";
import {WorkspaceRole} from "../platform/models.js";
import {LocalRoomClient} from "../sdk/local-room-client.js";
import {isLocalProcessResources,type LocalProcessResources} from "../platform/local-process-resources.js";

test("real UAP process-only sample requires secure default workspace owner and exact identity header",async()=>{
 const owner="user_owner",other="fixture-resources-other",token=randomBytes(32).toString("base64url"),otherToken=randomBytes(32).toString("base64url");
 const root=mkdtempSync(join(tmpdir(),"uap-local-process-resources-"));
 process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=root;
 process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)},{actorId:other,sha256:localBearerFingerprint(otherToken)}]);
 const {app,store,acpManager,mcpManager}=await import("../server.js");
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();assert.ok(addr&&typeof addr!=="string");
 const origin="http://127.0.0.1:"+addr.port,endpoint="/api/local-process/resources";
 const sdk=new LocalRoomClient({baseUrl:origin,auth:{mode:"bearer",token}});
 const headers={"authorization":"Bearer "+token,"x-uap-expected-actor":owner};
 const get=(path=endpoint,auth:Record<string,string>=headers,method="GET")=>fetch(origin+path,{method,headers:auth,signal:AbortSignal.timeout(5000)});
 try{
  // The public developer route index advertises the supported paths only,
  // never a metric or checklist sample; the actual reads reauthorize.
  const indexResponse=await get("/",{"accept":"application/json"});assert.equal(indexResponse.status,200);
  const index=await indexResponse.json();
  assert.ok(Array.isArray(index.endpoints));
  for(const route of ["GET /api/local-process/resources","GET /api/acp/sessions/:sessionId/plan-counts","GET /api/rooms/:roomId/tasks"])
    assert.ok(index.endpoints.includes(route));
  assert.doesNotMatch(JSON.stringify(index),/rssBytes|cpuTotalSeconds|uptimeSeconds|provider-reported-session-checklist/);
  // A newly created local profile uses Turkish display names, stable IDs
  // and no seeded AI processes; existing persisted names are not rewritten.
  const defaults=await sdk.listWorkspaces();
  assert.equal(defaults.find(w=>w.workspaceId==="ws_default")?.name,"Varsayılan Çalışma Alanı");
  const defaultRooms=await sdk.listRooms("ws_default");
  assert.equal(defaultRooms.find(r=>r.roomId==="room_default")?.name,"Genel İş Birliği Odası");
  store.addWorkspaceMember("ws_default",owner,other,WorkspaceRole.EDITOR);
  store.createWorkspace("Unrelated resource owner",other);
  const beforeCpu=process.cpuUsage(),beforeUptime=process.uptime();
  const response=await get();assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");
  const sample:unknown=await response.json();assert.ok(isLocalProcessResources(sample));
  const afterCpu=process.cpuUsage();
  assert.ok(sample.rssBytes>0 && sample.uptimeSeconds>=beforeUptime && sample.uptimeSeconds<=process.uptime());
  assert.ok(sample.cpuTotalSeconds>=(beforeCpu.user+beforeCpu.system)/1e6&&sample.cpuTotalSeconds<=(afterCpu.user+afterCpu.system)/1e6);
  const next=await sdk.getLocalProcessResources(owner);assert.ok(next.cpuTotalSeconds>=sample.cpuTotalSeconds&&next.uptimeSeconds>=sample.uptimeSeconds);
  assert.deepEqual(Object.keys(next).sort(),["cpuTotalSeconds","rssBytes","source","uptimeSeconds"]);
  assert.doesNotMatch(JSON.stringify(next),new RegExp(token));
  assert.equal((await get(endpoint,{authorization:headers.authorization})).status,403);
  assert.equal((await get(endpoint,{...headers,"x-uap-expected-actor":other})).status,403);
  assert.equal((await get(endpoint,{authorization:"Bearer "+otherToken,"x-uap-expected-actor":other})).status,403);
  assert.equal((await get(endpoint,{"x-actor-user-id":owner,"x-uap-expected-actor":owner})).status,401);
  assert.equal((await get(endpoint+"?pid=1")).status,400);
  assert.equal((await get(endpoint,headers,"HEAD")).status,405);
  const duplicate=await new Promise<number>((resolve,reject)=>{const req=request(origin+endpoint,{headers:["Host",addr.address+":"+addr.port,"Authorization",headers.authorization,
    "X-UAP-Expected-Actor",owner,"X-UAP-Expected-Actor",owner]},res=>{res.resume();resolve(res.statusCode!)});req.on("error",reject);req.end()});
  assert.ok(duplicate===400||duplicate===403);
  const body=await new Promise<number>((resolve,reject)=>{const req=request(origin+endpoint,{headers:{...headers,"Content-Type":"application/json","Content-Length":"2"}},res=>{res.resume();resolve(res.statusCode!)});req.on("error",reject);req.end("{}")});
  assert.equal(body,400);
  await assert.rejects(sdk.getLocalProcessResources(other));
  await assert.rejects(new LocalRoomClient({baseUrl:origin,auth:{mode:"bearer",token:otherToken}}).getLocalProcessResources(other));
  await assert.rejects(new LocalRoomClient({baseUrl:origin,auth:{mode:"development",actorId:owner}}).getLocalProcessResources(owner));
  assert.deepEqual(acpManager.managedSessionIds(owner),[]);
 }finally{
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  delete process.env.UAP_LOCAL_AUTH_JSON;rmSync(root,{recursive:true,force:true});
 }
});

test("SDK rejects invalid resource projection and identity mismatch before/after explicit read",async()=>{
 const owner="fixture-resource-owner",token=randomBytes(32).toString("base64url");
 const good:LocalProcessResources={source:"uap-local-node-process",rssBytes:10000,uptimeSeconds:3.25,cpuTotalSeconds:6.5};
 let response=JSON.stringify(good),identityReads=0,sampleReads=0,invalidAfter=false,invalidBefore=false;
 const server=createServer((req,res)=>{
  res.setHeader("content-type","application/json");
  assert.equal(req.method,"GET");assert.equal(req.headers.authorization,"Bearer "+token);
  if(req.url==="/api/identity"){
   ++identityReads;
   return res.end(JSON.stringify({actorId:invalidBefore||invalidAfter&&identityReads===2?"other":owner,mode:"local-bearer"}));
  }
  assert.equal(req.url,"/api/local-process/resources");assert.equal(req.headers["x-uap-expected-actor"],owner);
  ++sampleReads;res.end(response);
 }).listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();assert.ok(addr&&typeof addr!=="string");
 const client=new LocalRoomClient({baseUrl:"http://127.0.0.1:"+addr.port,auth:{mode:"bearer",token}});
 try{
  assert.deepEqual(await client.getLocalProcessResources(owner),good);assert.equal(sampleReads,1);
  for(const raw of [JSON.stringify({...good,rssBytes:0}),JSON.stringify({...good,uptimeSeconds:-1}),JSON.stringify({...good,cpuTotalSeconds:"6"}),
   JSON.stringify({...good,rssBytes:10.1}),JSON.stringify({...good,source:"host"}),JSON.stringify({...good,gpu:100}),'{"source":"uap-local-node-process","rssBytes":1,"rssBytes":2,"uptimeSeconds":3,"cpuTotalSeconds":4}', '{"source":"uap-local-node-process","rssBytes":1,"uptimeSeconds":1e100,"cpuTotalSeconds":4}']){
    response=raw;const before:number=sampleReads;await assert.rejects(client.getLocalProcessResources(owner));assert.equal(sampleReads,before+1);
  }
  response=JSON.stringify(good);identityReads=0;invalidBefore=true;const before:number=sampleReads;
  await assert.rejects(client.getLocalProcessResources(owner));assert.equal(sampleReads,before);
  identityReads=0;invalidBefore=false;invalidAfter=true;
  await assert.rejects(client.getLocalProcessResources(owner));assert.equal(sampleReads,before+1);assert.equal(identityReads,2);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
