import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import type { RoomNote } from "../platform/room-note-contract.js";

test("actual local note API derives actor, keeps private body scoped, rejects stale/invalid/ambiguous writes",async()=>{
  process.env.NODE_ENV="test";
  const {app,store}=await import("../server.js"),server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const base="http://127.0.0.1:"+address.port+"/api/rooms/",owner="http-note-owner",editor="http-note-editor",viewer="http-note-viewer";
  const ws=store.createWorkspace("Notes HTTP",owner),room=store.createRoom(ws.workspaceId,owner,"Main"),other=store.createRoom(ws.workspaceId,owner,"Other");
  store.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
  store.addWorkspaceMember(ws.workspaceId,owner,viewer,WorkspaceRole.VIEWER);store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
  const call=(actor:string,id=room.roomId,method="GET",body?:string,query="",headers:Record<string,string>={})=>fetch(base+encodeURIComponent(id)+"/note"+query,{
    method,headers:{"x-actor-user-id":actor,"content-type":"application/json",...headers},body,signal:AbortSignal.timeout(5000)});
  try {
    const blank={roomId:room.roomId,text:"",revision:0,updatedAt:null},initial=await call(editor);
    assert.equal(initial.status,200);assert.equal(initial.headers.get("cache-control"),"no-store");assert.deepEqual(await initial.json(),blank);
    const patch=JSON.stringify({expectedRevision:0,text:"  Editor private\r\n\tline "});
    const saved=await call(editor,room.roomId,"PATCH",patch);assert.equal(saved.status,200);assert.equal(saved.headers.get("cache-control"),"no-store");
    const note=await saved.json() as RoomNote;assert.deepEqual(Object.keys(note).sort(),["revision","roomId","text","updatedAt"]);
    assert.equal(note.text,"  Editor private\n\tline ");assert.equal(note.revision,1);
    assert.deepEqual(await (await call(owner)).json(),blank);assert.deepEqual(await (await call(viewer)).json(),blank);
    assert.equal((await call("outsider")).status,403);assert.equal((await call(editor,other.roomId)).status,403);
    for(const actor of [viewer,"outsider"])assert.equal((await call(actor,room.roomId,"PATCH",patch)).status,403);
    assert.equal((await call(editor,room.roomId,"PATCH",patch)).status,409);
    for(const body of [
      '{"expectedRevision":1,"text":"private marker","text":"duplicate"}',
      '{"expectedRevision":1,"text":"private marker","\\u0074ext":"escaped duplicate"}',
      '{"expectedRevision":1,"text":"private marker","actorId":"other"}',
      '{"expectedRevision":1,"text":"private marker","roomId":"other"}',
      '{"expectedRevision":"1","text":"private marker"}','{"expectedRevision":1,"text":"private marker\\u0000"}',
      '{"expectedRevision":1,"text":{"nested":"private marker"}}','{bad private marker',' '.repeat(33000)+patch,
    ]){
      const result=await call(editor,room.roomId,"PATCH",body);
      assert.ok([400,413].includes(result.status),"bad body status "+result.status);
      assert.doesNotMatch(await result.text(),/private marker|duplicate/);
    }
    const encoded=await call(editor,room.roomId,"PATCH","private marker","",{"content-encoding":"gzip"});
    assert.equal(encoded.status,400);assert.doesNotMatch(await encoded.text(),/private marker/);
    assert.equal((await call(editor,room.roomId,"PATCH",patch,"?actorId="+owner)).status,400);
    assert.equal((await call(editor,room.roomId,"GET",undefined,"?actorId="+owner)).status,400);
    assert.deepEqual(await (await call(editor)).json(),note);
    const ownerSaved=await call(owner,room.roomId,"PATCH",JSON.stringify({expectedRevision:0,text:"Owner private"}));
    assert.equal(ownerSaved.status,200);assert.deepEqual(await (await call(editor)).json(),note);
    store.addRoomMember(room.roomId,owner,editor,RoomRole.VIEWER);
    assert.deepEqual(await (await call(editor)).json(),note);
    assert.equal((await call(editor,room.roomId,"PATCH",JSON.stringify({expectedRevision:1,text:"Denied"}))).status,403);
    store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
    store.removeRoomMember(room.roomId,owner,editor);
    assert.equal((await call(editor)).status,403);
    store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
    assert.deepEqual(await (await call(editor)).json(),note);
    // No note projection in public room metadata, task list or session API.
    for(const suffix of ["/profile","/tasks","/sessions"]){
      const response=await fetch(base+room.roomId+suffix,{headers:{"x-actor-user-id":owner}});
      assert.equal(response.status,200);
      assert.doesNotMatch(await response.text(),/Editor private|Owner private/);
    }
    const noDelete=await call(editor,room.roomId,"DELETE");assert.equal(noDelete.status,404);
    assert.deepEqual(await (await call(editor)).json(),note);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
