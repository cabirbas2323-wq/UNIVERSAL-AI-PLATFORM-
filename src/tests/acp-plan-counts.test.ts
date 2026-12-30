import assert from "node:assert/strict";
import test from "node:test";
import {projectAcpPlanCounts,isAcpPlanCounts} from "../adapters/acp-plan-counts.js";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {localBearerFingerprint} from "../platform/local-identity.js";
import {RoomRole,WorkspaceRole} from "../platform/models.js";
import {LocalRoomClient} from "../sdk/local-room-client.js";
import type {ProviderCommand} from "../adapters/acp.js";
const count={total:3,pending:1,inProgress:1,completed:1};
const entry=(status:unknown)=>({content:"synthetic-plan-private-text",priority:"high",status});

test("strict bounded plan projection: full replacement counts, no text",()=>{
 assert.deepEqual(projectAcpPlanCounts([entry("pending"),entry("in_progress"),entry("completed")]),count);
 assert.deepEqual(projectAcpPlanCounts([]),{total:0,pending:0,inProgress:0,completed:0});
 for(const bad of [undefined,{},[entry("queued")],[{status:"pending"}],Array.from({length:257},()=>entry("pending"))])assert.equal(projectAcpPlanCounts(bad),null);
 assert.ok(isAcpPlanCounts(count));assert.ok(!isAcpPlanCounts({...count,total:4}));assert.ok(!isAcpPlanCounts({...count,extra:"text"}));
});
test("private provider session checklist via real stdio HTTP SDK, never retained/sent after cancel, settlement or revoke",async t=>{
 const owner="user_owner",other="fixture-plan-other",token=randomBytes(32).toString("base64url"),otherToken=randomBytes(32).toString("base64url");
 const root=mkdtempSync(join(tmpdir(),"uap-plan-http-"));
 process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=root;
 process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)},{actorId:other,sha256:localBearerFingerprint(otherToken)}]);
 const {app,store,acpManager,mcpManager}=await import("../server.js");
 t.mock.method(acpManager as unknown as {profileForProvider(provider:string):ProviderCommand},"profileForProvider",()=>({providerId:"gemini",executable:process.execPath,args:[fileURLToPath(new URL("./fixtures/fake-acp-plan-counts.mjs",import.meta.url))],installHint:"fixture"}));
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();assert.ok(addr&&typeof addr!=="string");const origin="http://127.0.0.1:"+addr.port;
 const sdk=new LocalRoomClient({baseUrl:origin,auth:{mode:"bearer",token}});
 const headers={authorization:"Bearer "+token,"x-uap-expected-actor":owner};
 const get=(path:string,h:Record<string,string>=headers)=>fetch(origin+path,{headers:h,signal:AbortSignal.timeout(5000)});
 const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
 try{
  store.addWorkspaceMember("ws_default",owner,other,WorkspaceRole.EDITOR);
  const room=store.createRoom("ws_default",other,"Synthetic room");
  store.addRoomMember(room.roomId,other,owner,RoomRole.EDITOR);
  const started=await acpManager.startSession({roomId:room.roomId,actorUserId:owner,provider:"gemini",label:"Synthetic"});
  const id=started.session.sessionId,path="/api/acp/sessions/"+id+"/plan-counts";
  const expected=(counts:unknown)=>({source:"provider-reported-session-checklist",sessionId:id,roomId:room.roomId,counts});
  const getCounts=()=>sdk.getAcpPlanCounts(id,room.roomId,owner);
  const waitCounts=async(counts:unknown)=>{
   const until=Date.now()+1200;
   while(Date.now()<until){const v=await getCounts();if(JSON.stringify(v.counts)===JSON.stringify(counts))return;await delay(25);}
   assert.deepEqual(await getCounts(),expected(counts));
  };
  assert.deepEqual(await getCounts(),expected(null));
  assert.equal((await get(path)).headers.get("cache-control"),"no-store");
  assert.equal((await get(path,{authorization:headers.authorization})).status,403);
  assert.equal((await get(path,{authorization:"Bearer "+otherToken,"x-uap-expected-actor":other})).status,403);
  assert.equal((await get(path+"?x=1")).status,400);
  const prompt=acpManager.prompt(id,owner,"valid");await waitCounts(count);
  assert.deepEqual(await getCounts(),expected(count));
  assert.doesNotMatch(JSON.stringify(acpManager.listSessionEvents(id,owner)),/synthetic-plan-private-text|synthetic-plan-metadata/);
  await prompt;assert.deepEqual(await getCounts(),expected(null));
  let p=acpManager.prompt(id,owner,"replace");await waitCounts({total:1,pending:0,inProgress:0,completed:1});await p;
  p=acpManager.prompt(id,owner,"empty");await waitCounts({total:0,pending:0,inProgress:0,completed:0});await p;
  p=acpManager.prompt(id,owner,"wrong");await delay(200);assert.deepEqual(await getCounts(),expected(null));await p;
  for(const text of ["invalid","unsupported","duplicate"]){p=acpManager.prompt(id,owner,text);await delay(250);assert.deepEqual(await getCounts(),expected(null));await p;}
  p=acpManager.prompt(id,owner,"valid");await waitCounts(count);
  const active=acpManager.activePrompt(id,owner)!;acpManager.cancelPrompt(id,owner,active.promptRunId);
  assert.deepEqual(await getCounts(),expected(null));await p;
  p=acpManager.prompt(id,owner,"valid");await waitCounts(count);
  store.addRoomMember(room.roomId,other,owner,RoomRole.VIEWER);assert.equal((await get(path)).status,403);
  store.addRoomMember(room.roomId,other,owner,RoomRole.EDITOR);assert.deepEqual(await getCounts(),expected(null));await assert.rejects(p);
  await acpManager.stopSession(id,owner);
  assert.deepEqual(await getCounts(),expected(null));
  assert.doesNotMatch(JSON.stringify(acpManager.listSessionEvents(id,owner)),/synthetic-plan-private-text|synthetic-plan-metadata/);
  assert.match(readFileSync(join(started.workingDirectory,"plan-fixture-methods.log"),"utf8"),/^initialize\nsession\/new\n(?:session\/(?:prompt|cancel)\n)+$/);
 }finally{
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));delete process.env.UAP_LOCAL_AUTH_JSON;rmSync(root,{recursive:true,force:true});
 }
});
