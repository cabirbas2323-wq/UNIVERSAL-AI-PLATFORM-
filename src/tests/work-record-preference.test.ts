import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { LocalWorkRecordPreferences } from "../platform/work-record-preference.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { ACPPlatformSessionManager, supportedProviderIds } from "../adapters/acp.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { TaskHandoffQueue } from "../platform/task-handoff.js";
import { randomUUID, randomBytes } from "node:crypto";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { LocalRoomClient } from "../sdk/local-room-client.js";
import type { ProviderCommand } from "../adapters/acp.js";

const fake = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
const enabledMarker = "[UAP local work-record preference — enabled by the user]";
const disabledMarker = "[UAP local work-record preference — disabled by the user]";
const key = (response:string) => /key: ([a-f0-9-]{36})\)/.exec(response)?.[1];
function assertGuidance(response:string, task:string){
  assert.equal(response.split(enabledMarker).length,2,"one actual instruction received");
  assert.match(response,/create subagents.*unique child note key/i);
  assert.match(response,/omit secrets.*never commit, upload or share/i);
  assert.ok(response.endsWith("User task:\n"+task));
  assert.ok(key(response));
}

test("opt-in persists only local preference metadata; actors independent; malformed file fails closed",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-work-record-pref-"));
  try{
    const path=join(dir,"preference.json"),a=new LocalWorkRecordPreferences(path);
    assert.equal(a.read("alice"),false);
    assert.deepEqual(readdirSync(dir),[]);
    assert.equal(a.set("alice",true),true);
    assert.equal(a.read("bob"),false);
    assert.deepEqual(JSON.parse(readFileSync(path,"utf8")),["alice"]);
    const b=new LocalWorkRecordPreferences(path);
    assert.equal(b.read("alice"),true);
    assert.equal(b.read("bob"),false);
    assert.equal(b.set("alice",false),false);
    assert.equal(new LocalWorkRecordPreferences(path).read("alice"),false);
    writeFileSync(path,'{"enabled":true}');
    const corrupt=new LocalWorkRecordPreferences(path);
    assert.equal(corrupt.enabledForPrompt("alice"),false);
    assert.throws(()=>corrupt.read("alice"),{statusCode:503});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test("actual ACP stdio transports bounded instruction to independent sessions and approved handoff; resume keeps key; disable sends stop once",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-work-record-wire-"));
  const store=new InMemoryPlatformStore(),prefs=new LocalWorkRecordPreferences();
  const ws=store.createWorkspace("Fixture","alice"),room=store.createRoom(ws.workspaceId,"alice","Fixture room");
  store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
  const manager=new ACPPlatformSessionManager(store,{workspaceRoot:dir,
    providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,args:[fake,"--load-session"],installHint:"fixture"}},
    workRecordEnabled:actor=>prefs.enabledForPrompt(actor),startupTimeoutMs:5000,promptTimeoutMs:5000});
  const input=(actorUserId:string,label:string)=>({roomId:room.roomId,actorUserId,provider:"gemini",label});
  try{
    const a=await manager.startSession(input("alice","Main AI"));
    const b=await manager.startSession(input("alice","Independent work session"));
    const c=await manager.startSession(input("bob","Other actor"));
    const aid=a.session.sessionId,bid=b.session.sessionId,cid=c.session.sessionId;
    assert.deepEqual(readdirSync(a.workingDirectory),[],"platform did not create note on connection");
    assert.equal((await manager.prompt(aid,"alice","before enable")).response,"fake reply: before enable");
    prefs.set("alice",true);
    const first=(await manager.prompt(aid,"alice","primary task")).response;
    assertGuidance(first,"primary task");
    const second=(await manager.prompt(bid,"alice","independent child task")).response;
    assertGuidance(second,"independent child task");
    assert.notEqual(key(first),key(second));
    const other=(await manager.prompt(cid,"bob","other actor task")).response;
    assert.equal(other,"fake reply: other actor task");
    assert.equal(key((await manager.prompt(aid,"alice","continue primary")).response),key(first));
    store.setAgentMessaging(aid,"alice",true);store.setAgentMessaging(bid,"alice",true);
    const q=new TaskHandoffQueue(store, id => manager.assertNotStopping(id));
    const handoff=q.offer(aid,bid,"alice","handoff task","work-record-fixture");
    q.decide(bid,"alice",handoff.task.taskId,"accept");
    const handed=(await manager.prompt(bid,"alice",handoff.task.body)).response;
    assertGuidance(handed,"handoff task");assert.equal(key(handed),key(second));
    await manager.stopSession(aid,"alice");
    const resumed=await manager.startSession({...input("alice","Resumed"),resumeFromSessionId:aid});
    const resumedId=resumed.session.sessionId;
    const resumedResponse=(await manager.prompt(resumedId,"alice","resume task")).response;
    assertGuidance(resumedResponse,"resume task");assert.equal(key(resumedResponse),key(first));
    prefs.set("alice",false);
    const off=(await manager.prompt(resumedId,"alice","after disable")).response;
    assert.ok(off.includes(disabledMarker)&&!off.includes(enabledMarker));
    assert.equal((await manager.prompt(resumedId,"alice","ordinary task")).response,"fake reply: ordinary task");
    assert.ok((await manager.prompt(bid,"alice","stop child notes")).response.includes(disabledMarker));
    assert.deepEqual(readdirSync(a.workingDirectory),[],"UAP and mock did not create any note file");
  }finally{await manager.stopAll();rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("actual owner-only setting HTTP route and SDK prompt entry point apply opt-in without changing consent or starting tasks",async t=>{
  const owner="user_owner",guest="work-record-viewer",dir=mkdtempSync(join(tmpdir(),"uap-work-record-http-"));
  const token=randomBytes(32).toString("base64url"),guestToken=randomBytes(32).toString("base64url");
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=dir;
  process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)},{actorId:guest,sha256:localBearerFingerprint(guestToken)}]);
  const {app,store,acpManager,mcpManager}=await import("../server.js");
  t.mock.method(acpManager as unknown as {profileForProvider(provider:string):ProviderCommand},"profileForProvider",()=>({
    providerId:"gemini",executable:process.execPath,args:[fake],installHint:"fixture"}));
  store.addWorkspaceMember("ws_default",owner,guest,WorkspaceRole.VIEWER);
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const origin="http://127.0.0.1:"+addr.port,endpoint=origin+"/api/settings/work-record-instruction";
  const call=(method="GET",body?:string,auth=token)=>fetch(endpoint,{method,headers:{"authorization":"Bearer "+auth,"content-type":"application/json"},body,signal:AbortSignal.timeout(5000)});
  try{
    assert.deepEqual(await (await call()).json(),{enabled:false});
    assert.equal((await call("GET",undefined,guestToken)).status,403);
    assert.equal((await call("PUT",'{"enabled":true}',guestToken)).status,403);
    for(const invalid of ['{"enabled":"true"}','{"enabled":true,"actorId":"guest"}','{"enabled":false,"enabled":true}','{}','null'])
      assert.equal((await call("PUT",invalid)).status,400);
    const first=await call("PUT",'{"enabled":true}');assert.equal(first.status,200);assert.deepEqual(await first.json(),{enabled:true});
    assert.deepEqual(await (await call()).json(),{enabled:true});assert.deepEqual(acpManager.managedSessionIds(owner),[]);
    const session=await acpManager.startSession({roomId:"room_default",actorUserId:owner,provider:"gemini",label:"SDK local fixture"});
    const sdk=new LocalRoomClient({baseUrl:origin,auth:{mode:"bearer",token}});
    const primary=(await sdk.promptAcpSession(session.session.sessionId,{text:"SDK task",clientRequestId:randomUUID()})).response;
    assertGuidance(primary,"SDK task");
    const receiver=await sdk.startAcpSession("room_default","gemini","Second local ACP fixture");
    await sdk.setMessaging(session.session.sessionId,true);
    await sdk.setMessaging(receiver.sessionId,true);
    const offered=await sdk.offerHandoff(session.session.sessionId,{recipientSessionId:receiver.sessionId,body:"Approved child task",idempotencyKey:"work-record-http"});
    await sdk.decideHandoff(receiver.sessionId,offered.taskId,{decision:"accept"});
    const done=await sdk.runAcceptedHandoff(receiver.sessionId,offered.taskId,{expectedBody:"Approved child task",clientRequestId:randomUUID()});
    assert.equal(done.body,"Approved child task","stored task body remains original");
    assert.equal(done.execution?.status,"completed");
    const received=acpManager.listSessionEvents(receiver.sessionId,owner)
       .filter(e=>e.update.sessionUpdate==="agent_message_chunk")
       .map(e=>(e.update.content as {text:string}).text).join("");
    assertGuidance(received,"Approved child task");assert.notEqual(key(received),key(primary));
    assert.equal((await call("PUT",'{"enabled":false}')).status,200);
    assert.ok((await sdk.promptAcpSession(session.session.sessionId,{text:"SDK off",clientRequestId:randomUUID()})).response.includes(disabledMarker));
    assert.equal((await sdk.promptAcpSession(session.session.sessionId,{text:"SDK normal",clientRequestId:randomUUID()})).response,"fake reply: SDK normal");
  }finally{
    await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();
    await new Promise<void>(r=>server.close(()=>r()));delete process.env.UAP_LOCAL_AUTH_JSON;
    rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("each supported provider ID uses the common ACP instruction transport", async()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-work-record-providers-"));
  const store=new InMemoryPlatformStore();
  const ws=store.createWorkspace("Provider fixtures","alice"),room=store.createRoom(ws.workspaceId,"alice","Fixture");
  const ids=supportedProviderIds();
  assert.deepEqual(ids,["antigravity","claude","codex","gemini"]);
  const providerCommands=Object.fromEntries(ids.map(providerId=>[providerId,{
    providerId,executable:process.execPath,args:[fake],installHint:"offline fixture"
  }]));
  const manager=new ACPPlatformSessionManager(store,{workspaceRoot:dir,providerCommands,
    workRecordEnabled:actor=>actor==="alice",startupTimeoutMs:5000,promptTimeoutMs:5000});
  const keys=new Set<string>();
  try{
    for(const provider of ids){
      const session=await manager.startSession({roomId:room.roomId,actorUserId:"alice",provider,label:"Fixture "+provider});
      try{
        const task="Offline "+provider+" task";
        const result=await manager.prompt(session.session.sessionId,"alice",task);
        assertGuidance(result.response,task);
        assert.equal(result.session.provider,provider);
        keys.add(key(result.response)!);
      }finally{await manager.stopSession(session.session.sessionId,"alice");}
    }
    assert.equal(keys.size,ids.length);
  }finally{await manager.stopAll();rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("persistent preference survives actual local runtime restarts and remains off in a new profile",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-work-record-restart-"));
  const root=fileURLToPath(new URL("../../",import.meta.url));
  const token=randomBytes(32).toString("base64url"),owner="user_owner";
  let child:ChildProcess|undefined,ended:Promise<unknown>|undefined;
  const start=async(db:string)=>{
    // No real provider credentials or commands are needed for the setting.
    const proc=spawn(process.execPath,["--import","tsx",join(root,"src/server.ts")],{
      cwd:root,env:{PATH:process.env.PATH,HOME:dir,USERPROFILE:dir,
        TMPDIR:dir,TEMP:dir,TMP:dir,SystemRoot:process.env.SystemRoot,
        NODE_ENV:"development",HOST:"127.0.0.1",PORT:"0",UAP_DB_PATH:db,
        UAP_WORKSPACE_ROOT:join(dir,"workspaces"),
        UAP_LOCAL_AUTH_JSON:JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)}])},
      stdio:["ignore","pipe","pipe"]
    });
    child=proc;
    ended=once(proc,"exit");
    let out="",err="";
    proc.stdout.on("data",data=>{out+=String(data);});
    proc.stderr.on("data",data=>{err+=String(data);});
    const deadline=Date.now()+8000;
    while(Date.now()<deadline){
      const port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(out)?.[1];
      if(port)return "http://127.0.0.1:"+port+"/api/settings/work-record-instruction";
      if(proc.exitCode!==null||proc.signalCode!==null)throw new Error("Local runtime exited: "+err);
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw new Error("Local runtime did not listen.");
  };
  const stop=async()=>{
    if(!child||!ended)return;
    const proc=child, completion=ended;
    if(proc.exitCode===null&&proc.signalCode===null)proc.kill("SIGTERM");
    const timeout=setTimeout(()=>proc.kill("SIGKILL"),3000);
    timeout.unref();
    try{await completion;}finally{clearTimeout(timeout);child=undefined;ended=undefined;}
  };
  const setting=async(url:string,enabled?:boolean)=>{
    const response=await fetch(url,{
      method:enabled===undefined?"GET":"PUT",headers:{"authorization":"Bearer "+token,"content-type":"application/json"},
      body:enabled===undefined?undefined:JSON.stringify({enabled}),signal:AbortSignal.timeout(5000)
    });
    assert.equal(response.status,200);
    return response.json();
  };
  try{
    const db=join(dir,"profile.sqlite"),pref=db+".work-record-preference.json";
    let endpoint=await start(db);
    assert.deepEqual(await setting(endpoint),{enabled:false});
    assert.deepEqual(await setting(endpoint,true),{enabled:true});
    await stop();
    assert.deepEqual(JSON.parse(readFileSync(pref,"utf8")),[owner]);
    endpoint=await start(db);
    assert.deepEqual(await setting(endpoint),{enabled:true});
    assert.deepEqual(await setting(endpoint,false),{enabled:false});
    await stop();
    endpoint=await start(db);
    assert.deepEqual(await setting(endpoint),{enabled:false});
    await stop();
    endpoint=await start(join(dir,"fresh.sqlite"));
    assert.deepEqual(await setting(endpoint),{enabled:false});
    await stop();
    assert.deepEqual(JSON.parse(readFileSync(pref,"utf8")),[]);
  }finally{await stop();rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
