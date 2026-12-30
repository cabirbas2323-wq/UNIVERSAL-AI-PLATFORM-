import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { LocalRoomClient } from "../sdk/index.js";

test("exact move binding rejects uncertain/ambiguous wire outcomes without replay",async()=>{
  const actorId="move-fixture",token="A".repeat(43),fingerprint=createHash("sha256").update(token).digest("hex");
  const createdAt="2026-12-30T01:00:00.000Z",workspaceId="ws",sourceRoomId="from",destinationRoomId="to",sessionId="old";
  const input={workspaceId,sourceRoomId,destinationRoomId,sessionId};
  const source={sessionId,roomId:sourceRoomId,ownerUserId:actorId,provider:"local",label:"Same name",status:"created",messagingEnabled:false,createdAt,updatedAt:createdAt};
  const stopped={...source,status:"stopped"},fresh={...source,sessionId:"new",roomId:destinationRoomId};
  const summary=(record:typeof source)=>({sessionId:record.sessionId,roomId:record.roomId,provider:record.provider,label:record.label,status:record.status,ownedBySelf:true});
  const room=(roomId:string)=>({roomId,workspaceId,name:roomId,ownerUserId:actorId,templateId:null,createdAt,selfRole:"owner"});
  let mode="normal",posts=0,committed=false;
  const server=createServer((req,res)=>{
    const url=req.url??"";const send=(value:unknown,status=200)=>{res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(value))};
    if(req.method==="POST"){
      assert.equal(url,"/api/sessions/old/move");posts++;committed=true;
      if(mode==="lost")return send({error:"synthetic"},502);
      if(mode==="duplicate") {res.writeHead(201,{"content-type":"application/json"});return res.end('{"sourceSession":'+JSON.stringify(stopped)+',"session":'+JSON.stringify(fresh)+',"session":'+JSON.stringify(fresh)+'}')}
      if(mode==="spoof")return send({sourceSession:stopped,session:{...fresh,sessionId:"existing"}},201);
      if(mode==="wrong-status")return send({sourceSession:stopped,session:fresh},200);
      return send({sourceSession:stopped,session:fresh},201);
    }
    if(url==="/api/identity")return send({actorId,mode:"local-bearer"});
    if(url==="/api/workspaces")return send({workspaces:[{workspaceId,name:"Fixture",ownerUserId:actorId,createdAt,selfRole:"owner"}]});
    if(url==="/api/workspaces/ws/rooms")return send({rooms:mode==="duplicate-room"
      ? [room(sourceRoomId),room(destinationRoomId),room(destinationRoomId)] : [room(sourceRoomId),room(destinationRoomId)]});
    if(url==="/api/rooms/from/session-summaries")return send({sessions:[summary(committed?stopped:source)]});
    if(url==="/api/rooms/to/session-summaries"){
      const existing={...fresh,sessionId:"existing"};
      return send({sessions:committed?[summary(existing),summary(fresh)]:[summary(existing)]});
    }
    if(url==="/api/sessions/old/configuration")return send({session:committed?stopped:source});
    if(url==="/api/sessions/new/configuration")return send({session:mode==="fingerprint"?{...fresh,label:fingerprint}:fresh});
    return send({},404);
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  try{
    const client=new LocalRoomClient({baseUrl:`http://127.0.0.1:${address.port}`,auth:{mode:"bearer",token}});
    assert.equal((await client.moveCreatedSessionVerified(input)).status,"verified");assert.equal(posts,1);
    for(const next of ["lost","duplicate","spoof","wrong-status","fingerprint"]){
      mode=next;committed=false;const before:number=posts;
      assert.deepEqual(await client.moveCreatedSessionVerified(input),{status:"unknown",workspaceId,sourceRoomId,destinationRoomId,sourceSessionId:sessionId});
      assert.equal(posts,before+1);
    }
    mode="duplicate-room";committed=false;const before:number=posts;
    await assert.rejects(client.moveCreatedSessionVerified(input),{code:"response"});assert.equal(posts,before);
    await assert.rejects(client.moveCreatedSessionVerified({...input,sessionId:token}),{code:"input"});assert.equal(posts,before);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()))}
});
