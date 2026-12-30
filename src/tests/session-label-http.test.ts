import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { RoomRole, WorkspaceRole, SessionStatus } from "../platform/models.js";
import type { SessionLabel } from "../platform/session-label-contract.js";

test("real local HTTP label control reveals owner metadata only, changes no runtime and rejects duplicate JSON",async()=>{
  process.env.NODE_ENV="test";
  const {app,store}=await import("../server.js"),server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const base="http://127.0.0.1:"+address.port+"/api/rooms/";
  const owner="http-label-owner",editor="http-label-editor",viewer="http-label-viewer";
  const ws=store.createWorkspace("Label HTTP",owner),room=store.createRoom(ws.workspaceId,owner,"Scoped"),other=store.createRoom(ws.workspaceId,owner,"Other");
  store.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
  store.addWorkspaceMember(ws.workspaceId,owner,viewer,WorkspaceRole.VIEWER);store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
  const own=store.createAgentSession(room.roomId,editor,"local","HTTP label"),foreign=store.createAgentSession(other.roomId,owner,"local","Private marker");
  const call=(actor:string,roomId:string,id:string,method="GET",body?:string,query="")=>fetch(base+encodeURIComponent(roomId)+"/sessions/"+encodeURIComponent(id)+"/label"+query,{
    method,headers:{"x-actor-user-id":actor,"content-type":"application/json"},body,signal:AbortSignal.timeout(5000)});
  const request=(actor=editor,method="GET",body?:string,query="")=>call(actor,room.roomId,own.sessionId,method,body,query);
  try{
    const initial=await request();assert.equal(initial.status,200);assert.equal(initial.headers.get("cache-control"),"no-store");
    const label=await initial.json() as SessionLabel;assert.deepEqual(Object.keys(label).sort(),["label","roomId","sessionId","updatedAt"]);
    const good=JSON.stringify({expectedLabel:label.label,expectedUpdatedAt:label.updatedAt,label:"Changed"});
    for(const actor of [viewer,"outsider"]){assert.equal((await request(actor)).status,403);assert.equal((await request(actor,"PATCH",good)).status,403);}
    const otherOwner=await request(owner);assert.equal(otherOwner.status,404);const absent=await call(owner,room.roomId,"missing");
    assert.deepEqual(await otherOwner.json(),await absent.json());
    const cross=await call(owner,room.roomId,foreign.sessionId,"PATCH",good);assert.equal(cross.status,404);assert.doesNotMatch(await cross.text(),/Private marker/);
    for(const body of [
      good.slice(0,-1)+',"label":"evil duplicate"}', good.slice(0,-1)+',"\\u006cabel":"escaped duplicate"}',
      good.slice(0,-1)+',"actorId":"private marker"}',good.slice(0,-1)+',"status":"ready"}',
      "{}", '{"label":{"value":"nested"}}',"[" ," ".repeat(2100)+good,
    ]){
      const response=await request(editor,"PATCH",body);assert.ok([400,413].includes(response.status),"bad body "+response.status);
      assert.doesNotMatch(await response.text(),/private marker|evil duplicate|escaped duplicate/);
    }
    assert.deepEqual(await (await request()).json(),label);
    assert.equal((await request(editor,"PATCH",good,"?actorId=x")).status,400);
    assert.equal((await request(editor,"GET",undefined,"?roomId=x")).status,400);
    const updated=await request(editor,"PATCH",good);assert.equal(updated.status,200);assert.equal(updated.headers.get("cache-control"),"no-store");
    const result=await updated.json() as SessionLabel;assert.equal(result.label,"Changed");assert.equal(result.roomId,room.roomId);assert.equal(result.sessionId,own.sessionId);
    assert.deepEqual(await (await request()).json(),result);
    assert.equal((await request(editor,"PATCH",good)).status,409);
    const session=store.getAgentSession(own.sessionId,editor);assert.equal(session.status,SessionStatus.CREATED);assert.equal(session.messagingEnabled,false);
    store.updateAgentSessionStatus(own.sessionId,editor,SessionStatus.CONNECTING);
    assert.equal((await request()).status,409);
    assert.equal((await request(editor,"PATCH",JSON.stringify({expectedLabel:result.label,expectedUpdatedAt:result.updatedAt,label:"Denied"}))).status,409);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
