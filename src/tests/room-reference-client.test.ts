import assert from "node:assert/strict";
import test from "node:test";
import {randomBytes,randomUUID} from "node:crypto";
import {createServer,request as httpRequest,type Server,type ServerResponse} from "node:http";
import {once} from "node:events";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {LocalRoomClient,LocalRoomClientError,type RoomReferenceLink} from "../sdk/index.js";
import {localBearerFingerprint} from "../platform/local-identity.js";
import {RoomRole,WorkspaceRole} from "../platform/models.js";
const token=()=>randomBytes(32).toString("base64url");
const input={title:"Kılavuz",url:"https://Docs.Example.COM/Guide"};
const canonical={title:"Kılavuz",url:"https://docs.example.com/Guide"};
const status=(n:number)=>(e:unknown)=>e instanceof LocalRoomClientError&&e.code==="http"&&e.status===n;
const json=(res:ServerResponse,value:unknown,code=200)=>res.writeHead(code,{"content-type":"application/json"}).end(JSON.stringify(value));
async function listen(server:Server){server.listen(0,"127.0.0.1");await once(server,"listening");const addr=server.address();assert.ok(addr&&typeof addr!=="string");return "http://127.0.0.1:"+addr.port;}
async function close(server:Server){server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
const sdk=(origin:string,raw:string)=>new LocalRoomClient({baseUrl:origin,auth:{mode:"bearer",token:raw},timeoutMs:3000});

test("real local Bearer HTTP and SDK use actor preconditions, exact readback, role isolation, no credential or URL access",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-reference-http-")),previous={...process.env};
  const actors=["user_owner","creator","reader","outsider"],tokens=actors.map(()=>token());
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=join(dir,"resources");
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify(actors.map((actorId,i)=>({actorId,sha256:localBearerFingerprint(tokens[i])})));
  let listener:Server|undefined;
  try{
    const {app,store}=await import("../server.js");
    const ws=store.createWorkspace("Reference HTTP","user_owner");
    store.addWorkspaceMember(ws.workspaceId,"user_owner","creator",WorkspaceRole.EDITOR);
    store.addWorkspaceMember(ws.workspaceId,"user_owner","reader",WorkspaceRole.VIEWER);
    const room=store.createRoom(ws.workspaceId,"creator","Room"),other=store.createRoom(ws.workspaceId,"user_owner","Other");
    store.addRoomMember(room.roomId,"creator","reader",RoomRole.VIEWER);
    const requests:{path:string;actor:unknown;method:string}[]=[];
    listener=createServer((req,res)=>{requests.push({path:req.url!,actor:req.headers["x-uap-expected-actor"],method:req.method!});app(req,res);});
    const origin=await listen(listener),owner=sdk(origin,tokens[1]),reader=sdk(origin,tokens[2]),outsider=sdk(origin,tokens[3]),admin=sdk(origin,tokens[0]);
    const path="/api/rooms/"+room.roomId+"/references";
    const request=(method:string,body?:string,expected:string|null="creator",tail="")=>fetch(origin+path+tail,{method,headers:{
      authorization:"Bearer "+tokens[1],"content-type":"application/json",...(expected===null?{}:{"x-uap-expected-actor":expected})},body});
    assert.deepEqual(await owner.listRoomReferences(room.roomId),[]);
    const before=requests.length,created=await owner.addRoomReference(room.roomId,input);
    assert.equal(created.status,"verified");if(created.status!=="verified")throw Error("unverified");
    const link=created.link;assert.equal(created.created,true);assert.deepEqual({...link,title:link.title,url:link.url},{linkId:link.linkId,roomId:room.roomId,...canonical,createdAt:link.createdAt,verified:false});
    assert.deepEqual(requests.slice(before).map(r=>r.method+" "+r.path),["GET /api/identity","POST "+path,"GET "+path,"GET /api/identity"]);
    assert.ok(requests.slice(before).filter(r=>r.path===path).every(r=>r.actor==="creator"));
    assert.deepEqual(await reader.listRoomReferences(room.roomId),[link]);
    await assert.rejects(reader.addRoomReference(room.roomId,input),status(403));
    await assert.rejects(outsider.listRoomReferences(room.roomId),status(403));
    await assert.rejects(owner.listRoomReferences(other.roomId),status(403));
    assert.equal((await owner.addRoomReference(room.roomId,canonical)).status,"verified");
    await assert.rejects(owner.addRoomReference(room.roomId,{...canonical,title:"Other title"}),status(409));
    assert.equal((await request("GET",undefined,null)).status,403);
    assert.equal((await request("GET",undefined,"reader")).status,403);
    const duplicateHeader=await new Promise<number>((resolve,reject)=>{
      const r=httpRequest(origin+path,{headers:["host",new URL(origin).host,"authorization","Bearer "+tokens[1],"x-uap-expected-actor","creator","x-uap-expected-actor","creator"]},res=>{res.resume();resolve(res.statusCode!);});
      r.on("error",reject);r.end();
    });assert.equal(duplicateHeader,403);
    for(const raw of ['{"title":"A","title":"B","url":"https://example.com/"}',
      '{"title":"A","url":"https://example.com/","credential":"PRIVATE"}',
      '{"title":"A","url":"https://user:PRIVATE@example.com/"}',
      JSON.stringify({title:tokens[1],url:canonical.url}),
      JSON.stringify({title:"A",url:"https://example.com/"+tokens[1]})]){
      const response=await request("POST",raw);assert.equal(response.status,400);
      assert.doesNotMatch(await response.text(),new RegExp("PRIVATE|"+tokens[1]));
    }
    assert.equal((await request("POST",JSON.stringify({title:"A".repeat(5000),url:canonical.url}))).status,413);
    assert.equal((await request("DELETE","{\"unexpected\":true}","creator","/"+link.linkId)).status,400);
    assert.equal((await request("GET",undefined,"creator","?secret=PRIVATE")).status,400);
    const prior=requests.length;await assert.rejects(owner.addRoomReference(room.roomId,{title:tokens[1],url:canonical.url}),/input/i);
    assert.equal(requests.length,prior);
    store.addWorkspaceMember(ws.workspaceId,"user_owner","creator",WorkspaceRole.VIEWER);
    await assert.rejects(owner.removeRoomReference(room.roomId,link.linkId),status(403));
    assert.deepEqual(await owner.listRoomReferences(room.roomId),[link]);
    store.addWorkspaceMember(ws.workspaceId,"user_owner","creator",WorkspaceRole.EDITOR);
    const foreign=await admin.addRoomReference(other.roomId,input);assert.equal(foreign.status,"verified");
    if(foreign.status!=="verified")throw Error("missing");
    assert.deepEqual(await owner.removeRoomReference(room.roomId,foreign.link.linkId),{roomId:room.roomId,linkId:foreign.link.linkId,status:"verified",removed:false});
    const removed=await owner.removeRoomReference(room.roomId,link.linkId);assert.equal(removed.status,"verified");
    assert.deepEqual(await owner.listRoomReferences(room.roomId),[]);
    assert.equal((await admin.listRoomReferences(other.roomId)).length,1);
    assert.ok(requests.every(r=>r.path.startsWith("/api/rooms/")||r.path==="/api/identity"));
  }finally{
    if(listener)await close(listener);
    for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];
    Object.assign(process.env,previous);rmSync(dir,{recursive:true,force:true});
  }
});
test("unknown write/readback and identity rebind fail without repost/delete retry or raw metadata leakage",async()=>{
  const roomId="fixture-room",link:RoomReferenceLink={roomId,linkId:randomUUID(),...canonical,createdAt:new Date().toISOString(),verified:false};
  let actor="creator",mode="valid",writes=0,reads=0,identityReads=0;
  const raw=token(),server=createServer((req,res)=>{
    if(req.url==="/api/identity"){identityReads++;return json(res,{actorId:actor,mode:"local-bearer"});}
    if(req.headers["x-uap-expected-actor"]!==actor)return json(res,{error:"denied"},403);
    if(req.method==="POST"){
      writes++;req.resume();
      if(mode==="ambiguous")return res.writeHead(201,{"content-type":"application/json"}).end('{"link":'+JSON.stringify(link)+',"created":true,"created":true}');
      if(mode==="rebind")actor="other";
      return json(res,{link,created:true},201);
    }
    if(req.method==="DELETE"){writes++;return json(res,{linkId:link.linkId,removed:true});}
    reads++;
    if(mode==="malformed")return json(res,{links:[{...link,url:"https://localhost/PRIVATE"}]});
    if(mode==="missing")return json(res,{links:[]});
    return json(res,{links:[link]});
  });
  const origin=await listen(server),client=sdk(origin,raw);
  try{
    mode="ambiguous";assert.equal((await client.addRoomReference(roomId,input)).status,"unknown");assert.equal(writes,1);assert.equal(reads,0);
    mode="missing";assert.equal((await client.addRoomReference(roomId,input)).status,"unknown");assert.equal(writes,2);assert.equal(reads,1);
    mode="malformed";assert.equal((await client.addRoomReference(roomId,input)).status,"unknown");assert.equal(writes,3);assert.equal(reads,2);
    mode="rebind";assert.equal((await client.addRoomReference(roomId,input)).status,"unknown");assert.equal(writes,4);
    actor="creator";mode="valid";assert.equal((await client.removeRoomReference(roomId,link.linkId)).status,"unknown");assert.equal(writes,5);
    assert.ok(identityReads>=5);
  }finally{await close(server);}
});
