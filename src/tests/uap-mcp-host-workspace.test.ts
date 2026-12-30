import assert from "node:assert/strict";
import test from "node:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { listRoomTemplates } from "../platform/room-templates.js";
import { LEGACY_MCP_VERSION } from "../mcp-host/session.js";
import { readHostBridgeConfig, parseHostTemplateSelector } from "../mcp-host/metadata.js";
import { McpPlatformManager } from "../adapters/mcp-stdio.js";

const root=fileURLToPath(new URL("../../",import.meta.url));
const compiled=process.env.UAP_MCP_HOST_TEST_COMPILED==="1";
const entry=compiled?[join(root,"dist/mcp-host/stdio.js")]:["--import",import.meta.resolve("tsx"),join(root,"src/mcp-host/stdio.ts")];
const token=()=>randomBytes(32).toString("base64url");
const owner="user_owner",viewer="workspace_fixture_viewer",outsider="workspace_fixture_outsider";
const ownerToken=token(),viewerToken=token(),outsiderToken=token();
const credentials=[ownerToken,viewerToken,outsiderToken];
function hostEnv(port:number,room:string,actor=viewer,bearer=viewerToken,extra:NodeJS.ProcessEnv={}):NodeJS.ProcessEnv{
  return {PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,SystemRoot:process.env.SystemRoot,
    TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,
    UAP_MCP_HOST_ENABLE:"1",UAP_MCP_HOST_PORT:String(port),UAP_MCP_HOST_ACTOR_ID:actor,
    UAP_MCP_HOST_ROOM_ID:room,UAP_MCP_HOST_BEARER:bearer,UAP_MCP_HOST_TIMEOUT_MS:"5000",...extra};
}
type Frame={jsonrpc:string;id?:unknown;result?:Record<string,any>;error?:{code:number;message:string}};
const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function bounded<T>(promise:Promise<T>):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([promise,new Promise<never>((_,r)=>{timer=setTimeout(()=>r(Error("Fixture gate timed out.")),7000);})]);}
  finally{clearTimeout(timer);}
}
class Rpc {
  readonly child:ChildProcessWithoutNullStreams;
  readonly done:Promise<[number|null,NodeJS.Signals|null]>;
  readonly frames:Frame[]=[];
  stdout="";stderr="";parseError=false;
  constructor(env:NodeJS.ProcessEnv){
    this.child=spawn(process.execPath,entry,{cwd:root,env,stdio:["pipe","pipe","pipe"],shell:false});
    this.child.stdin.on("error",()=>{});
    this.done=once(this.child,"exit") as Promise<[number|null,NodeJS.Signals|null]>;
    this.child.stderr.on("data",d=>this.stderr+=String(d));this.child.stdout.on("data",d=>this.stdout+=String(d));
    createInterface({input:this.child.stdout,crlfDelay:Infinity}).on("line",line=>{
      try{const v=JSON.parse(line);assert.equal(v.jsonrpc,"2.0");this.frames.push(v);}catch{this.parseError=true;}
    });
  }
  send(value:unknown){this.child.stdin.write(JSON.stringify(value)+"\n");}
  async read(id:unknown):Promise<Frame>{
    const until=Date.now()+8000;
    while(Date.now()<until){
      assert.equal(this.parseError,false);
      const i=this.frames.findIndex(f=>f.id===id);if(i>=0)return this.frames.splice(i,1)[0];
      if(this.child.exitCode!==null||this.child.signalCode!==null)break;
      await delay(10);
    }
    throw Error("Expected isolated stdio response missing.");
  }
  async request(id:number,method:string,params?:object){this.send({jsonrpc:"2.0",id,method,...(params?{params}:{})});return this.read(id);}
  async init(){
    const r=await this.request(1,"initialize",{protocolVersion:LEGACY_MCP_VERSION,capabilities:{},clientInfo:{name:"workspace-fixture-client",version:"1"}});
    assert.equal(r.result?.protocolVersion,LEGACY_MCP_VERSION);
    this.send({jsonrpc:"2.0",method:"notifications/initialized"});
  }
  async call(id:number,name="uap_room_template_catalog",args:object={}){return this.request(id,"tools/call",{name,arguments:args});}
  async stop(){
    if(this.child.exitCode===null&&this.child.signalCode===null)this.child.stdin.end();
    const timeout=setTimeout(()=>this.child.kill("SIGKILL"),6000);
    try{return await this.done;}finally{clearTimeout(timeout);}
  }
  verifyNoSecrets(marks:string[]=[]){
    assert.equal(this.parseError,false);
    const output=(this.stdout+this.stderr).toLowerCase();
    for(const marker of [...credentials,...credentials.map(localBearerFingerprint),...marks])assert.ok(!output.includes(marker.toLowerCase()),"Private fixture marker leaked.");
  }
}
const json=(res:ServerResponse,data:unknown,status=200)=>res.writeHead(status,{"content-type":"application/json","cache-control":"no-store"}).end(JSON.stringify(data));
async function listen(server:Server){
  server.listen(0,"127.0.0.1");await once(server,"listening");const a=server.address();assert.ok(a&&typeof a!=="string");return a.port;
}
async function close(server:Server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
const summary=()=>({
  source:"built_in_room_template_catalog",scope:"configured_workspace_room",
  total:listRoomTemplates().length,templates:listRoomTemplates().map(t=>({templateId:t.templateId,version:t.version,name:t.name,roomCount:t.rooms.length,requiredResourceCount:t.requiredResources.length})),
  agentSessionsCreated:false,resourcesBound:false,permissionsGranted:false,workspaceRole:"viewer",roomRole:"viewer",
});
const detailSelector={templateId:"game-development",version:1};
const detailSummary=(templateId:string,version:number)=>{
  const selected=listRoomTemplates().find(t=>t.templateId===templateId&&t.version===version);assert.ok(selected);
  return {source:"built_in_room_template_detail",scope:"configured_workspace_room",
    templateId:selected.templateId,version:selected.version,name:selected.name,
    requiredResourceTypes:[...selected.requiredResources],
    rooms:selected.rooms.map(r=>({key:r.key,name:r.name,recommendedAgentRole:r.recommendedAgentRole,capabilityHints:[...r.capabilityHints]})),
    capabilityHintsOnly:true,agentSessionsCreated:false,resourcesBound:false,permissionsGranted:false,
    workspaceRole:"viewer",roomRole:"viewer"};
};
function success(r:Frame){
  assert.equal(r.result?.isError,false);
  assert.equal(r.result?.content?.[0]?.type,"text");
  assert.deepEqual(JSON.parse(r.result?.content?.[0]?.text),r.result?.structuredContent);
  return r.result?.structuredContent;
}
function denied(r:Frame,reason?:string){
  assert.equal(r.result?.isError,true);
  if(reason)assert.equal(r.result?.structuredContent?.error,reason);
  assert.deepEqual(Object.keys(r.result?.structuredContent??{}).sort(),["error","message"]);
}

test("workspace scope and template catalog are explicitly opt-in; invalid IDs, combinations and credential aliases rejected",()=>{
  const base=hostEnv(3000,"fixture-room");
  assert.equal(readHostBridgeConfig(base).workspace,undefined);
  assert.equal(readHostBridgeConfig({...base,UAP_MCP_HOST_WORKSPACE_ID:"fixture-workspace"}).templates,undefined);
  assert.equal(readHostBridgeConfig({...base,UAP_MCP_HOST_WORKSPACE_ID:"fixture-workspace",UAP_MCP_HOST_TEMPLATES:"1"}).templates,true);
  for(const extra of [
    {UAP_MCP_HOST_TEMPLATES:"1"},{UAP_MCP_HOST_WORKSPACE_ID:""},{UAP_MCP_HOST_WORKSPACE_ID:"../fixture"},
    {UAP_MCP_HOST_WORKSPACE_ID:"https://outside.invalid"},{UAP_MCP_HOST_WORKSPACE_ID:viewerToken.toUpperCase()},
    {UAP_MCP_HOST_WORKSPACE_ID:localBearerFingerprint(viewerToken).toUpperCase()},
    ...["0","true","01","1 ",""].map(UAP_MCP_HOST_TEMPLATES=>({UAP_MCP_HOST_WORKSPACE_ID:"fixture-workspace",UAP_MCP_HOST_TEMPLATES})),
  ])assert.throws(()=>readHostBridgeConfig({...base,...extra}),{message:"Invalid opt-in UAP MCP host configuration."});
});

test("template selector is a detached exact known built-in ID/version; getters, foreign fields and unsupported versions fail",()=>{
  const input={...detailSelector},selected=parseHostTemplateSelector(input);
  assert.deepEqual(selected,detailSelector);assert.ok(Object.isFrozen(selected));
  input.version=2;input.templateId="research";assert.deepEqual(selected,detailSelector);
  let accesses=0;
  const accessor=Object.defineProperty({version:1},"templateId",{get(){accesses++;return detailSelector.templateId;}});
  for(const invalid of [null,[],{},detailSelector.templateId,{templateId:detailSelector.templateId},
    {...detailSelector,roomId:"foreign"},{...detailSelector,version:"1"},{...detailSelector,version:2},
    {...detailSelector,version:1.5},{...detailSelector,version:0},{...detailSelector,version:Number.MAX_SAFE_INTEGER+1},
    {...detailSelector,templateId:"../game-development"},{...detailSelector,templateId:"GAME-DEVELOPMENT"},
    {...detailSelector,templateId:"unknown-built-in"},accessor,Object.create(detailSelector),{...detailSelector,[Symbol()]:true}])
    assert.equal(parseHostTemplateSelector(invalid),undefined);
  assert.equal(accesses,0);
});
test("actual scoped UAP HTTP and MCP stdio process: catalog, current roles, fixed empty args, existing client, revoke/remap/mismatch and no secret or user titles",async t=>{
  const temp=mkdtempSync(join(tmpdir(),"uap-workspace-host-"));
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.HOST="127.0.0.1";process.env.PORT="0";
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([[owner,ownerToken],[viewer,viewerToken],[outsider,outsiderToken]].map(([actorId,raw])=>({actorId,sha256:localBearerFingerprint(raw)})));
  process.env.UAP_WORKSPACE_ROOT=join(temp,"server");
  const {app,store,acpManager,mcpManager}=await import("../server.js");
  const workspace=store.createWorkspace("PRIVATE_WORKSPACE_NAME",owner),foreign=store.createWorkspace("PRIVATE_OTHER_WORKSPACE_NAME",owner);
  const room=store.createRoom(workspace.workspaceId,owner,"PRIVATE_ROOM_NAME");
  const other=store.createRoom(workspace.workspaceId,owner,"PRIVATE_OTHER_ROOM_NAME");
  const foreignRoom=store.createRoom(foreign.workspaceId,owner,"PRIVATE_FOREIGN_ROOM_NAME");
  for(const ws of [workspace,foreign])store.addWorkspaceMember(ws.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
  for(const r of [room,other,foreignRoom])store.addRoomMember(r.roomId,owner,viewer,RoomRole.VIEWER);
  const session=store.createAgentSession(room.roomId,owner,"codex","PRIVATE_SESSION_LABEL");
  const marks=[owner,viewer,outsider,workspace.workspaceId,foreign.workspaceId,room.roomId,other.roomId,foreignRoom.roomId,session.sessionId,"PRIVATE_"];
  const providerStart=t.mock.method(acpManager,"startSession"),autoMcp=t.mock.method(mcpManager,"registerServer");
  const requests:string[]=[];
  const others=new Set(["/api/identity","/api/workspaces","/api/room-templates",
    "/api/workspaces/"+workspace.workspaceId+"/rooms","/api/workspaces/"+foreign.workspaceId+"/rooms",
    "/api/rooms/"+room.roomId+"/mcp/catalog","/api/rooms/"+room.roomId+"/session-summaries","/api/rooms/"+room.roomId+"/repositories"]);
  const workspaceRooms="/api/workspaces/"+workspace.workspaceId+"/rooms",catalog="/api/rooms/"+room.roomId+"/mcp/catalog",sessions="/api/rooms/"+room.roomId+"/session-summaries",repositories="/api/rooms/"+room.roomId+"/repositories";
  let gate:undefined|{path:string;skip:number;entered:()=>void;wait:Promise<void>;closed?:()=>void};
  let corruptTemplate:string|undefined,corruptScope:string|undefined,remapFinalIdentity=false,identityCount=0;
  const listener=createServer((req:IncomingMessage,res:ServerResponse)=>{
    const path=req.url??"";
    requests.push((req.method??"")+" "+path);
    assert.ok(others.has(path));
    assert.equal(req.method,"GET");assert.equal(req.headers["x-actor-user-id"],undefined);
    if(path==="/api/identity"&&remapFinalIdentity&&++identityCount===2)return json(res,{actorId:owner,mode:"local-bearer"});
    if(path===workspaceRooms&&corruptScope==="foreign-row")
      return json(res,{rooms:[{...room,workspaceId:foreign.workspaceId,selfRole:"viewer"}]});
    if(path===catalog&&corruptScope==="role-mismatch")
      return json(res,{roomId:room.roomId,role:"editor",servers:[]});
    if(path==="/api/room-templates"&&corruptTemplate){
      const rows=listRoomTemplates();
      if(corruptTemplate==="tamper")rows[0]={...rows[0],name:"PRIVATE_TAMPERED_LABEL"};
      else if(corruptTemplate==="instruction")rows[0]={...rows[0],description:"PRIVATE_INSTRUCTIONS"};
      else if(corruptTemplate==="duplicate")rows.push(rows[0]);
      else if(corruptTemplate==="secret")rows[0]={...rows[0],name:viewerToken.toUpperCase()};
      return json(res,{templates:rows});
    }
    if(gate&&path===gate.path){
      if(gate.skip>0)gate.skip--;
      else{const active=gate;gate=undefined;if(active.closed)res.once("close",active.closed);active.entered();void active.wait.then(()=>{if(!res.destroyed)app(req,res);});return;}
    }
    app(req,res);
  });
  const port=await listen(listener),clients:Rpc[]=[];
  const wsOpt={UAP_MCP_HOST_WORKSPACE_ID:workspace.workspaceId},opted={...wsOpt,UAP_MCP_HOST_TEMPLATES:"1"};
  function make(extra:NodeJS.ProcessEnv=opted,actor=viewer,raw=viewerToken){const r=new Rpc(hostEnv(port,room.roomId,actor,raw,extra));clients.push(r);return r;}
  const manager=new McpPlatformManager(store,{workspaceRoot:join(temp,"explicit-test-client")});
  try{
    const invalid=new Rpc(hostEnv(port,room.roomId,viewer,viewerToken,{UAP_MCP_HOST_TEMPLATES:"1"}));
    try{assert.deepEqual(await invalid.stop(),[1,null]);invalid.verifyNoSecrets(marks);assert.equal(requests.length,0);}
    finally{await invalid.stop();}
    const legacy=make({});await legacy.init();
    assert.deepEqual((await legacy.request(2,"tools/list")).result?.tools.map((x:any)=>x.name),["uap_room_status"]);
    assert.equal((await legacy.call(3)).error?.code,-32602);
    assert.equal((await legacy.call(4,"uap_room_template_detail",detailSelector)).error?.code,-32602);
    const scopeOnly=make(wsOpt);await scopeOnly.init();
    assert.deepEqual((await scopeOnly.request(2,"tools/list")).result?.tools.map((x:any)=>x.name),["uap_room_status"]);
    assert.equal((await scopeOnly.call(3)).error?.code,-32602);
    assert.equal((await scopeOnly.call(31,"uap_room_template_detail",detailSelector)).error?.code,-32602);
    const c=make();await c.init();
    const tools=(await c.request(2,"tools/list")).result?.tools;
    assert.deepEqual(tools.map((x:any)=>x.name),["uap_room_status","uap_room_template_catalog","uap_room_template_detail"]);
    assert.deepEqual(tools[1].inputSchema,{type:"object",properties:{},additionalProperties:false});
    assert.equal(tools[1].annotations.readOnlyHint,true);
    assert.deepEqual(tools[2].inputSchema.required,["templateId","version"]);
    assert.equal(tools[2].inputSchema.additionalProperties,false);assert.equal(tools[2].annotations.readOnlyHint,true);
    const before=requests.length;
    for(const [id,args] of [[3,{workspaceId:foreign.workspaceId}],[4,{roomId:foreignRoom.roomId}],[5,{actorId:owner}],[6,{templateId:"anything"}],[7,{url:"https://outside.invalid"}]] as const)
      assert.equal((await c.call(id,"uap_room_template_catalog",args)).error?.code,-32602);
    assert.equal(requests.length,before,"invalid arguments never contact loopback");
    const scopedReads=["GET /api/identity","GET /api/workspaces","GET "+workspaceRooms,"GET "+catalog];
    const lastReads=["GET /api/workspaces","GET "+workspaceRooms,"GET "+catalog,"GET /api/identity"];
    const value=success(await c.call(8));
    assert.deepEqual(value,summary());assert.deepEqual(requests.slice(before),[...scopedReads,"GET /api/room-templates",...lastReads]);
    const detailClient=make();await detailClient.init();
    const invalidStart:number=requests.length;
    let invalidId=20;
    for(const args of [{},{templateId:"game-development"},{...detailSelector,version:"1"},{...detailSelector,version:2},
      {...detailSelector,version:1.5},{...detailSelector,version:0},{...detailSelector,version:Number.MAX_SAFE_INTEGER+1},
      {...detailSelector,templateId:"unknown-template"},{...detailSelector,templateId:"../../api/identity"},
      {...detailSelector,roomId:foreignRoom.roomId},{...detailSelector,workspaceId:foreign.workspaceId},
      {...detailSelector,actorId:owner},{...detailSelector,url:"https://outside.invalid"}])
      assert.equal((await detailClient.call(invalidId++,"uap_room_template_detail",args)).error?.code,-32602);
    detailClient.child.stdin.write('{"jsonrpc":"2.0","id":99,"method":"tools/call","params":{"name":"uap_room_template_detail","arguments":{"templateId":"game-development","version":1,"version":2}}}\n');
    assert.equal((await detailClient.read(null)).error?.code,-32700);
    assert.equal(requests.length,invalidStart,"unknown/invalid detail selectors must not contact loopback");
    let detailId=100;
    for(const template of listRoomTemplates()){
      const selector={templateId:template.templateId,version:template.version},offset:number=requests.length;
      const frame=await detailClient.call(detailId++,"uap_room_template_detail",selector);
      const detail=success(frame);
      assert.deepEqual(detail,detailSummary(selector.templateId,selector.version));
      assert.deepEqual(requests.slice(offset),[...scopedReads,"GET /api/room-templates",...lastReads]);
      assert.ok(Buffer.byteLength(JSON.stringify(detail),"utf8")<=3300);
      assert.ok(Buffer.byteLength(JSON.stringify(frame)+"\n","utf8")<=8192,"both MCP representations remain within wire limit");
      for(const forbidden of ["description","purpose","roomId","workspaceId","actorId","ownerUserId"])
        assert.ok(!JSON.stringify(detail).includes('"'+forbidden+'"'));
    }
    corruptTemplate="instruction";
    denied(await detailClient.call(detailId++,"uap_room_template_detail",detailSelector),"invalid_response");
    corruptTemplate=undefined;
    const start=requests.length;
    const status=success(await scopeOnly.call(4,"uap_room_status"));
    assert.equal(status.workspaceRole,"viewer");assert.equal(status.role,"viewer");assert.equal(status.sessions.total,1);
    assert.deepEqual(requests.slice(start),[...scopedReads,"GET "+sessions,...lastReads]);
    for(const wrong of [make({...opted,UAP_MCP_HOST_WORKSPACE_ID:foreign.workspaceId}),make(opted,owner,viewerToken),make(opted,outsider,outsiderToken)]){
      await wrong.init();const offset:number=requests.length;denied(await wrong.call(2),"unavailable");
      assert.ok(!requests.slice(offset).includes("GET /api/room-templates"));
    }
    for(const [id,mode] of [[9,"tamper"],[10,"instruction"],[11,"duplicate"],[12,"secret"]] as const){
      corruptTemplate=mode;denied(await c.call(id),"invalid_response");
    }
    corruptTemplate=undefined;
    // Actual platform workspace-role change occurs while the final scope
    // read is held; a role still authorized for reading is nevertheless a
    // changed grant and the previous sample is suppressed.
    let entered!:()=>void,release!:()=>void;
    const entering=new Promise<void>(r=>entered=r),waiting=new Promise<void>(r=>release=r);
    gate={path:"/api/workspaces",skip:1,entered,wait:waiting};
    const changed=c.call(13);
    try{await bounded(entering);store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.EDITOR);}
    finally{release();}
    denied(await changed,"scope_changed");
    store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
    // Synthetic final identity remap, with all intervening real HTTP reads.
    remapFinalIdentity=true;identityCount=0;denied(await c.call(14),"unavailable");remapFinalIdentity=false;
    // Actual room member revocation on final exact workspace room list.
    const entering2=new Promise<void>(r=>entered=r),waiting2=new Promise<void>(r=>release=r);
    gate={path:workspaceRooms,skip:1,entered,wait:waiting2};
    const revoked=c.call(15);
    try{await bounded(entering2);store.removeRoomMember(room.roomId,owner,viewer);}
    finally{release();}
    denied(await revoked,"unavailable");
    store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
    corruptScope="foreign-row";denied(await c.call(16),"invalid_response");
    corruptScope="role-mismatch";denied(await c.call(17),"scope_changed");corruptScope=undefined;
    // Cancellation while the fixed catalog GET is held closes that actual
    // HTTP request, and the cancelled stdio request receives no late data.
    let httpClosed!:()=>void;
    const cancelledEntered=new Promise<void>(r=>entered=r),cancelledClosed=new Promise<void>(r=>httpClosed=r),cancelledWait=new Promise<void>(r=>release=r);
    gate={path:"/api/room-templates",skip:0,entered,closed:httpClosed,wait:cancelledWait};
    c.send({jsonrpc:"2.0",id:18,method:"tools/call",params:{name:"uap_room_template_catalog",arguments:{}}});
    try{
      await bounded(cancelledEntered);
      c.send({jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId:18,reason:"fixture cancellation"}});
      await bounded(cancelledClosed);
    }finally{release();}
    assert.deepEqual((await c.request(19,"ping")).result,{});
    await delay(100);assert.ok(!c.frames.some(f=>f.id===18),"cancelled request must not publish template metadata");
    // Existing optional repository tool remains supported; its extra exact
    // repository read is followed by another workspace fence when bound.
    const boundRepo=make({...wsOpt,UAP_MCP_HOST_REPOSITORIES:"1"});await boundRepo.init();
    assert.equal(success(await boundRepo.call(2,"uap_room_repository_links")).workspaceRole,"viewer");
    const repoEntered=new Promise<void>(r=>entered=r),repoWait=new Promise<void>(r=>release=r);
    gate={path:repositories,skip:1,entered,wait:repoWait};
    const changedDuringRepo=boundRepo.call(3,"uap_room_repository_links");
    try{await bounded(repoEntered);store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.EDITOR);}
    finally{release();}
    denied(await changedDuringRepo,"scope_changed");store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
    // Detail has exactly the same final scope fence and cancellation, not
    // cached static data returned without checking membership.
    const detailEntered=new Promise<void>(r=>entered=r),detailWait=new Promise<void>(r=>release=r);
    gate={path:"/api/workspaces",skip:1,entered,wait:detailWait};
    const detailChanged=detailClient.call(detailId++,"uap_room_template_detail",detailSelector);
    try{await bounded(detailEntered);store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.EDITOR);}
    finally{release();}
    denied(await detailChanged,"scope_changed");store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
    const detailCancelEntered=new Promise<void>(r=>entered=r),detailCancelClosed=new Promise<void>(r=>httpClosed=r),detailCancelWait=new Promise<void>(r=>release=r);
    gate={path:"/api/room-templates",skip:0,entered,closed:httpClosed,wait:detailCancelWait};
    const cancelDetailId=detailId++;
    detailClient.send({jsonrpc:"2.0",id:cancelDetailId,method:"tools/call",params:{name:"uap_room_template_detail",arguments:detailSelector}});
    try{
      await bounded(detailCancelEntered);
      detailClient.send({jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId:cancelDetailId}});
      await bounded(detailCancelClosed);
    }finally{release();}
    assert.deepEqual((await detailClient.request(detailId++,"ping")).result,{});
    await delay(100);assert.ok(!detailClient.frames.some(f=>f.id===cancelDetailId));
    // Existing production stdio client, with explicitly registered disposable
    // process and synthetic viewer Bearer. Not auto-registration by the bridge.
    const config=hostEnv(port,room.roomId,viewer,viewerToken,opted);
    const envKeys=Object.keys(config).filter(k=>k.startsWith("UAP_MCP_HOST_"));
    const old=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));
    let registered;
    try{
      for(const key of envKeys)process.env[key]=config[key]!;
      registered=await manager.registerServer(room.roomId,owner,{name:"isolated host fixture",command:process.execPath,args:entry,envKeys});
    }finally{
      for(const key of envKeys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}
    }
    assert.ok(registered);
    const listed=await manager.listTools(room.roomId,registered.serverId,owner);
    assert.deepEqual(listed.map(x=>x.name),["uap_room_status","uap_room_template_catalog","uap_room_template_detail"]);
    const actual=await manager.callTool(room.roomId,registered.serverId,"uap_room_template_catalog",{},owner,()=>undefined);
    assert.equal(actual.isError,false);assert.deepEqual(actual.structuredContent,summary());
    const actualDetail=await manager.callTool(room.roomId,registered.serverId,"uap_room_template_detail",detailSelector,owner,()=>undefined);
    assert.equal(actualDetail.isError,false);assert.deepEqual(actualDetail.structuredContent,detailSummary(detailSelector.templateId,detailSelector.version));
    for(const secret of [...credentials,...credentials.map(localBearerFingerprint),...marks])
      assert.ok(!JSON.stringify([actual,actualDetail]).toLowerCase().includes(secret.toLowerCase()));
    await manager.removeServer(room.roomId,registered.serverId,owner);
    assert.equal(providerStart.mock.callCount(),0);assert.equal(autoMcp.mock.callCount(),0);
    assert.equal(store.listRooms(workspace.workspaceId,owner).length,2);
    for(const r of clients){r.verifyNoSecrets(marks);assert.deepEqual(await r.stop(),[0,null]);}
  }finally{
    await Promise.allSettled(clients.map(c=>c.stop()));await manager.stopAll();
    await Promise.allSettled([mcpManager.stopAll(),acpManager.stopAll()]);await close(listener);rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
