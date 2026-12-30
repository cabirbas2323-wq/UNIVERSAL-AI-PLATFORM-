import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {request as httpRequest} from "node:http";
import {localBearerFingerprint} from "../platform/local-identity.js";
import {RoomRole,WorkspaceRole} from "../platform/models.js";
import {defaultRoomDirectoryName} from "../platform/default-room-folder.js";
const scratch=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),"uap-local-folder-http-")));
const owner="user_owner",viewer="folder-viewer",otherOwner="folder-owner";
const keys=new Map([owner,viewer,otherOwner].map(actor=>[actor,randomBytes(32).toString("base64url")]));
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.HOST="127.0.0.1";
delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([...keys].map(([actorId,key])=>({actorId,sha256:localBearerFingerprint(key)})));
const root=join(scratch,"workspaces");process.env.UAP_WORKSPACE_ROOT=root;
const {app,store,acpManager,mcpManager}=await import("../server.js");

test("real secure local Bearer route checks actor and exact room/workspace owner before metadata, never writes or echoes private path on denial",async()=>{
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const port=addr.port;const origin="http://127.0.0.1:"+port;
  const endpoint=(room:string)=>"/api/rooms/"+encodeURIComponent(room)+"/local-work-folder";
  const get=(room:string,actor:string,expected:string|undefined=actor,extra="")=>fetch(origin+endpoint(room)+extra,{headers:{
    ...(keys.has(actor)?{Authorization:"Bearer "+keys.get(actor)}:{}),
    ...(expected===undefined?{}:{"x-uap-expected-actor":expected})},signal:AbortSignal.timeout(5000)});
  const other=store.createWorkspace("Fixture",otherOwner);
  store.addWorkspaceMember(other.workspaceId,otherOwner,owner,WorkspaceRole.EDITOR);
  const owned=store.createRoom(other.workspaceId,owner,"Scoped owner room"),foreign=store.createRoom(other.workspaceId,otherOwner,"Foreign");
  store.addRoomMember(foreign.roomId,otherOwner,owner,RoomRole.EDITOR);
  store.addWorkspaceMember("ws_default",owner,viewer,WorkspaceRole.VIEWER);store.addRoomMember("room_default",owner,viewer,RoomRole.VIEWER);
  let reads=0;const original=fs.lstatSync;
  const spy=test.mock.method(fs,"lstatSync",(...args:Parameters<typeof fs.lstatSync>)=>{
    if(typeof args[0]==="string"&&(args[0]===scratch||args[0].startsWith(root)))reads++;
    return Reflect.apply(original,fs,args);
  });
  try{
    const deniedCases=[
      [get("room_default","unauthenticated"),401],
      [get("room_default",owner,"other"),403],
      [get("room_default",viewer),403],
      [get(foreign.roomId,otherOwner),403],
      [get(foreign.roomId,owner),403],
      [get("room_default",owner,owner,"?path=private-path"),400],
      [fetch(origin+endpoint("room_default"),{headers:{Authorization:"Bearer "+keys.get(owner)}}),403],
    ] as const;
    for(const [pending,status] of deniedCases){const response=await pending;assert.equal(response.status,status);assert.doesNotMatch(await response.text(),/workspaces|private-path/);}
    assert.equal(reads,0);
    // Exact GET only, reject body and duplicate expected header before metadata.
    async function raw(method:string,duplicate=false,body?:string){
      return new Promise<{status:number,body:string}>((resolve,reject)=>{
        const headers=["Host","127.0.0.1:"+port,"Authorization","Bearer "+keys.get(owner),
          "x-uap-expected-actor",owner,...(duplicate?["x-uap-expected-actor",owner]:[]),
          ...(body===undefined?[]:["Content-Type","application/json","Content-Length",String(Buffer.byteLength(body))])];
        const r=httpRequest(origin+endpoint("room_default"),{method,headers},res=>{
          let text="";res.setEncoding("utf8").on("data",s=>text+=s).on("end",()=>resolve({status:res.statusCode!,body:text}));});
        r.on("error",reject);r.end(body);
      });
    }
    assert.equal((await raw("HEAD")).status,400);
    assert.equal((await raw("GET",true)).status,403);
    assert.equal((await raw("GET",false,"{private-path")).status,400);
    assert.equal(reads,0);
    const expected=join(root,defaultRoomDirectoryName("room_default"));
    const missingRoot=await get("room_default",owner);assert.equal(missingRoot.status,200);
    assert.deepEqual(await missingRoot.json(),{roomId:"room_default",relativeDirectory:defaultRoomDirectoryName("room_default"),status:"unverified",absolutePath:null});
    assert.ok(!fs.existsSync(root));assert.ok(reads>0);
    fs.mkdirSync(root);
    const missing=await get("room_default",owner);assert.equal(missing.status,200);assert.equal(missing.headers.get("cache-control"),"no-store");
    assert.deepEqual(await missing.json(),{roomId:"room_default",relativeDirectory:defaultRoomDirectoryName("room_default"),status:"directory_missing",absolutePath:expected});
    assert.ok(!fs.existsSync(expected));
    fs.mkdirSync(expected);
    const present=await get("room_default",owner);assert.equal((await present.json()).status,"directory_present");
    fs.rmSync(expected,{recursive:true});const alias=join(root,"different");fs.mkdirSync(alias);fs.symlinkSync(alias,expected,"junction");
    assert.equal((await (await get("room_default",owner)).json()).absolutePath,null);
    fs.rmSync(expected,{recursive:true});
    assert.equal((await get(owned.roomId,owner)).status,200);
    const before=reads;store.addWorkspaceMember(other.workspaceId,otherOwner,owner,WorkspaceRole.VIEWER);
    assert.equal((await get(owned.roomId,owner)).status,403);assert.equal(reads,before);
    assert.equal(store.listRoomSessions("room_default",owner).length,0);
  }finally{
    spy.mock.restore();
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    await acpManager.stopAll();await mcpManager.stopAll();
    fs.rmSync(scratch,{recursive:true,force:true});
  }
});
