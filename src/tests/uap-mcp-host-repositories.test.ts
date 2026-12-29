import assert from "node:assert/strict";
import test from "node:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync,rmSync } from "node:fs";
import { createServer,type IncomingMessage,type Server,type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { RoomRole,WorkspaceRole } from "../platform/models.js";
import { LEGACY_MCP_VERSION,MAX_WIRE_OUTPUT_BYTES } from "../mcp-host/session.js";

const token=()=>randomBytes(32).toString("base64url");
const owner="user_owner",viewer="bridge_fixture_viewer",outsider="bridge_fixture_outsider",editor="bridge_fixture_editor";
const ownerToken=token(),viewerToken=token(),outsiderToken=token(),editorToken=token();
const secrets=[ownerToken,viewerToken,outsiderToken,editorToken,
  ...[ownerToken,viewerToken,outsiderToken,editorToken].map(localBearerFingerprint)];
const root=fileURLToPath(new URL("../../",import.meta.url));
const compiled=process.env.UAP_MCP_HOST_TEST_COMPILED==="1";
const entry=compiled?[join(root,"dist/mcp-host/stdio.js")]:["--import","tsx",join(root,"src/mcp-host/stdio.ts")];
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function bounded<T>(work:Promise<T>,label:string,ms=7000):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(Error(label+" did not finish.")),ms);
  })]);}finally{clearTimeout(timer);}
}
type Frame={jsonrpc:string;id?:unknown;result?:Record<string,any>;error?:{code:number;message:string}};
function launchEnv(port:number,room:string,actor:string,bearer:string,extra:NodeJS.ProcessEnv={}):NodeJS.ProcessEnv{
  return {PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,SystemRoot:process.env.SystemRoot,
    TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,
    UAP_MCP_HOST_ENABLE:"1",UAP_MCP_HOST_PORT:String(port),UAP_MCP_HOST_ACTOR_ID:actor,
    UAP_MCP_HOST_ROOM_ID:room,UAP_MCP_HOST_BEARER:bearer,UAP_MCP_HOST_TIMEOUT_MS:"5000",...extra};
}
class RpcFixture{
  readonly child:ChildProcessWithoutNullStreams;
  readonly done:Promise<[number|null,NodeJS.Signals|null]>;
  stdout="";stderr="";frames:Frame[]=[];parseError=false;
  constructor(env:NodeJS.ProcessEnv,args=entry){
    this.child=spawn(process.execPath,args,{cwd:root,env,stdio:["pipe","pipe","pipe"],shell:false});
    this.child.stdin.on("error",()=>{});
    this.done=once(this.child,"exit") as Promise<[number|null,NodeJS.Signals|null]>;
    this.child.stderr.on("data",data=>{this.stderr+=String(data);});
    this.child.stdout.on("data",data=>{this.stdout+=String(data);});
    const line=createInterface({input:this.child.stdout,crlfDelay:Infinity});
    line.on("line",message=>{
      try{const value=JSON.parse(message);assert.equal(value.jsonrpc,"2.0");this.frames.push(value);}
      catch{this.parseError=true;}
    });
  }
  send(value:unknown){this.child.stdin.write(JSON.stringify(value)+"\n");}
  raw(value:Buffer|string){this.child.stdin.write(value);}
  notify(method:string,params?:object){this.send({jsonrpc:"2.0",method,...(params?{params}:{})});}
  async read(id:unknown,timeout=7000):Promise<Frame>{
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      assert.equal(this.parseError,false,"stdout contained a non-JSON-RPC line");
      const index=this.frames.findIndex(frame=>frame.id===id);
      if(index>=0)return this.frames.splice(index,1)[0];
      if(this.child.exitCode!==null||this.child.signalCode!==null)break;
      await delay(10);
    }
    throw Error("Expected stdio response did not arrive.");
  }
  async request(id:number,method:string,params?:object):Promise<Frame>{
    this.send({jsonrpc:"2.0",id,method,...(params?{params}:{})});return this.read(id);
  }
  async init(){
    const result=await this.request(1,"initialize",{protocolVersion:LEGACY_MCP_VERSION,capabilities:{},
      clientInfo:{name:"synthetic-client",version:"1"}});
    assert.equal(result.result?.protocolVersion,LEGACY_MCP_VERSION);
    this.notify("notifications/initialized");
  }
  async call(id:number,name="uap_room_status",args:object={}){
    return this.request(id,"tools/call",{name,arguments:args});
  }
  async stop():Promise<[number|null,NodeJS.Signals|null]>{
    if(this.child.exitCode===null&&this.child.signalCode===null)this.child.stdin.end();
    const timer=setTimeout(()=>{this.child.kill("SIGKILL");},6000);
    try{return await this.done;}finally{clearTimeout(timer);}
  }
  noSecrets(extra:string[]=[]){
    assert.equal(this.parseError,false);
    for(const mark of [...secrets,...extra])assert.ok(!(this.stdout+this.stderr).includes(mark),"private fixture marker leaked");
  }
}
async function listen(server:Server):Promise<number>{
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");return address.port;
}
async function close(server:Server):Promise<void>{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
}
const json=(res:ServerResponse,value:unknown,status=200)=>res.writeHead(status,{"content-type":"application/json","cache-control":"no-store"}).end(JSON.stringify(value));
const metadata=(response:Frame)=>{
  assert.equal(response.result?.isError,false);
  const structured=response.result?.structuredContent;
  assert.equal(response.result?.content?.[0]?.type,"text");
  assert.deepEqual(JSON.parse(response.result?.content?.[0]?.text),structured);
  return structured;
};
const denied=(response:Frame,reason?:string)=>{
  assert.equal(response.result?.isError,true);
  assert.equal(typeof response.result?.structuredContent?.message,"string");
  if(reason)assert.equal(response.result?.structuredContent?.error,reason);
  assert.ok(!Object.hasOwn(response.result?.structuredContent??{},"sessions"));
};

