import assert from "node:assert/strict";
import test from "node:test";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {request} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {localBearerFingerprint} from "../platform/local-identity.js";
import {RoomRole,WorkspaceRole} from "../platform/models.js";
import {LocalRoomClient} from "../sdk/local-room-client.js";
import type {ProviderCommand} from "../adapters/acp.js";

test("secure local owner-only ACP model selector HTTP/SDK: no provider invocation or shared label",async t=>{
 const owner="user_owner",other="fixture-model-other";
 const token=randomBytes(32).toString("base64url"),otherToken=randomBytes(32).toString("base64url");
 const root=mkdtempSync(join(tmpdir(),"uap-model-http-"));
 process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=root;
 process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)},{actorId:other,sha256:localBearerFingerprint(otherToken)}]);
 const {app,store,acpManager,mcpManager}=await import("../server.js");
 const resolver=acpManager as unknown as {profileForProvider(provider:string):ProviderCommand};
 t.mock.method(resolver,"profileForProvider",()=>({providerId:"gemini",executable:process.execPath,
  args:[fileURLToPath(new URL("./fixtures/fake-acp-model-selector.mjs",import.meta.url))],installHint:"fixture"}));
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const addr=server.address();assert.ok(addr&&typeof addr!=="string");
 const origin="http://127.0.0.1:"+addr.port;
 const sdk=new LocalRoomClient({baseUrl:origin,auth:{mode:"bearer",token}});
 const headers={"authorization":"Bearer "+token,"x-uap-expected-actor":owner};
 const get=(path:string,auth:Record<string,string>=headers)=>fetch(origin+path,{headers:auth,signal:AbortSignal.timeout(5000)});
 try{
  store.addWorkspaceMember("ws_default",owner,other,WorkspaceRole.EDITOR);
  const room=store.createRoom("ws_default",other,"Synthetic shared room");
  store.addRoomMember(room.roomId,other,owner,RoomRole.EDITOR);
  const initial=await acpManager.startSession({roomId:room.roomId,actorUserId:owner,provider:"gemini",label:"Own model fixture"});
  const id=initial.session.sessionId,path="/api/acp/sessions/"+id+"/model";
  const response=await get(path);assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");
  const expected={source:"provider-reported-session-selector",sessionId:id,roomId:room.roomId,modelId:"same-batch-model"};
  assert.deepEqual(await response.json(),expected);assert.deepEqual(await sdk.getAcpModelSelector(id,room.roomId,owner),expected);
  assert.equal((await get(path,{authorization:headers.authorization})).status,403);
  assert.equal((await get(path,{...headers,"x-uap-expected-actor":other})).status,403);
  assert.equal((await get(path,{authorization:"Bearer "+otherToken,"x-uap-expected-actor":other})).status,403);
  assert.equal((await get(path,{"x-actor-user-id":owner,"x-uap-expected-actor":owner})).status,401);
  assert.equal((await get(path+"?anything=1")).status,400);
  const duplicate=await new Promise<number>((resolve,reject)=>{const req=request(origin+path,{headers:["Host",addr.address+":"+addr.port,"Authorization",headers.authorization,
    "X-UAP-Expected-Actor",owner,"X-UAP-Expected-Actor",owner]},res=>{res.resume();resolve(res.statusCode!);});req.on("error",reject);req.end();});
  assert.ok(duplicate===400||duplicate===403,"duplicate actor header denied");
  const body=await new Promise<number>((resolve,reject)=>{const req=request(origin+path,{headers:{...headers,"Content-Type":"application/json","Content-Length":"2"}},res=>{res.resume();resolve(res.statusCode!);});req.on("error",reject);req.end("{}");});
  assert.equal(body,400);
  await assert.rejects(sdk.getAcpModelSelector(id,room.roomId,other));
  await assert.rejects(sdk.getAcpModelSelector(id,"room_default",owner));
  // The response endpoint independently withholds an echo, even if an
  // in-process manager were to violate the pure projection contract.
  const mocked=t.mock.method(acpManager,"modelSelector",()=>token);
  assert.deepEqual(await (await get(path)).json(),{...expected,modelId:null});mocked.mock.restore();
  const summaries=await (await get("/api/rooms/"+room.roomId+"/session-summaries")).json();
  assert.doesNotMatch(JSON.stringify(summaries),/same-batch-model|modelId|configOptions/);
  store.addRoomMember(room.roomId,other,owner,RoomRole.VIEWER);
  assert.equal((await get(path)).status,403);
  store.addRoomMember(room.roomId,other,owner,RoomRole.EDITOR);
  assert.deepEqual(await (await get(path)).json(),{...expected,modelId:null});
  await acpManager.stopSession(id,owner);assert.deepEqual(await (await get(path)).json(),{...expected,modelId:null});
  // Workspace-editor privilege (even with its room ownership) is insufficient.
  const foreign=store.createWorkspace("Foreign workspace",other);
  store.addWorkspaceMember(foreign.workspaceId,other,owner,WorkspaceRole.EDITOR);
  const foreignRoom=store.createRoom(foreign.workspaceId,owner,"Foreign model scope");
  const foreignSession=await acpManager.startSession({roomId:foreignRoom.roomId,actorUserId:owner,provider:"gemini",label:"Foreign"});
  assert.equal((await get("/api/acp/sessions/"+foreignSession.session.sessionId+"/model")).status,403);
 }finally{
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  delete process.env.UAP_LOCAL_AUTH_JSON;rmSync(root,{recursive:true,force:true});
 }
});
