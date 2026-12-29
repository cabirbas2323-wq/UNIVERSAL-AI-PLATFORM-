import assert from "node:assert/strict";
import test from "node:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync,rmSync } from "node:fs";
import { createServer,type IncomingMessage,type Server,type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { RoomRole,WorkspaceRole,SessionStatus } from "../platform/models.js";
import { parseStrictJson } from "../mcp-host/strict-json.js";
import { readHostBridgeConfig } from "../mcp-host/metadata.js";
import { LEGACY_MCP_VERSION,MAX_WIRE_LINE_BYTES,MAX_WIRE_LINES } from "../mcp-host/session.js";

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

test("strict JSON rejects duplicate decoded keys, excess nesting and invalid configuration without echo",()=>{
  assert.deepEqual(parseStrictJson('{"a":[{"b":true}]}'),{a:[{b:true}]});
  assert.throws(()=>parseStrictJson('{"a":1,"\\u0061":2}'));
  assert.throws(()=>parseStrictJson('{"a":{"b":1,"b":2}}'));
  assert.throws(()=>parseStrictJson("[".repeat(33)+"0"+"]".repeat(33)));
  for(const bad of [
    launchEnv(3000,"room_fixture",owner,ownerToken,{UAP_MCP_HOST_ENABLE:"0"}),
    launchEnv(3000,"room_fixture",owner,ownerToken,{UAP_MCP_HOST_PORT:"http://127.0.0.1:3000"}),
    launchEnv(3000,"../other",owner,ownerToken),
    launchEnv(3000,"room_fixture",owner,ownerToken.slice(0,-1)+"B"),
  ])assert.throws(()=>readHostBridgeConfig(bad),{message:"Invalid opt-in UAP MCP host configuration."});
});

test("actual UAP bearer stdio bridge exposes selected-room aggregate only; role and identity rechecked, optional adapter owner-only",async t=>{
  const temp=mkdtempSync(join(tmpdir(),"uap-mcp-host-"));
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.HOST="127.0.0.1";process.env.PORT="0";
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([[owner,ownerToken],[viewer,viewerToken],[outsider,outsiderToken],[editor,editorToken]]
    .map(([actorId,raw])=>({actorId,sha256:localBearerFingerprint(raw)})));
  process.env.UAP_WORKSPACE_ROOT=join(temp,"workspaces");
  const {app,store,mcpManager,acpManager,policy}=await import("../server.js");
  const workspace=store.createWorkspace("PRIVATE_WORKSPACE_FIXTURE",owner);
  const room=store.createRoom(workspace.workspaceId,owner,"PRIVATE_ROOM_FIXTURE");
  const another=store.createRoom(workspace.workspaceId,owner,"PRIVATE_OTHER_ROOM_FIXTURE");
  store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
  store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
  store.addWorkspaceMember(workspace.workspaceId,owner,editor,WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
  const session1=store.createAgentSession(room.roomId,owner,"codex","PRIVATE_OWNER_LABEL");
  const session2=store.createAgentSession(room.roomId,editor,"gemini","PRIVATE_EDITOR_LABEL");
  store.updateAgentSessionStatus(session2.sessionId,editor,SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(session2.sessionId,editor,SessionStatus.READY);
  store.createAgentSession(room.roomId,owner,"other_provider","PRIVATE_OTHER_PROVIDER_LABEL");
  store.createAgentSession(another.roomId,owner,"claude","PRIVATE_OTHER_ROOM_LABEL");
  const toolCall=t.mock.method(mcpManager,"callTool");
  const acpStart=t.mock.method(acpManager,"startSession");
  const requests:string[]=[];
  let gate:undefined|{path:string;skip:number;entered:()=>void;wait:Promise<void>};
  const listener=createServer((req,res)=>{
    requests.push((req.method||"")+" "+req.url);
    if(gate&&req.url===gate.path){
      if(gate.skip>0)gate.skip--;
      else{const active=gate;gate=undefined;active.entered();void active.wait.then(()=>{if(!res.destroyed)app(req,res);});return;}
    }
    app(req,res);
  });
  const port=await listen(listener);
  const clients:RpcFixture[]=[];
  const client=(actor:string,raw:string,selected=room.roomId,extra:NodeJS.ProcessEnv={})=>{
    const item=new RpcFixture(launchEnv(port,selected,actor,raw,extra));clients.push(item);return item;
  };
  const catalog="/api/rooms/"+room.roomId+"/mcp/catalog",sessions="/api/rooms/"+room.roomId+"/session-summaries";
  const normalPaths=["GET /api/identity","GET "+catalog,"GET "+sessions,"GET "+catalog,"GET /api/identity"];
  try{
    const fake=fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs",import.meta.url));
    const registered=await mcpManager.registerServer(room.roomId,owner,{name:"PRIVATE_MCP_NAME",command:process.execPath,args:[fake],envKeys:[]});
    const marks=[owner,viewer,editor,outsider,room.roomId,another.roomId,workspace.workspaceId,
      session1.sessionId,session2.sessionId,registered.serverId,"PRIVATE_","other_provider","fake-mcp-server.mjs"];

    const c=client(viewer,viewerToken);
    assert.equal((await c.request(100,"server/discover")).error?.code,-32601);
    const early=await c.call(101);assert.equal(early.error?.code,-32002);
    // Legacy version negotiation chooses its sole supported revision.
    const init=await c.request(1,"initialize",{protocolVersion:"2026-07-28",capabilities:{},
      clientInfo:{name:"legacy-synthetic-client",version:"1"}});
    assert.equal(init.result?.protocolVersion,LEGACY_MCP_VERSION);
    assert.deepEqual(init.result?.capabilities,{tools:{listChanged:false}});
    assert.equal((await c.request(102,"tools/list")).error?.code,-32002);
    c.notify("notifications/initialized");
    const listed=await c.request(2,"tools/list");
    assert.deepEqual(listed.result?.tools.map((x:any)=>x.name),["uap_room_status"]);
    assert.equal(listed.result?.tools[0].inputSchema.additionalProperties,false);
    assert.deepEqual(requests,[]);
    for(const [id,args] of [[3,{roomId:another.roomId}],[4,{url:"https://example.invalid"}],[5,{command:"PRIVATE_CMD"}]] as const)
      assert.equal((await c.call(id,"uap_room_status",args)).error?.code,-32602);
    assert.equal((await c.call(6,"uap_environment_adapter_status")).error?.code,-32602);
    assert.equal((await c.request(7,"tools/list",{cursor:"not-a-cursor"})).error?.code,-32602);
    assert.equal((await c.request(8,"resources/list")).error?.code,-32601);
    await c.request(9,"ping");c.send({jsonrpc:"2.0",id:9,method:"tools/call",params:{name:"uap_room_status"}});
    assert.equal((await c.read(null)).error?.code,-32600);
    c.raw('{"jsonrpc":"2.0","id":10,"method":"ping","method":"tools/call","params":{"name":"uap_room_status"}}\n');
    assert.equal((await c.read(null)).error?.code,-32700);
    assert.deepEqual(requests,[]);
    const before=requests.length;
    const value=metadata(await c.call(11));
    assert.deepEqual(value,{
      source:"local_registry_metadata",scope:"configured_room",role:"viewer",
      sessions:{total:3,ownedBySelf:0,byState:{created:2,connecting:0,ready:1,busy:0,failed:0,stopped:0},
        byProvider:{codex:1,claude:0,gemini:1,other:1}},
      connectedMcpServerCount:1,liveProviderHealth:"not_verified",
    });
    assert.deepEqual(requests.slice(before),normalPaths);
    c.noSecrets(marks);
    for(const item of [client(outsider,outsiderToken),client(owner,viewerToken),client(viewer,token()),client(viewer,viewerToken,another.roomId)]){
      await item.init();denied(await item.call(2),"unavailable");item.noSecrets(marks);
    }
    const vAdapter=client(viewer,viewerToken,room.roomId,{UAP_MCP_HOST_ADAPTER_ID:"chromium-cdp-browser"});
    await vAdapter.init();
    assert.equal((await vAdapter.request(2,"tools/list")).result?.tools.length,2);
    denied(await vAdapter.call(3,"uap_environment_adapter_status"),"unavailable");
    vAdapter.noSecrets(marks);
    const oAdapter=client(owner,ownerToken,room.roomId,{UAP_MCP_HOST_ADAPTER_ID:"chromium-cdp-browser"});
    await oAdapter.init();const a=metadata(await oAdapter.call(2,"uap_environment_adapter_status"));
    assert.equal(a.kind,"browser_structure");assert.equal(a.registered,true);assert.equal(a.availability,"not_probed");
    assert.ok(a.capabilities.includes("observe.accessibility-tree"));
    assert.ok(!Object.hasOwn(a,"adapterId"));oAdapter.noSecrets([...marks,"chromium-cdp-browser","Chromium Accessibility Observer"]);
    const ownerRoom=metadata(await oAdapter.call(3));
    assert.equal(ownerRoom.sessions.ownedBySelf,2);oAdapter.noSecrets(marks);

    // Hold the final exact room membership read of a real bridge call,
    // remove the viewer in the actual platform store, then deliver it.
    let entered!:()=>void,release!:()=>void;
    const entering=new Promise<void>(resolve=>entered=resolve),waiting=new Promise<void>(resolve=>release=resolve);
    gate={path:catalog,skip:1,entered,wait:waiting};
    const pending=c.call(12);
    try{
      await bounded(entering,"Final room authority gate");store.removeRoomMember(room.roomId,owner,viewer);
    }finally{release();}
    denied(await pending,"unavailable");
    c.noSecrets(marks);
    assert.equal(toolCall.mock.callCount(),0);
    assert.equal(acpStart.mock.callCount(),0);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId,owner),[]);
    for(const path of requests){
      assert.ok(path==="GET /api/identity"||path==="GET "+catalog||path==="GET "+sessions||
        path==="GET /api/rooms/"+another.roomId+"/mcp/catalog"||path==="GET /api/adapters",path);
    }
    for(const item of clients)assert.deepEqual(await item.stop(),[0,null]);
  }finally{
    await Promise.allSettled(clients.map(c=>c.stop()));
    await Promise.allSettled([mcpManager.stopAll(),acpManager.stopAll()]);
    await close(listener);rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});

test("actual stdio bridge fails closed on malformed/oversized/redirected or mismatched HTTP; timeout, cancellation, EOF and rate bounds",async()=>{
  const room="bridge_fixture_room",raw=token(),actor="bridge_fixture_actor";
  const catalog="/api/rooms/"+room+"/mcp/catalog",sessions="/api/rooms/"+room+"/session-summaries";
  const expected=["GET /api/identity","GET "+catalog,"GET "+sessions,"GET "+catalog,"GET /api/identity"];
  const requests:string[]=[];
  let behavior="good",heldEntered:(()=>void)|undefined,heldClosed:(()=>void)|undefined;
  const listener=createServer((req:IncomingMessage,res:ServerResponse)=>{
    assert.equal(req.headers.authorization,"Bearer "+raw);assert.equal(req.headers["x-actor-user-id"],undefined);
    assert.equal(req.method,"GET");requests.push(req.method+" "+req.url);
    if(req.url==="/api/identity")return json(res,{actorId:actor,mode:"local-bearer"});
    if(req.url===catalog)return json(res,{roomId:room,role:"viewer",servers:[]});
    assert.equal(req.url,sessions);
    if(behavior==="redirect")return res.writeHead(302,{location:"http://example.invalid/secret"}).end();
    if(behavior==="oversize")return res.writeHead(200,{"content-type":"application/json","content-length":String(512*1024+1)}).end(" ".repeat(512*1024+1));
    if(behavior==="invalid-utf8")return res.writeHead(200,{"content-type":"application/json"}).end(Buffer.from([0xff,0xfe]));
    if(behavior==="duplicate")return res.writeHead(200,{"content-type":"application/json"}).end('{"sessions":[],"sessions":[]}');
    if(behavior==="foreign")return json(res,{sessions:[{sessionId:"PRIVATE_FOREIGN_SESSION",roomId:"other_room",provider:"codex",status:"ready",ownedBySelf:false}]});
    if(behavior==="token-echo")return json(res,{sessions:[{sessionId:"fixture",roomId:room,provider:"codex",status:"ready",ownedBySelf:true,label:raw}]});
    if(behavior==="fingerprint-echo")return json(res,{sessions:[{sessionId:"fixture",roomId:room,provider:"codex",status:"ready",ownedBySelf:true,label:localBearerFingerprint(raw)}]});
    if(behavior==="hang"){
      res.once("close",()=>heldClosed?.());heldEntered?.();return;
    }
    return json(res,{sessions:[]});
  });
  const port=await listen(listener),clients:RpcFixture[]=[];
  const make=(extra:NodeJS.ProcessEnv={})=>{
    const item=new RpcFixture(launchEnv(port,room,actor,raw,{UAP_MCP_HOST_TIMEOUT_MS:"350",...extra}));clients.push(item);return item;
  };
  try{
    for(const extra of [{UAP_MCP_HOST_ENABLE:"0"},{UAP_MCP_HOST_PORT:"https://example.invalid"},
      {UAP_MCP_HOST_BEARER:raw.slice(0,-1)+"B"}]){
      const invalid=make(extra);
      assert.deepEqual(await invalid.done,[1,null]);assert.equal(invalid.stdout,"");invalid.noSecrets([raw,room,actor]);
    }
    assert.deepEqual(requests,[]);
    const c=make();await c.init();
    for(const [i,mode] of ["redirect","oversize","invalid-utf8","duplicate","foreign","token-echo","fingerprint-echo"].entries()){
      behavior=mode;const start:number=requests.length;denied(await c.call(i+2));
      assert.deepEqual(requests.slice(start),expected.slice(0,3),mode);
      c.noSecrets([raw,localBearerFingerprint(raw),"example.invalid","PRIVATE_FOREIGN_SESSION","other_room",room,actor]);
    }
    behavior="hang";
    let resolveClose!:()=>void;const closed=new Promise<void>(resolve=>resolveClose=resolve);heldClosed=resolveClose;
    const start:number=requests.length;
    denied(await c.call(10),"timeout");await bounded(closed,"Timed-out socket closure");assert.deepEqual(requests.slice(start),expected.slice(0,3));
    // A second call while a held request exists does not cause HTTP. Explicit
    // cancellation aborts the same socket and suppresses the late result.
    const cancelling=make({UAP_MCP_HOST_TIMEOUT_MS:"5000"});await cancelling.init();
    let entered!:()=>void,finished!:()=>void;
    const entering=new Promise<void>(resolve=>entered=resolve),finishedReq=new Promise<void>(resolve=>finished=resolve);
    heldEntered=entered;heldClosed=finished;
    cancelling.send({jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"uap_room_status",arguments:{}}});
    await bounded(entering,"Cancellation socket start");
    assert.equal((await cancelling.call(3)).error?.code,-32001);
    cancelling.notify("notifications/cancelled",{requestId:2,reason:"PRIVATE_CANCELLATION_REASON"});
    await bounded(finishedReq,"Cancellation socket closure");await delay(40);assert.ok(!cancelling.frames.some(frame=>frame.id===2));
    behavior="good";const valid=metadata(await cancelling.call(4));
    assert.equal(valid.sessions.total,0);
    cancelling.noSecrets([raw,"PRIVATE_CANCELLATION_REASON",room,actor]);
    // EOF while blocked closes the actual in-flight socket without returning a result.
    behavior="hang";const eof=make({UAP_MCP_HOST_TIMEOUT_MS:"5000"});await eof.init();
    let eofEnter!:()=>void,eofClose!:()=>void;
    const eofIn=new Promise<void>(resolve=>eofEnter=resolve),eofOut=new Promise<void>(resolve=>eofClose=resolve);
    heldEntered=eofEnter;heldClosed=eofClose;
    eof.send({jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"uap_room_status"}});
    await bounded(eofIn,"EOF socket start");assert.deepEqual(await eof.stop(),[0,null]);await bounded(eofOut,"EOF socket closure");
    assert.ok(!eof.frames.some(frame=>frame.id===2));eof.noSecrets([raw,room,actor]);
    behavior="good";
    const oversized=make();
    const n=requests.length;oversized.raw(Buffer.alloc(MAX_WIRE_LINE_BYTES+1,0x41));
    assert.equal((await oversized.read(null)).error?.code,-32600);
    assert.deepEqual(await oversized.done,[0,null]);assert.equal(requests.length,n);
    oversized.noSecrets([raw,room,actor]);
    const limited=make({UAP_MCP_HOST_TIMEOUT_MS:"5000"});await limited.init();
    const rateStart=requests.length;
    for(let i=2;i<22;i++)metadata(await limited.call(i));
    assert.equal((await limited.call(22)).error?.code,-32003);
    assert.equal(requests.length-rateStart,20*expected.length);
    limited.noSecrets([raw,room,actor]);
    // Request IDs and total input lines are separately finite even when
    // transport callers only ping/notify and never invoke any tool.
    const ids=make(),idBefore=requests.length;
    ids.raw(Array.from({length:513},(_,id)=>JSON.stringify({jsonrpc:"2.0",id,method:"ping"})+"\n").join(""));
    assert.equal((await ids.read(512)).error?.code,-32004);
    assert.deepEqual(await ids.done,[0,null]);assert.equal(requests.length,idBefore);
    ids.noSecrets([raw,room,actor]);
    const lines=make();
    lines.raw((JSON.stringify({jsonrpc:"2.0",method:"notifications/ignored"})+"\n").repeat(MAX_WIRE_LINES+1));
    assert.equal((await lines.read(null)).error?.code,-32004);
    assert.deepEqual(await lines.done,[0,null]);assert.equal(requests.length,idBefore);
    lines.noSecrets([raw,room,actor]);
  }finally{
    await Promise.allSettled(clients.map(c=>c.stop()));
    await close(listener);
  }
});