const tool="uap_room_repository_links";
const opted={UAP_MCP_HOST_REPOSITORIES:"1"};
const repoUrl="https://github.com/synthetic-owner/example";
const hiddenUrl="https://github.com/synthetic-owner/other-room-private";
const resultProjection=(links:unknown[],total=links.length,truncated=false)=>({
 source:"local_room_shared_metadata",scope:"configured_room",total,returned:links.length,
 truncated,links,repositoryAccess:"not_verified",
});
const projected=(url=repoUrl,kind="repo")=>({url,kind,verified:false});

test("real UAP MCP room repository stdio opt-in, actual current membership and removal recheck",async()=>{
 const temp=mkdtempSync(join(tmpdir(),"uap-mcp-repository-"));
 process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.HOST="127.0.0.1";process.env.PORT="0";
 delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
 process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([[owner,ownerToken],[viewer,viewerToken],[outsider,outsiderToken],[editor,editorToken]]
  .map(([actorId,raw])=>({actorId,sha256:localBearerFingerprint(raw)})));
 process.env.UAP_WORKSPACE_ROOT=join(temp,"workspaces");
 const {app,store,mcpManager,acpManager}=await import("../server.js");
 const ws=store.createWorkspace("PRIVATE_MCP_REPO_WS",owner);
 const room=store.createRoom(ws.workspaceId,owner,"PRIVATE_MCP_REPO_ROOM"),other=store.createRoom(ws.workspaceId,owner,"PRIVATE_MCP_REPO_OTHER");
 store.addWorkspaceMember(ws.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
 store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
 store.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);
 store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
 const link=store.addRoomRepository(room.roomId,owner,{url:repoUrl,kind:"repo"}).link;
 const hidden=store.addRoomRepository(other.roomId,owner,{url:hiddenUrl,kind:"fork"}).link;
 const catalog="/api/rooms/"+room.roomId+"/mcp/catalog",repos="/api/rooms/"+room.roomId+"/repositories";
 const expected=["GET /api/identity","GET "+catalog,"GET "+repos,"GET "+catalog,"GET /api/identity","GET "+repos];
 const requests:string[]=[];
 let gate:undefined|{skip:number;enter:()=>void;wait:Promise<void>};
 const listener=createServer((req,res)=>{
  requests.push(req.method+" "+req.url);
  if(gate&&req.url===repos){
   if(gate.skip>0)gate.skip--;
   else {const held=gate;gate=undefined;held.enter();void held.wait.then(()=>{if(!res.destroyed)app(req,res);});return;}
  }
  app(req,res);
 });
 const port=await listen(listener),clients:RpcFixture[]=[];
 const make=(actor=viewer,raw=viewerToken,selected=room.roomId,extra:NodeJS.ProcessEnv=opted)=>{
  const c=new RpcFixture(launchEnv(port,selected,actor,raw,extra));clients.push(c);return c;
 };
 const marks=[...secrets,owner,viewer,editor,outsider,room.roomId,other.roomId,ws.workspaceId,link.linkId,hidden.linkId,link.createdAt,hidden.createdAt,"PRIVATE_MCP_REPO",hiddenUrl];
 try{
  for(const value of ["0","true","01","1 ",""]){const c=make(viewer,viewerToken,room.roomId,{UAP_MCP_HOST_REPOSITORIES:value});
   assert.deepEqual(await c.done,[1,null]);assert.equal(c.stdout,"");c.noSecrets(marks);}
  const disabled=make(viewer,viewerToken,room.roomId,{});await disabled.init();
  assert.deepEqual((await disabled.request(2,"tools/list")).result?.tools.map((x:any)=>x.name),["uap_room_status"]);
  assert.equal((await disabled.call(3,tool)).error?.code,-32602);assert.equal(requests.length,0);
  const allowed=make();await allowed.init();
  assert.deepEqual((await allowed.request(2,"tools/list")).result?.tools.map((x:any)=>x.name),["uap_room_status",tool]);
  for(const [id,args] of [[3,{roomId:other.roomId}],[4,{url:hiddenUrl}],[5,{cursor:"1"}]] as const)
   assert.equal((await allowed.call(id,tool,args)).error?.code,-32602);
  assert.equal(requests.length,0);
  assert.deepEqual(metadata(await allowed.call(6,tool)),resultProjection([projected()]));assert.deepEqual(requests,expected);
  allowed.noSecrets(marks);
  for(const c of [make(outsider,outsiderToken),make(viewer,viewerToken,other.roomId),make(owner,viewerToken)]){
   await c.init();const start:number=requests.length;denied(await c.call(2,tool),"unavailable");
   assert.ok(!requests.slice(start).some(x=>x.endsWith("/repositories")));c.noSecrets([...marks,repoUrl]);
  }
  // Hold the second exact catalog read, change actual platform room membership,
  // and verify that neither old record nor stale authority reaches stdio.
  const revoke=make();await revoke.init();
  let entered!:()=>void,release!:()=>void;
  const entering=new Promise<void>(r=>entered=r),waiting=new Promise<void>(r=>release=r);
  gate={skip:1,enter:entered,wait:waiting};
  const pending=revoke.call(2,tool);
  try{await bounded(entering,"final repository authority read");store.removeRoomMember(room.roomId,owner,viewer);}finally{release();}
  denied(await pending,"unavailable");revoke.noSecrets([...marks,repoUrl]);
  store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
  const removed=make();await removed.init();
  let entered2!:()=>void,release2!:()=>void;
  const entering2=new Promise<void>(r=>entered2=r),waiting2=new Promise<void>(r=>release2=r);
  gate={skip:1,enter:entered2,wait:waiting2};
  const pending2=removed.call(2,tool);
  try{await bounded(entering2,"final repository metadata read");store.removeRoomRepository(room.roomId,owner,link.linkId);}finally{release2();}
  denied(await pending2,"scope_changed");removed.noSecrets([...marks,repoUrl]);
  assert.deepEqual(metadata(await removed.call(3,tool)),resultProjection([]));
  assert.deepEqual(store.listRoomRepositories(other.roomId,owner),[hidden]);
  for(const path of requests)assert.ok(/^GET \/api\/(identity|rooms\/[A-Za-z0-9_.:-]+\/(mcp\/catalog|repositories))$/.test(path),path);
 }finally{
  await Promise.allSettled(clients.map(c=>c.stop()));
  await Promise.allSettled([mcpManager.stopAll(),acpManager.stopAll()]);
  await close(listener);rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});

test("actual opt-in MCP stdio rejects malformed/foreign/credential records; bounded deterministic whole-link projection",async()=>{
 const room="fixture_repo_room",actor="fixture_repo_actor",raw=token();
 const catalog="/api/rooms/"+room+"/mcp/catalog",repos="/api/rooms/"+room+"/repositories";
 const expected=["GET /api/identity","GET "+catalog,"GET "+repos,"GET "+catalog,"GET /api/identity","GET "+repos];
 const date="2026-12-29T00:00:00.000Z";
 const record={linkId:randomUUID(),roomId:room,url:repoUrl,kind:"repo",createdAt:date,verified:false};
 let mode="good",reads=0;const requests:string[]=[];
 const maximum=Array.from({length:32},(_,i)=>({...record,linkId:randomUUID(),url:"https://github.com/"+"a".repeat(39)+"/"+"b".repeat(97)+String(i).padStart(3,"0")}));
 const listener=createServer((req,res)=>{
  requests.push(req.method+" "+req.url);assert.equal(req.method,"GET");assert.equal(req.headers.authorization,"Bearer "+raw);
  if(req.url==="/api/identity")return json(res,{actorId:actor,mode:"local-bearer"});
  if(req.url===catalog)return json(res,{roomId:room,role:"viewer",servers:[]});
  assert.equal(req.url,repos);reads++;
  switch(mode){
   case "foreign":return json(res,{links:[{...record,roomId:"PRIVATE_FOREIGN_ROOM",url:hiddenUrl}]});
   case "credential":return json(res,{links:[{...record,url:"https://"+raw+"@github.com/a/b"}]});
   case "token-lower":return json(res,{links:[{...record,url:"https://github.com/a/"+raw.toLowerCase()}]});
   case "fingerprint":return json(res,{links:[{...record,url:"https://github.com/a/"+localBearerFingerprint(raw)}]});
   case "unknown-field":return json(res,{links:[{...record,secret:"PRIVATE_EXTRA_FIELD"}]});
   case "verified":return json(res,{links:[{...record,verified:true}]});
   case "type":return json(res,{links:[{...record,kind:"private_kind"}]});
   case "noncanonical":return json(res,{links:[{...record,url:"https://github.com/Upper/Case"}]});
   case "bad-time":return json(res,{links:[{...record,createdAt:"PRIVATE_BAD_DATE"}]});
   case "duplicate":return json(res,{links:[record,{...record,linkId:randomUUID()}]});
   case "overquota":return json(res,{links:[...maximum,{...record,linkId:randomUUID()}]});
   case "envelope":return json(res,{links:[],roomId:room});
   case "redirect":return res.writeHead(302,{location:"https://example.invalid/PRIVATE_REDIRECT"}).end();
   case "large":return json(res,{links:reads%2?maximum:[...maximum].reverse()});
   case "stale":return json(res,{links:reads%2?[record]:[]});
   default:return json(res,{links:[record]});
  }
 });
 const port=await listen(listener),c=new RpcFixture(launchEnv(port,room,actor,raw,opted));
 const marks=[raw,raw.toLowerCase(),localBearerFingerprint(raw),record.linkId,room,actor,date,repoUrl,hiddenUrl,"PRIVATE_","private_kind","example.invalid"];
 try{
  await c.init();
  const deniedModes=["foreign","credential","token-lower","fingerprint","unknown-field","verified","type","noncanonical","bad-time","duplicate","overquota","envelope","redirect"];
  for(const [i,next] of deniedModes.entries()){
   mode=next;const start:number=requests.length;denied(await c.call(i+2,tool));
   assert.deepEqual(requests.slice(start),expected.slice(0,3));c.noSecrets(marks);
  }
  mode="stale";reads=0;denied(await c.call(15,tool),"scope_changed");c.noSecrets(marks);
  mode="large";reads=0;const start:number=requests.length;
  const response=await c.call(16,tool),value=metadata(response);
  assert.equal(value.total,32);assert.equal(value.truncated,true);assert.ok(value.returned>0&&value.returned<32);
  assert.equal(value.returned,value.links.length);
  assert.deepEqual(value.links,[...maximum].sort((a,b)=>a.linkId.localeCompare(b.linkId)).slice(0,value.returned).map(row=>projected(row.url)));
  assert.ok(Buffer.byteLength(JSON.stringify(response)+"\n")<=MAX_WIRE_OUTPUT_BYTES);
  assert.deepEqual(requests.slice(start),expected);
  c.noSecrets([...marks,...maximum.map(row=>row.linkId)]);
  mode="good";assert.deepEqual(metadata(await c.call(17,tool)),resultProjection([projected()]));
  assert.deepEqual(await c.stop(),[0,null]);
 }finally{await c.stop();await close(listener);}
});
