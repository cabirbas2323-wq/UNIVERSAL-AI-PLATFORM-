import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { test } from "node:test";
import { localBearerFingerprint } from "../platform/local-identity.js";

test("private note API rejects authenticated synthetic bearer/fingerprint in request, scope or returned text",async()=>{
  const actor="room-note-bearer-fixture",token=randomBytes(32).toString("base64url"),sha256=localBearerFingerprint(token);
  process.env.NODE_ENV="test";delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;process.env.HOST="127.0.0.1";
  const otherActor="room-note-other-fixture",otherToken=randomBytes(32).toString("base64url");
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:actor,sha256},{actorId:otherActor,sha256:localBearerFingerprint(otherToken)}]);
  const {app,store}=await import("../server.js"),ws=store.createWorkspace("Note bearer fixture",actor),
    room=store.createRoom(ws.workspaceId,actor,"Safe"),historical=store.createRoom(ws.workspaceId,actor,"Historical");
  store.addWorkspaceMember(ws.workspaceId,actor,otherActor,WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId,actor,otherActor,RoomRole.EDITOR);
  store.updateRoomNote(room.roomId,otherActor,{expectedRevision:0,text:"Other private note"});
  // Synthetic legacy record constructed internally, to exercise output redaction.
  store.updateRoomNote(historical.roomId,actor,{expectedRevision:0,text:"Previous "+token});
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const base="http://127.0.0.1:"+address.port+"/api/rooms/";
  const call=(id:string,method="GET",body?:unknown)=>fetch(base+encodeURIComponent(id)+"/note",{method,
    headers:{"authorization":"Bearer "+token,"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  async function denied(response:Response){assert.equal(response.status,400);const body=await response.text();
    assert.ok(!body.toLowerCase().includes(token.toLowerCase())&&!body.toLowerCase().includes(sha256));}
  try{
    for(const text of [token,token.toLowerCase(),sha256.toUpperCase()]){
      await denied(await call(room.roomId,"PATCH",{expectedRevision:0,text}));
      assert.equal(store.getRoomNote(room.roomId,actor).revision,0);
      await denied(await call(text));
    }
    await denied(await call(historical.roomId));
    const valid=await call(room.roomId,"PATCH",{expectedRevision:0,text:"Local note"});
    assert.equal(valid.status,200);assert.equal((await valid.json() as {text:string}).text,"Local note");
    // Raw callers without pin remain compatible. Two authenticated same-room
    // actors have revision 1, as they would after an identity reassignment.
    const url=base+encodeURIComponent(room.roomId)+"/note";
    const invoke=async(method:string,expected:string[],credential:string)=>{
      const payload=method==="PATCH"?JSON.stringify({expectedRevision:1,text:"Synthetic private amendment"}):undefined;
      const headers=["Host",new URL(url).host,"Authorization","Bearer "+credential,"Content-Type","application/json"];
      if(payload!==undefined)headers.push("Content-Length",String(Buffer.byteLength(payload)));
      for(const value of expected)headers.push("X-Uap-Expected-Actor",value);
      return new Promise<{status:number,body:string}>((resolve,reject)=>{
        const outgoing=request(url,{method,headers,signal:AbortSignal.timeout(5000)},async reply=>{
          const chunks:Buffer[]=[];for await(const chunk of reply)chunks.push(Buffer.from(chunk));
          resolve({status:reply.statusCode??0,body:Buffer.concat(chunks).toString()});
        });outgoing.on("error",reject);outgoing.end(payload);
      });
    };
    const originalRead=store.getRoomNote.bind(store),originalWrite=store.updateRoomNote.bind(store);
    let reads=0,writes=0;
    store.getRoomNote=(...args)=>{reads++;return originalRead(...args);};
    store.updateRoomNote=(...args)=>{writes++;return originalWrite(...args);};
    try{
      for(const method of ["GET","PATCH"]){
        for(const values of [[actor],[otherActor,otherActor],[otherActor,actor],[otherActor+","+otherActor],[""],["a/b"],[token]]){
          const rejected=await invoke(method,values,otherToken);
          assert.equal(rejected.status,403);
          assert.equal(rejected.body,JSON.stringify({error:"Private room note identity precondition failed.",type:"AccessDeniedError"}));
        }
      }
      assert.deepEqual({reads,writes},{reads:0,writes:0});
      assert.equal(originalRead(room.roomId,actor).text,"Local note");
      assert.equal(originalRead(room.roomId,otherActor).text,"Other private note");
      const allowed=await invoke("GET",[otherActor],otherToken);
      assert.equal(allowed.status,200);assert.equal(JSON.parse(allowed.body).text,"Other private note");
      assert.equal((await invoke("PATCH",[otherActor],otherToken)).status,200);
      assert.equal(originalRead(room.roomId,otherActor).text,"Synthetic private amendment");
      assert.equal(originalRead(room.roomId,actor).text,"Local note");
    }finally{store.getRoomNote=originalRead;store.updateRoomNote=originalWrite;}
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));delete process.env.UAP_LOCAL_AUTH_JSON;}
});
