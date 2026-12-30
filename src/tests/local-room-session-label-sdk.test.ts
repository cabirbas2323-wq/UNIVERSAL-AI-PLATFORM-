import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError, type SessionLabel } from "../sdk/index.js";
import { RoomRole, WorkspaceRole, SessionStatus } from "../platform/models.js";

const roomId="room_sdk_label",sessionId="session_sdk_label", updatedAt="2026-01-01T00:00:00.000Z";
const original:SessionLabel={roomId,sessionId,label:"Initial",updatedAt};
const token=randomBytes(32).toString("base64url"),fingerprint=createHash("sha256").update(token).digest("hex").toUpperCase();
const edit=(record:SessionLabel,label:string)=>({expectedLabel:record.label,expectedUpdatedAt:record.updatedAt,label});

test("label SDK strict scoped request validation invokes no getters/proxy traps or I/O on invalid input",async()=>{
  let requests=0;
  const server=createServer((_,res)=>{requests++;res.end();});server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"bearer",token}});
  try {
    const valid=edit(original,"New"),getter={...valid,get label():string{throw Error("getter must not run");}};
    const proxy=new Proxy({}, {ownKeys(){throw Error("proxy must not run");}});
    for(const input of [
      {...valid,label:"\rUnsafe"},{...valid,label:"x".repeat(121)},{...valid,label:" "},{...valid,label:"\u202eX"},
      {...valid,label:token.toLowerCase()},{...valid,label:fingerprint},{...valid,expectedLabel:token},
      {...valid,expectedLabel:" Initial"},{...valid,expectedUpdatedAt:"2026-01-01"},{...valid,actorId:"other"},
      Object.defineProperty({...valid},"hidden",{value:1}),{...valid,[Symbol()]:1},getter,proxy,{},
    ]) await assert.rejects(client.updateSessionLabel(roomId,sessionId,input as never),{code:"input"});
    for(const id of ["..","a/b","a\\b"," room","\u202e","x".repeat(129),token.toLowerCase(),fingerprint]){
      await assert.rejects(client.getSessionLabel(id,sessionId),{code:"input"});
      await assert.rejects(client.getSessionLabel(roomId,id),{code:"input"});
    }
    assert.equal(requests,0);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("label SDK exact response guard, one patch and independent readback, no replay or guessing on uncertainty",async()=>{
  let current:SessionLabel=original,mode="good",gets=0,patches=0,postPatch=false;
  const path="/api/rooms/"+roomId+"/sessions/"+sessionId+"/label";
  const server=createServer(async(req,res)=>{
    assert.equal(req.url,path);res.setHeader("content-type","application/json");
    const json=(value:unknown,status=200)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(req.method==="GET"){
      gets++;
      if(mode==="wrong-room")return json({...current,roomId:"other"});
      if(mode==="wrong-session")return json({...current,sessionId:"other"});
      if(mode==="extra-get")return json({...current,ownerUserId:"private"});
      if(mode==="malformed-label")return json({...current,label:" X "});
      if(mode==="malformed-time")return json({...current,updatedAt:"2026-01-01"});
      if(mode==="fingerprint-get")return json({...current,label:fingerprint});
      if(mode==="status-get")return json(current,201);
      if(mode==="duplicate-get"){res.end(JSON.stringify(current).slice(0,-1)+',"\\u006cabel":"duplicate"}');return;}
      if(mode==="readback-different"&&postPatch)return json({...current,updatedAt:"2026-01-01T00:00:00.999Z"});
      if(mode==="readback-lost"&&postPatch){res.destroy();return;}
      return json(current);
    }
    assert.equal(req.method,"PATCH");patches++;
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
    const body=JSON.parse(Buffer.concat(chunks).toString());
    assert.deepEqual(body,edit(current,mode==="no-op-bad-time"?"Initial":"New"));
    postPatch=true;
    if(mode==="explicit-conflict")return json({error:token},409);
    const next:SessionLabel={...current,label:body.label,updatedAt:body.label===current.label?current.updatedAt:"2026-01-01T00:00:00.001Z"};
    const previous=current;current=next;
    if(mode==="lost-patch"){res.destroy();return;}
    if(mode==="wrong-patch-status")return json(next,202);
    if(mode==="wrong-patch-room")return json({...next,roomId:"other"});
    if(mode==="wrong-patch-session")return json({...next,sessionId:"other"});
    if(mode==="wrong-label")return json({...next,label:"Wrong"});
    if(mode==="stale-time")return json({...next,updatedAt:previous.updatedAt});
    if(mode==="no-op-bad-time")return json({...next,updatedAt:"2026-01-01T00:00:00.001Z"});
    if(mode==="duplicate-patch"){res.end(JSON.stringify(next).slice(0,-1)+',"\\u0075pdatedAt":'+JSON.stringify(next.updatedAt)+'}');return;}
    if(mode==="credential-patch")return json({...next,label:fingerprint});
    return json(next);
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"bearer",token}});
  try {
    for(const m of ["wrong-room","wrong-session","extra-get","malformed-label","malformed-time","fingerprint-get","status-get","duplicate-get"]){
      mode=m;await assert.rejects(client.getSessionLabel(roomId,sessionId),{code:"response"});
      await assert.rejects(client.updateSessionLabel(roomId,sessionId,edit(original,"New")),{code:"response"});
    }
    assert.equal(patches,0);
    mode="good";assert.deepEqual(await client.getSessionLabel(roomId,sessionId),original);
    await assert.rejects(client.updateSessionLabel(roomId,sessionId,{...edit(original,"New"),expectedLabel:"stale"}),{code:"session_label_conflict"});
    await assert.rejects(client.updateSessionLabel(roomId,sessionId,{...edit(original,"New"),expectedUpdatedAt:"2025-01-01T00:00:00.000Z"}),{code:"session_label_conflict"});
    assert.equal(patches,0);
    mode="explicit-conflict";
    await assert.rejects(client.updateSessionLabel(roomId,sessionId,edit(original,"New")),e=>e instanceof LocalRoomClientError&&e.code==="http"&&e.status===409&&!e.message.includes(token));
    for(const m of ["lost-patch","wrong-patch-status","wrong-patch-room","wrong-patch-session","wrong-label","stale-time","no-op-bad-time","duplicate-patch","credential-patch","readback-different","readback-lost"]){
      mode=m;current=original;postPatch=false;
      const priorGets:number=gets,priorPatches:number=patches;
      assert.deepEqual(await client.updateSessionLabel(roomId,sessionId,edit(original,m==="no-op-bad-time"?"Initial":"New")),
        {roomId,sessionId,status:"unknown",record:null});
      assert.equal(patches,priorPatches+1);
      assert.equal(gets,priorGets+(m.startsWith("readback-")?2:1),"no readback guessing after invalid PATCH reply");
    }
    mode="good";current=original;postPatch=false;
    const mutable=edit(original," New "),promise=client.updateSessionLabel(roomId,sessionId,mutable);
    mutable.label="Injected after pre-read";mutable.expectedLabel="Changed";
    const receipt=await promise;assert.deepEqual(receipt,{roomId,sessionId,status:"verified",record:current});
    assert.equal(receipt.record?.label,"New");
    // The test server expects New for all good updates; same label is a no-op.
    const same=await client.updateSessionLabel(roomId,sessionId,edit(current,"New"));
    assert.deepEqual(same,receipt);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("label SDK uses actual local HTTP label API with owner, scope and unstarted status checks",async()=>{
  process.env.NODE_ENV="test";
  const {app,store}=await import("../server.js"),server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=(actorId:string)=>new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"development",actorId}});
  try {
    const owner="sdk-label-owner",editor="sdk-label-editor",viewer="sdk-label-viewer";
    const ws=store.createWorkspace("SDK labels",owner),room=store.createRoom(ws.workspaceId,owner,"Room"),other=store.createRoom(ws.workspaceId,owner,"Other");
    store.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
    store.addWorkspaceMember(ws.workspaceId,owner,viewer,WorkspaceRole.VIEWER);store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
    const session=store.createAgentSession(room.roomId,editor,"local","Label"),foreign=store.createAgentSession(other.roomId,owner,"local","Private");
    const sdk=client(editor),initial=await sdk.getSessionLabel(room.roomId,session.sessionId);
    const receipt=await sdk.updateSessionLabel(room.roomId,session.sessionId,edit(initial,"Renamed"));
    assert.equal(receipt.status,"verified");assert.ok(receipt.record);assert.equal(receipt.record.label,"Renamed");
    assert.deepEqual(await sdk.updateSessionLabel(room.roomId,session.sessionId,edit(receipt.record,"Renamed")),receipt);
    await assert.rejects(sdk.updateSessionLabel(room.roomId,session.sessionId,edit(initial,"Stale")),{code:"session_label_conflict"});
    await assert.rejects(client(owner).getSessionLabel(room.roomId,session.sessionId),{code:"http",status:404});
    await assert.rejects(client(owner).getSessionLabel(room.roomId,foreign.sessionId),{code:"http",status:404});
    await assert.rejects(client(viewer).getSessionLabel(room.roomId,session.sessionId),{code:"http",status:403});
    assert.deepEqual(store.getAgentSession(session.sessionId,editor),{...session,label:"Renamed",updatedAt:receipt.record.updatedAt});
    store.updateAgentSessionStatus(session.sessionId,editor,SessionStatus.CONNECTING);
    await assert.rejects(sdk.getSessionLabel(room.roomId,session.sessionId),{code:"http",status:409});
    await assert.rejects(sdk.updateSessionLabel(room.roomId,session.sessionId,edit(receipt.record,"Denied")),{code:"http",status:409});
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
