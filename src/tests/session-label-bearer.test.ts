import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { localBearerFingerprint } from "../platform/local-identity.js";

test("label editor never stores or echoes its authenticated synthetic local Bearer/fingerprint",async()=>{
  const actor="session-label-bearer-fixture",token=randomBytes(32).toString("base64url"),sha256=localBearerFingerprint(token);
  process.env.NODE_ENV="test";delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.HOST="127.0.0.1";process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:actor,sha256}]);
  const {app,store}=await import("../server.js");
  const ws=store.createWorkspace("Local bearer fixture",actor),room=store.createRoom(ws.workspaceId,actor,"Room"),
    session=store.createAgentSession(room.roomId,actor,"local","Safe label"),
    historical=store.createAgentSession(room.roomId,actor,"local",token);
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const base="http://127.0.0.1:"+address.port+"/api/rooms/"+room.roomId+"/sessions/";
  try{
    const call=(id:string,method="GET",body?:unknown)=>fetch(base+id+"/label",{method,headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const response=await call(session.sessionId);assert.equal(response.status,200);
    for(const label of [token,token.toLowerCase(),sha256.toUpperCase()]){
      const denied=await call(session.sessionId,"PATCH",{expectedLabel:session.label,expectedUpdatedAt:session.updatedAt,label});
      assert.equal(denied.status,400);const text=await denied.text();assert.ok(!text.toLowerCase().includes(token.toLowerCase())&&!text.toLowerCase().includes(sha256));
      assert.equal(store.getAgentSession(session.sessionId,actor).label,session.label);
    }
    for (const url of [base+token+"/label",base+sha256.toUpperCase()+"/label",
      "http://127.0.0.1:"+address.port+"/api/rooms/"+token+"/sessions/"+session.sessionId+"/label"]) {
      const denied=await fetch(url,{headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(5000)});
      assert.equal(denied.status,400);
      const text=await denied.text();assert.ok(!text.toLowerCase().includes(token.toLowerCase())&&!text.toLowerCase().includes(sha256));
    }
    const historicalDenied=await call(historical.sessionId);assert.equal(historicalDenied.status,400);
    assert.ok(!(await historicalDenied.text()).includes(token));
    const valid=await call(session.sessionId,"PATCH",{expectedLabel:session.label,expectedUpdatedAt:session.updatedAt,label:"Human label"});
    assert.equal(valid.status,200);assert.equal((await valid.json() as {label:string}).label,"Human label");
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));delete process.env.UAP_LOCAL_AUTH_JSON;}
});
