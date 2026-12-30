import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { localBearerFingerprint } from "../platform/local-identity.js";

test("private note API rejects authenticated synthetic bearer/fingerprint in request, scope or returned text",async()=>{
  const actor="room-note-bearer-fixture",token=randomBytes(32).toString("base64url"),sha256=localBearerFingerprint(token);
  process.env.NODE_ENV="test";delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;process.env.HOST="127.0.0.1";
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:actor,sha256}]);
  const {app,store}=await import("../server.js"),ws=store.createWorkspace("Note bearer fixture",actor),
    room=store.createRoom(ws.workspaceId,actor,"Safe"),historical=store.createRoom(ws.workspaceId,actor,"Historical");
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
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));delete process.env.UAP_LOCAL_AUTH_JSON;}
});
