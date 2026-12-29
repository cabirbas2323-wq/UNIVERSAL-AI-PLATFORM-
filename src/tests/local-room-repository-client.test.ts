import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer,type IncomingMessage,type Server,type ServerResponse } from "node:http";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalRoomClient,LocalRoomClientError,type RoomRepositoryLink,type RoomRepositoryInput,
  type LocalRoomRepositoryAddReceipt,type LocalRoomRepositoryRemoveReceipt } from "../sdk/index.js";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { RoomRole,WorkspaceRole } from "../platform/models.js";

const token=()=>randomBytes(32).toString("base64url");
const canonical="https://github.com/synthetic-owner/example-repo";
const input:RoomRepositoryInput={url:"https://github.com/Synthetic-Owner/Example-Repo",kind:"fork"};
const rawFixture=token();
async function listen(server:Server):Promise<string>{
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  return "http://127.0.0.1:"+address.port;
}
async function close(server:Server):Promise<void>{
  server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
}
const sdk=(url:string,raw=rawFixture,timeoutMs=5000)=>new LocalRoomClient({baseUrl:url,auth:{mode:"bearer",token:raw},timeoutMs});
const json=(res:ServerResponse,value:unknown,status=200)=>res.writeHead(status,{"content-type":"application/json","cache-control":"no-store"}).end(JSON.stringify(value));
const exactError=(code:string,status?:number)=>(error:unknown)=>{
  assert.ok(error instanceof LocalRoomClientError);
  assert.equal(error.code,code);if(status!==undefined)assert.equal(error.status,status);
  assert.ok(!error.message.includes(rawFixture));return true;
};
function addVerified(receipt:LocalRoomRepositoryAddReceipt,expectedCreated:boolean):RoomRepositoryLink{
  assert.equal(receipt.status,"verified");
  if(receipt.status!=="verified")throw Error("Expected verified local metadata.");
  assert.equal(receipt.created,expectedCreated);assert.equal(receipt.link.verified,false);return receipt.link;
}
function removeVerified(receipt:LocalRoomRepositoryRemoveReceipt,expectedRemoved:boolean){
  assert.equal(receipt.status,"verified");
  if(receipt.status!=="verified")throw Error("Expected verified local metadata.");
  assert.equal(receipt.removed,expectedRemoved);
}

