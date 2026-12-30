import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes, createHash } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError, type RoomNote } from "../sdk/index.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { localBearerFingerprint } from "../platform/local-identity.js";

const roomId="room-note-sdk",actorId="private-note-owner",otherActor="different-actor";
const token=randomBytes(32).toString("base64url"),fingerprint=createHash("sha256").update(token).digest("hex").toUpperCase();
const timestamp="2026-01-01T00:00:00.000Z";
const existing:RoomNote={roomId,text:"Previous private",revision:1,updatedAt:timestamp};
const absent:RoomNote={roomId,text:"",revision:0,updatedAt:null};
const edit=(record:RoomNote,text:string)=>({expectedRevision:record.revision,text});

test("private note SDK confirms canonical explicit actor and rejects unsafe input without I/O",async()=>{
  let requests=0;
  const server=createServer((_,res)=>{requests++;res.end();});server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const baseUrl="http://127.0.0.1:"+address.port;
  const client=new LocalRoomClient({baseUrl,auth:{mode:"bearer",token}}),development=new LocalRoomClient({baseUrl,auth:{mode:"development",actorId}});
  try{
    const good=edit(existing,"New"),getter={...good,get text():string{throw Error("getter must not run");}};
    const proxy=new Proxy({}, {ownKeys(){throw Error("proxy must not run");}});
    for(const input of [
      {...good,text:"x".repeat(4001)},{...good,text:"x\r"},{...good,text:"\u0000"},{...good,text:"\u202eX"},
      {...good,text:"\ud800"},{...good,text:token.toLowerCase()},{...good,text:fingerprint},{...good,actorId:otherActor},
      {...good,expectedRevision:-1},{...good,expectedRevision:1.5},{...good,expectedRevision:"1"},
      {...good,expectedRevision:Number.MAX_SAFE_INTEGER+1},Object.defineProperty({...good},"hidden",{value:1}),
      {...good,[Symbol()]:1},getter,proxy,{},null,
    ])await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,input as never),{code:"input"});
    for(const bad of ["..","a/b","a\\b"," room","\u202e","x".repeat(129),token.toLowerCase(),fingerprint])
      await assert.rejects(client.getPrivateRoomNote(bad,actorId),{code:"input"});
    for(const bad of ["", " actor","actor ","-invalid","a/b","x".repeat(129),token.toLowerCase(),fingerprint])
      await assert.rejects(client.getPrivateRoomNote(roomId,bad),{code:"input"});
    await assert.rejects(development.getPrivateRoomNote(roomId,otherActor),{code:"private_note_actor_mismatch"});
    await assert.rejects(development.updatePrivateRoomNote(roomId,otherActor,good),{code:"private_note_actor_mismatch"});
    assert.equal(requests,0);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("private note SDK pins actor around reads and one explicit mutation, rejects ambiguous responses and withholds text",async()=>{
  let current:RoomNote=existing,mode="good",identityGets=0,noteGets=0,patches=0,postPatch=false;
  let expectedBody=edit(existing,"  New\n\tline ");
  const path="/api/rooms/"+roomId+"/note";
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers.authorization,"Bearer "+token);
    res.setHeader("content-type","application/json");
    const json=(value:unknown,status=200)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(req.url==="/api/identity"){
      assert.equal(req.method,"GET");identityGets++;
      if(mode==="wrong-actor-before"||mode==="actor-changed-after-read"&&noteGets>0||
        mode==="actor-changed-before-readback"&&postPatch||mode==="actor-changed-after-readback"&&postPatch&&noteGets>1)
        return json({actorId:otherActor,mode:"local-bearer"});
      if(mode==="wrong-mode")return json({actorId,mode:"development-header"});
      if(mode==="identity-extra")return json({actorId,mode:"local-bearer",token});
      if(mode==="identity-fingerprint")return json({actorId:fingerprint,mode:"local-bearer"});
      if(mode==="identity-status")return json({actorId,mode:"local-bearer"},201);
      if(mode==="identity-duplicate"){res.end('{"actorId":"'+actorId+'","\\u0061ctorId":"'+actorId+'","mode":"local-bearer"}');return;}
      return json({actorId,mode:"local-bearer"});
    }
    assert.equal(req.url,path);
    assert.equal(req.headers["x-uap-expected-actor"],actorId);
    if(req.method==="GET"){
      noteGets++;
      if(mode==="wrong-room")return json({...current,roomId:"other"});
      if(mode==="actor-field")return json({...current,actorId:otherActor});
      if(mode==="noncanonical-lf")return json({...current,text:"a\r\nb"});
      if(mode==="control-text")return json({...current,text:"x\u0007"});
      if(mode==="oversized")return json({...current,text:"x".repeat(4001)});
      if(mode==="bad-revision")return json({...current,revision:0});
      if(mode==="bad-time")return json({...current,updatedAt:null});
      if(mode==="bad-virtual-time")return json({...absent,updatedAt:timestamp});
      if(mode==="bad-virtual-text")return json({...absent,text:"should not exist"});
      if(mode==="credential-get")return json({...current,text:fingerprint});
      if(mode==="wrong-get-status")return json(current,201);
      if(mode==="duplicate-get"){res.end(JSON.stringify(current).slice(0,-1)+',"\\u0074ext":"duplicate"}');return;}
      if(mode==="readback-different"&&postPatch)return json({...current,revision:current.revision+1});
      if(mode==="readback-lost"&&postPatch){res.destroy();return;}
      return json(current);
    }
    assert.equal(req.method,"PATCH");patches++;postPatch=true;
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
    const actual=JSON.parse(Buffer.concat(chunks).toString());assert.deepEqual(actual,expectedBody);
    if(mode==="explicit-conflict")return json({error:"private previous "+token},409);
    const old=current;
    const changed=actual.text!==current.text;
    const next:RoomNote={roomId,text:actual.text,revision:current.revision+Number(changed),updatedAt:changed?timestamp:current.updatedAt};
    current=next;
    if(mode==="lost-patch"){res.destroy();return;}
    if(mode==="wrong-patch-status")return json(next,202);
    if(mode==="wrong-patch-room")return json({...next,roomId:"other"});
    if(mode==="wrong-patch-text")return json({...next,text:"Wrong private"});
    if(mode==="wrong-patch-revision")return json({...next,revision:next.revision+1});
    if(mode==="wrong-patch-time")return json({...next,updatedAt:"2025-01-01T00:00:00.000Z"});
    if(mode==="no-op-changed-time")return json({...next,updatedAt:"2026-01-01T00:00:00.005Z"});
    if(mode==="duplicate-patch"){res.end(JSON.stringify(next).slice(0,-1)+',"\\u0072evision":'+old.revision+'}');return;}
    if(mode==="credential-patch")return json({...next,text:fingerprint});
    return json(next);
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"bearer",token}});
  const reset=(m:string,record=existing,text="  New\n\tline ")=>{mode=m;current=record;expectedBody=edit(record,text);identityGets=0;noteGets=0;postPatch=false;};
  try{
    for(const m of ["wrong-actor-before","wrong-mode","identity-extra","identity-fingerprint","identity-status","identity-duplicate"]){
      reset(m);await assert.rejects(client.getPrivateRoomNote(roomId,actorId),{code:m==="wrong-actor-before"||m==="wrong-mode"?"private_note_actor_mismatch":"response"});
      assert.equal(noteGets,0);await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,expectedBody));assert.equal(patches,0);
    }
    reset("actor-changed-after-read");
    await assert.rejects(client.getPrivateRoomNote(roomId,actorId),{code:"private_note_actor_mismatch"});
    assert.equal(noteGets,1);reset("actor-changed-after-read");
    await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,expectedBody),{code:"private_note_actor_mismatch"});
    assert.equal(patches,0);
    for(const m of ["wrong-room","actor-field","noncanonical-lf","control-text","oversized","bad-revision","bad-time","bad-virtual-time","bad-virtual-text","credential-get","wrong-get-status","duplicate-get"]){
      reset(m);await assert.rejects(client.getPrivateRoomNote(roomId,actorId),{code:"response"});
      await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,expectedBody),{code:"response"});
    }
    assert.equal(patches,0);
    reset("good");assert.deepEqual(await client.getPrivateRoomNote(roomId,actorId),existing);assert.equal(identityGets,2);assert.equal(noteGets,1);
    await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,{...expectedBody,expectedRevision:0}),{code:"private_note_conflict"});
    reset("good",{...existing,revision:Number.MAX_SAFE_INTEGER});
    await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,expectedBody),{code:"private_note_conflict"});
    assert.equal(patches,0);
    reset("explicit-conflict");
    await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,expectedBody),e=>e instanceof LocalRoomClientError&&e.code==="http"&&e.status===409&&
      !e.message.includes(token)&&!e.message.includes("private previous"));
    for(const m of ["lost-patch","wrong-patch-status","wrong-patch-room","wrong-patch-text","wrong-patch-revision","wrong-patch-time",
      "no-op-changed-time","duplicate-patch","credential-patch","readback-different","readback-lost",
      "actor-changed-before-readback","actor-changed-after-readback"]){
      reset(m,existing,m==="no-op-changed-time"?existing.text:"  New\n\tline ");
      const before:number=patches;
      assert.deepEqual(await client.updatePrivateRoomNote(roomId,actorId,expectedBody),{roomId,status:"unknown",note:null});
      assert.equal(patches,before+1);
      assert.equal(noteGets,m.startsWith("readback-")||m==="actor-changed-after-readback"?2:1);
    }
    reset("good",absent,"");
    assert.deepEqual(await client.updatePrivateRoomNote(roomId,actorId,expectedBody),{roomId,status:"verified",note:absent});
    reset("good",absent);
    const mutable=edit(absent,"  New\r\n\tline "),promise=client.updatePrivateRoomNote(roomId,actorId,mutable);
    mutable.text="Changed after call";mutable.expectedRevision=1;
    const receipt=await promise;assert.deepEqual(receipt,{roomId,status:"verified",note:current});
    assert.equal(receipt.note?.text,"  New\n\tline ");assert.equal(receipt.note?.revision,1);
    assert.equal(identityGets,4);assert.equal(noteGets,2);
    reset("good",current,"");const cleared=await client.updatePrivateRoomNote(roomId,actorId,expectedBody);
    assert.deepEqual(cleared,{roomId,status:"verified",note:current});assert.equal(cleared.note?.revision,2);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("private note SDK compare-only precondition blocks identity reassignment between checks",async()=>{
  let resolved=actorId,identityGets=0,reassignAfter=1,noteReads=0,noteWrites=0;
  const records=new Map([[actorId,existing],[otherActor,{...existing,text:"Other private"}]]);
  const server=createServer(async(req,res)=>{
    res.setHeader("content-type","application/json");
    const json=(value:unknown,status=200)=>{res.statusCode=status;res.end(JSON.stringify(value));};
    if(req.url==="/api/identity"){
      json({actorId:resolved,mode:"local-bearer"});
      if(++identityGets===reassignAfter)resolved=otherActor;
      return;
    }
    if(req.headers["x-uap-expected-actor"]!==resolved)return json({error:"Identity precondition failed."},403);
    if(req.method==="GET"){noteReads++;return json(records.get(resolved));}
    noteWrites++;const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
    const input=JSON.parse(Buffer.concat(chunks).toString()),previous=records.get(resolved)!;
    const next={...previous,text:input.text,revision:previous.revision+1};
    records.set(resolved,next);return json(next);
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"bearer",token}});
  try{
    await assert.rejects(client.getPrivateRoomNote(roomId,actorId),{code:"http",status:403});
    assert.equal(noteReads,0);
    resolved=actorId;identityGets=0;reassignAfter=2;
    await assert.rejects(client.updatePrivateRoomNote(roomId,actorId,edit(existing,"Synthetic amendment")),{code:"http",status:403});
    assert.equal(noteReads,1);assert.equal(noteWrites,0);
    assert.equal(records.get(actorId)?.text,existing.text);
    assert.equal(records.get(otherActor)?.text,"Other private");
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("private note SDK uses actual authenticated loopback HTTP, never selects another actor, respects viewer/revoked membership",async()=>{
  process.env.NODE_ENV="test";delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;process.env.HOST="127.0.0.1";
  const owner="sdk-note-owner",editor="sdk-note-editor",viewer="sdk-note-viewer";
  const credentials=[owner,editor,viewer].map(actorId=>({actorId,token:randomBytes(32).toString("base64url")}));
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify(credentials.map(c=>({actorId:c.actorId,sha256:localBearerFingerprint(c.token)})));
  const {app,store}=await import("../server.js"),server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const client=(index:number)=>new LocalRoomClient({baseUrl:"http://127.0.0.1:"+address.port,auth:{mode:"bearer",token:credentials[index].token}});
  try{
    const ws=store.createWorkspace("Private note SDK",owner),room=store.createRoom(ws.workspaceId,owner,"Private");
    store.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
    store.addWorkspaceMember(ws.workspaceId,owner,viewer,WorkspaceRole.VIEWER);store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
    const a=client(0),b=client(1),c=client(2),empty={roomId:room.roomId,text:"",revision:0,updatedAt:null};
    assert.deepEqual(await b.getPrivateRoomNote(room.roomId,editor),empty);
    const written=await b.updatePrivateRoomNote(room.roomId,editor,{expectedRevision:0,text:"  Actor B\r\nprivate "});
    assert.equal(written.status,"verified");assert.ok(written.note);assert.equal(written.note.text,"  Actor B\nprivate ");
    assert.deepEqual(await a.getPrivateRoomNote(room.roomId,owner),empty);
    assert.deepEqual(await c.getPrivateRoomNote(room.roomId,viewer),empty);
    await assert.rejects(a.getPrivateRoomNote(room.roomId,editor),{code:"private_note_actor_mismatch"});
    await assert.rejects(a.updatePrivateRoomNote(room.roomId,editor,{expectedRevision:1,text:"Denied"}),{code:"private_note_actor_mismatch"});
    await assert.rejects(b.updatePrivateRoomNote(room.roomId,editor,{expectedRevision:0,text:"Stale"}),{code:"private_note_conflict"});
    await assert.rejects(c.updatePrivateRoomNote(room.roomId,viewer,{expectedRevision:0,text:"Denied"}),{code:"http",status:403});
    store.addRoomMember(room.roomId,owner,editor,RoomRole.VIEWER);
    assert.deepEqual(await b.getPrivateRoomNote(room.roomId,editor),written.note);
    await assert.rejects(b.updatePrivateRoomNote(room.roomId,editor,{expectedRevision:1,text:"Denied"}),{code:"http",status:403});
    store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);store.removeRoomMember(room.roomId,owner,editor);
    await assert.rejects(b.getPrivateRoomNote(room.roomId,editor),{code:"http",status:403});
    store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
    assert.deepEqual(await b.getPrivateRoomNote(room.roomId,editor),written.note);
    assert.deepEqual(store.getRoomNote(room.roomId,owner),empty);assert.equal(store.listRoomSessions(room.roomId,owner).length,0);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));delete process.env.UAP_LOCAL_AUTH_JSON;}
});