test("repository SDK uses actual loopback Bearer role authorization, exact readback, idempotent replay and scoped metadata",async()=>{
  const temp=mkdtempSync(join(tmpdir(),"uap-repository-sdk-"));
  const prior={...process.env};
  const owner="user_owner",creator="repository_sdk_creator",viewer="repository_sdk_viewer",
    editor="repository_sdk_editor",outsider="repository_sdk_outsider";
  const rawOwner=token(),rawCreator=token(),rawViewer=token(),rawEditor=token(),rawOutsider=token();
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.HOST="127.0.0.1";process.env.PORT="0";
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.UAP_WORKSPACE_ROOT=join(temp,"resources");
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([[owner,rawOwner],[creator,rawCreator],[viewer,rawViewer],[editor,rawEditor],[outsider,rawOutsider]]
    .map(([actorId,secret])=>({actorId,sha256:localBearerFingerprint(secret)})));
  try{
    const {app,store}=await import("../server.js");
    const space=store.createWorkspace("Synthetic UAP repo fixture",owner);
    store.addWorkspaceMember(space.workspaceId,owner,creator,WorkspaceRole.EDITOR);
    store.addWorkspaceMember(space.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
    store.addWorkspaceMember(space.workspaceId,owner,editor,WorkspaceRole.EDITOR);
    const room=store.createRoom(space.workspaceId,creator,"Fixture room"),other=store.createRoom(space.workspaceId,owner,"Other room");
    store.addRoomMember(room.roomId,creator,viewer,RoomRole.VIEWER);
    store.addRoomMember(room.roomId,creator,editor,RoomRole.EDITOR);
    const requests:string[]=[];
    const listener=createServer((req,res)=>{assert.equal(req.headers["x-actor-user-id"],undefined);requests.push(req.method+" "+req.url);app(req,res);});
    const base=await listen(listener),a=sdk(base,rawCreator),b=sdk(base,rawViewer),e=sdk(base,rawEditor),o=sdk(base,rawOutsider),r=sdk(base,rawOwner);
    const catalog="/api/rooms/"+room.roomId+"/repositories";
    try{
      assert.deepEqual(await a.listRoomRepositories(room.roomId),[]);
      const before=requests.length;
      const first=addVerified(await a.addRoomRepository(room.roomId,input),true);
      assert.equal(first.url,canonical);assert.equal(first.roomId,room.roomId);assert.equal(first.kind,"fork");
      assert.deepEqual(requests.slice(before),["POST "+catalog,"GET "+catalog]);
      for(const member of [a,b,e])assert.deepEqual(await member.listRoomRepositories(room.roomId),[first]);
      for(const member of [b,e,o]){
        await assert.rejects(member.addRoomRepository(room.roomId,input),exactError("http",403));
        await assert.rejects(member.removeRoomRepository(room.roomId,first.linkId),exactError("http",403));
      }
      await assert.rejects(o.listRoomRepositories(room.roomId),exactError("http",403));
      await assert.rejects(a.listRoomRepositories(other.roomId),exactError("http",403));
      const duplicate=addVerified(await a.addRoomRepository(room.roomId,{url:canonical,kind:"fork"}),false);
      assert.deepEqual(duplicate,first);await assert.rejects(a.addRoomRepository(room.roomId,{url:canonical,kind:"repo"}),exactError("http",409));
      const foreign=addVerified(await r.addRoomRepository(other.roomId,{url:canonical,kind:"repo"}),true);
      assert.notEqual(foreign.linkId,first.linkId);
      removeVerified(await a.removeRoomRepository(room.roomId,foreign.linkId),false);
      assert.deepEqual(await r.listRoomRepositories(other.roomId),[foreign]);

      // Workspace downgrade denies owner mutations while room member read works.
      store.addWorkspaceMember(space.workspaceId,owner,creator,WorkspaceRole.VIEWER);
      await assert.rejects(a.addRoomRepository(room.roomId,input),exactError("http",403));
      await assert.rejects(a.removeRoomRepository(room.roomId,first.linkId),exactError("http",403));
      assert.deepEqual(await a.listRoomRepositories(room.roomId),[first]);
      store.addWorkspaceMember(space.workspaceId,owner,creator,WorkspaceRole.EDITOR);
      store.removeRoomMember(room.roomId,creator,viewer);
      await assert.rejects(b.listRoomRepositories(room.roomId),exactError("http",403));

      const deleteBefore=requests.length;
      removeVerified(await a.removeRoomRepository(room.roomId,first.linkId),true);
      assert.deepEqual(requests.slice(deleteBefore),["DELETE "+catalog+"/"+first.linkId,"GET "+catalog]);
      assert.deepEqual(await a.listRoomRepositories(room.roomId),[]);
      removeVerified(await a.removeRoomRepository(room.roomId,first.linkId),false);
      const readded=addVerified(await a.addRoomRepository(room.roomId,input),true);
      assert.notEqual(readded.linkId,first.linkId);
      removeVerified(await a.removeRoomRepository(room.roomId,first.linkId),false);
      assert.deepEqual(await a.listRoomRepositories(room.roomId),[readded]);

      const preInvalid=requests.length;
      const secret=token();
      const malformed=[
        {url:"https://github.com/a/"+rawCreator,kind:"repo"},
        {url:"https://github.com/a/"+localBearerFingerprint(rawCreator),kind:"repo"},
        {url:"https://a:"+secret+"@github.com/a/b",kind:"repo"},
        {url:canonical+"?token="+secret,kind:"repo"},
        {url:canonical+"#"+secret,kind:"repo"},
        {url:"https://github.com/a/b.git",kind:"repo"},
        {url:"https://github.com/a/b\n",kind:"repo"},
        {url:"https://github.com/a--b/repo",kind:"repo"},
        {url:"https://github.com/a/..",kind:"repo"},
        {url:"https://github.com/a/%2fb",kind:"repo"},
        {url:"http://github.com/a/b",kind:"repo"},
        {url:canonical,kind:"verified"},
        {url:canonical,kind:"repo",token:secret},
        {url:canonical,kind:"repo",verified:true},
        {url:canonical,kind:"repo",roomId:other.roomId},
      ];
      for(const invalid of malformed)await assert.rejects(a.addRoomRepository(room.roomId,invalid as RoomRepositoryInput),error=>{
        assert.ok(exactError("input")(error));assert.ok(!(error as Error).message.includes(secret));return true;
      });
      let getterRead=false;
      const accessor={get url(){getterRead=true;return canonical;},kind:"repo" as const};
      await assert.rejects(a.addRoomRepository(room.roomId,accessor),exactError("input"));assert.equal(getterRead,false);
      for(const bad of ["","../escape"," room","room ",".",rawCreator,localBearerFingerprint(rawCreator)]){
        await assert.rejects(a.listRoomRepositories(bad),exactError("input"));
        await assert.rejects(a.addRoomRepository(bad,input),exactError("input"));
      }
      for(const bad of ["../new-path","not-an-id",first.linkId.toUpperCase(),first.linkId+"\n"])
        await assert.rejects(a.removeRoomRepository(room.roomId,bad),exactError("input"));
      assert.equal(requests.length,preInvalid);
      assert.equal(store.listRoomRepositories(room.roomId,creator).length,1);
    }finally{await close(listener);}
  }finally{
    for(const key of Object.keys(process.env))if(!Object.hasOwn(prior,key))delete process.env[key];
    Object.assign(process.env,prior);rmSync(temp,{recursive:true,force:true,maxRetries:5});
  }
});

test("repository SDK rejects malformed room projections and returns explicit unknown without replay on uncertain writes",async()=>{
  const roomId="repository_fixture",linkId=randomUUID();
  const path="/api/rooms/"+roomId+"/repositories";
  const link:RoomRepositoryLink={roomId,linkId,url:canonical,kind:"fork",createdAt:"2026-12-29T10:00:00.000Z",verified:false};
  let calls:string[]=[],mode="list",listValue:unknown={links:[link]},receiptValue:unknown={link,created:true},
    receiptStatus=201,afterWrite:unknown={links:[link]},writeState=false,dropReadback=false,wireRaw="";
  const bodies:unknown[]=[];
  const server=createServer((req:IncomingMessage,res:ServerResponse)=>{
    void(async()=>{
      assert.equal(req.headers.authorization,"Bearer "+rawFixture);
      assert.equal(req.headers["x-actor-user-id"],undefined);
      assert.ok(req.url===path||req.url===path+"/"+linkId);
      calls.push(req.method+" "+req.url);
      const bytes:Buffer[]=[];for await(const chunk of req)bytes.push(Buffer.from(chunk));
      const body=Buffer.concat(bytes).toString("utf8");
      bodies.push(body?JSON.parse(body):null);
      if(req.method==="GET"){
        if(dropReadback){req.socket.destroy();return;}
        if(mode==="read-denied")return json(res,{secret:rawFixture},403);
        if(mode==="list")return json(res,listValue);
        if(mode==="raw-list")return res.writeHead(200,{"content-type":"application/json"}).end(wireRaw);
        if(mode==="list-wrong-status")return json(res,listValue,201);
        if(mode==="readback-denied")return json(res,{secret:rawFixture},403);
        return json(res,afterWrite);
      }
      if(req.method==="POST"){
        assert.deepEqual(bodies.at(-1),{url:canonical,kind:"fork"});
        if(mode==="lost"){writeState=true;req.socket.destroy();return;}
        if(mode==="timeout"){writeState=true;return;}
        if(mode==="redirect")return res.writeHead(302,{location:"http://example.invalid/"+rawFixture}).end();
        if(mode==="oversize")return res.writeHead(200,{"content-type":"application/json","content-length":String(2*1024*1024+1)}).end();
        if(mode==="invalid-json")return res.writeHead(201,{"content-type":"application/json"}).end("{broken");
        if(mode==="duplicate-json")return res.writeHead(201,{"content-type":"application/json"}).end(wireRaw);
        return json(res,receiptValue,receiptStatus);
      }
      assert.equal(req.method,"DELETE");assert.equal(body,"");
      if(mode==="lost"){writeState=false;req.socket.destroy();return;}
      return json(res,receiptValue,receiptStatus);
    })().catch(()=>{res.destroy();});
  });
  const base=await listen(server),a=sdk(base),fast=sdk(base,rawFixture,200);
  try{
    assert.deepEqual(await a.listRoomRepositories(roomId),[link]);
    for(const invalid of [
      {links:[{...link,roomId:"other_room"}]},
      {links:[{...link,verified:true}]},
      {links:[{...link,url:input.url}]},
      {links:[{...link,url:canonical+"?token="+rawFixture}]},
      {links:[{...link,url:"https://github.com/a/"+rawFixture.toLowerCase()}]},
      {links:[{...link,url:"https://github.com/a/"+localBearerFingerprint(rawFixture)}]},
      {links:[{...link,kind:"unknown"}]},
      {links:[{...link,createdAt:"2026-02-30T00:00:00.000Z"}]},
      {links:[{...link,linkId:"bad"}]},
      {links:[{...link,secret:rawFixture}]},
      {links:[{...link,command:"PRIVATE_COMMAND"}]},
      {links:[link,link]},
      {links:[link,{...link,linkId:randomUUID()}]},
      {links:Array.from({length:33},(_,i)=>({...link,linkId:randomUUID(),url:"https://github.com/synthetic-owner/repo"+i}))},
      {links:[link],private:rawFixture},{other:[]},
    ]){
      listValue=invalid;await assert.rejects(a.listRoomRepositories(roomId),exactError("response"));
    }
    mode="raw-list";
    for(const raw of ['{"links":[],"links":'+JSON.stringify([link])+'}',
      '{"links":[],"\\u006cinks":'+JSON.stringify([link])+'}',
      '{"links":['+JSON.stringify(link).slice(0,-1)+',"verified":false}]}',
      '{"links":'+ "[".repeat(9)+"0"+"]".repeat(9)+'}',
      " ".repeat(32*1024)+JSON.stringify({links:[link]})]){
      wireRaw=raw;await assert.rejects(a.listRoomRepositories(roomId),exactError("response"));
    }
    listValue={links:[link]};mode="list-wrong-status";await assert.rejects(a.listRoomRepositories(roomId),exactError("response"));
    mode="read-denied";await assert.rejects(a.listRoomRepositories(roomId),exactError("http",403));

    const unknownAdd={roomId,status:"unknown",link:null,created:null};
    const unknownRemove={roomId,linkId,status:"unknown",removed:null};
    for(const [name,receipt,status] of [
      ["wrong-id",{link:{...link,linkId:"invalid"},created:true},201],
      ["foreign",{link:{...link,roomId:"other_room"},created:true},201],
      ["wrong-url",{link:{...link,url:"https://github.com/other/other"},created:true},201],
      ["wrong-kind",{link:{...link,kind:"repo"},created:true},201],
      ["secret",{link:{...link,private:rawFixture},created:true},201],
      ["wrong-status",{link,created:true},200],
      ["wrong-replay",{link,created:false},201],
      ["accepted-only",{link,created:true},202],
      ["server-error",{private:rawFixture},503],
      ["request-timeout",{private:rawFixture},408],
      ["redirect",{},302],["oversize",{},200],["invalid-json",{},201],["duplicate-json",{},201],["lost",{},201],["timeout",{},201],
    ] as const){
      mode=name;receiptValue=receipt;receiptStatus=status;calls=[];
      wireRaw='{"link":'+JSON.stringify(link)+',"created":false,"created":true}';
      assert.deepEqual(await (name==="timeout"?fast:a).addRoomRepository(roomId,input),unknownAdd,name);
      assert.deepEqual(calls,["POST "+path],name);
    }
    assert.equal(writeState,true,"lost/timeout may have committed; no retry permitted");
    for(const status of [400,401,403,404,409,429]){
      mode="rejected";receiptStatus=status;receiptValue={private:rawFixture};calls=[];
      await assert.rejects(a.addRoomRepository(roomId,input),exactError("http",status));
      assert.deepEqual(calls,["POST "+path]);
    }
    receiptValue={link,created:true};receiptStatus=201;
    for(const [name,reply] of [["empty",{links:[]}],["changed",{links:[{...link,createdAt:"2026-12-29T11:00:00.000Z"}]}],
      ["replaced",{links:[{...link,linkId:randomUUID()}]}],["secret",{links:[{...link,private:rawFixture}]}],
      ["readback-denied",{links:[link]}]] as const){
      mode=name;afterWrite=reply;calls=[];
      assert.deepEqual(await a.addRoomRepository(roomId,input),unknownAdd,name);
      assert.deepEqual(calls,["POST "+path,"GET "+path]);
    }
    mode="readback-lost";dropReadback=true;calls=[];
    assert.deepEqual(await a.addRoomRepository(roomId,input),unknownAdd);
    assert.deepEqual(calls,["POST "+path,"GET "+path]);dropReadback=false;
    mode="success";afterWrite={links:[link]};calls=[];
    assert.deepEqual(addVerified(await a.addRoomRepository(roomId,input),true),link);
    assert.deepEqual(calls,["POST "+path,"GET "+path]);
    receiptValue={link,created:false};receiptStatus=200;
    assert.deepEqual(addVerified(await a.addRoomRepository(roomId,input),false),link);

    for(const [value,status] of [[{removed:true,linkId:randomUUID()},200],[{removed:true,linkId,private:rawFixture},200],
      [{removed:"true",linkId},200],[{removed:true,linkId},201],[{private:rawFixture},500]] as const){
      mode="remove-mismatch";receiptValue=value;receiptStatus=status;calls=[];
      assert.deepEqual(await a.removeRoomRepository(roomId,linkId),unknownRemove);
      assert.deepEqual(calls,["DELETE "+path+"/"+linkId]);
    }
    receiptValue={removed:true,linkId};receiptStatus=200;afterWrite={links:[link]};calls=[];
    assert.deepEqual(await a.removeRoomRepository(roomId,linkId),unknownRemove);
    assert.deepEqual(calls,["DELETE "+path+"/"+linkId,"GET "+path]);
    mode="lost";calls=[];
    assert.deepEqual(await a.removeRoomRepository(roomId,linkId),unknownRemove);
    assert.deepEqual(calls,["DELETE "+path+"/"+linkId]);assert.equal(writeState,false);
    mode="success";afterWrite={links:[]};calls=[];
    removeVerified(await a.removeRoomRepository(roomId,linkId),true);
    assert.deepEqual(calls,["DELETE "+path+"/"+linkId,"GET "+path]);
    receiptValue={removed:false,linkId};removeVerified(await a.removeRoomRepository(roomId,linkId),false);
    for(const body of bodies)assert.ok(!JSON.stringify(body).includes(rawFixture));
  }finally{await close(server);}
});
