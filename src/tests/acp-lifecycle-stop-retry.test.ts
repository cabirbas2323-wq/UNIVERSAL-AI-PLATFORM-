import assert from "node:assert/strict";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ACPPlatformSessionManager } from "../adapters/acp.js";
import { RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";

const fixture=fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs",import.meta.url));
const status=(code:number)=>(error:unknown)=>typeof error==="object"&&error!==null&&"statusCode" in error&&error.statusCode===code;
const windows=process.platform==="win32";
function setup(){
  const root=mkdtempSync(join(tmpdir(),"uap-acp-stop-retry-"));
  const store=new InMemoryPlatformStore();const workspace=store.createWorkspace("Fixture workspace","alice"),room=store.createRoom(workspace.workspaceId,"alice","Fixture room");
  store.addWorkspaceMember(workspace.workspaceId,"alice","bob",WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
  const manager=new ACPPlatformSessionManager(store,{workspaceRoot:join(root,"workspaces"),startupTimeoutMs:5000,promptTimeoutMs:5000,maxSessions:2,maxSessionsPerRoom:2,providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,args:[fixture,"--load-session",...(windows?[]:["--stubborn-stop"])],installHint:"synthetic fixture only"}}});
  const start=async(owner:string)=>manager.startSession({roomId:room.roomId,actorUserId:owner,provider:"gemini",label:"Synthetic fixture"});
  return {root,store,room,manager,start};
}
function runtime(manager:ACPPlatformSessionManager,id:string){
  const client=(manager as unknown as {managed:Map<string,{client:{child:ChildProcessWithoutNullStreams;stop:(sessionId?:string)=>Promise<void>}}>}).managed.get(id)?.client;
  assert.ok(client,"test can inspect the actual spawned synthetic provider");return client;
}
async function waitUntil(predicate:()=>boolean,timeout=5000){const deadline=Date.now()+timeout;while(!predicate()){if(Date.now()>deadline)throw Error("fixture did not close");await new Promise(r=>setTimeout(r,10));}}

// Fault injection applies to the actual fixture ChildProcess method only; no
// host-wide process manipulation and no real provider or account is involved.
test("ACP failed stop can retry termination, preserves capacity until close and cannot regain a room-owner-vetoed resume grant",async()=>{
  const {root,store,room,manager,start}=setup();let child:ChildProcessWithoutNullStreams|undefined,originalKill:ChildProcessWithoutNullStreams["kill"]|undefined,id:string|undefined;
  try{
    const target=await start("bob"),sibling=await start("alice");id=target.session.sessionId;
    child=runtime(manager,id).child;originalKill=child.kill.bind(child);
    if(!windows){
      const refused:string[]=[];child.kill=(signal)=>{refused.push(String(signal));return false;};
      await assert.rejects(manager.stopSession(id,"alice"),status(504));
      assert.ok(refused.includes("SIGTERM")&&refused.includes("SIGKILL"),"first escalation really attempted both signals");
      assert.equal(store.getSessionInternal(id)?.status,SessionStatus.READY,"unverified stop may not report STOPPED");
      assert.throws(()=>manager.assertNotStopping(id!),/stopping/);
      assert.ok(manager.managedSessionIds("bob").includes(id));
      assert.equal(child.exitCode,null);assert.equal(child.signalCode,null);
      await assert.rejects(start("alice"),status(429));
      // Transient termination failure is now gone. A retry by the session
      // owner must actually terminate, not wait on the old failed attempt.
      child.kill=originalKill;
      const stopped=await manager.stopSession(id,"bob");
      assert.equal(stopped.status,SessionStatus.STOPPED);assert.equal(stopped.messagingEnabled,false);
      assert.throws(()=>process.kill(target.processId!,0),{code:"ESRCH"});
      assert.equal(manager.canResume(stopped,"bob"),false,"uncertain/forced prior stop is cleanup-only");
    }else{
      // Portable control: Windows uses taskkill tree termination rather than
      // POSIX signal escalation; do not fake that OS command or claim it here.
      const stopped=await manager.stopSession(id,"alice");assert.equal(stopped.status,SessionStatus.STOPPED);assert.equal(manager.canResume(stopped,"bob"),false);
    }
    assert.equal((await manager.prompt(sibling.session.sessionId,"alice","unrelated fixture")).response,"fake reply: unrelated fixture");
    await assert.rejects(manager.startSession({roomId:room.roomId,actorUserId:"bob",provider:"gemini",label:"Old resume",resumeFromSessionId:id}),status(409));
    const fresh=await start("bob");assert.equal(fresh.session.status,SessionStatus.READY);
    await manager.stopSession(fresh.session.sessionId,"bob");
  }finally{
    // Explicit safety cleanup for the red version too: only kill our actual
    // child object, never a possibly reused raw PID.
    if(child&&originalKill){child.kill=originalKill;if(child.exitCode===null&&child.signalCode===null)originalKill("SIGKILL");}
    if(id)await waitUntil(()=>!manager.managedSessionIds("bob").includes(id!));
    await manager.stopAll();rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("ACP concurrent shutdown callers share actual bounded termination result, never a shorter independent timeout",async()=>{
  const {root,manager,start}=setup();let child:ChildProcessWithoutNullStreams|undefined,originalKill:ChildProcessWithoutNullStreams["kill"]|undefined,timer:ReturnType<typeof setTimeout>|undefined,id:string|undefined;
  try{
    const target=await start("alice");id=target.session.sessionId;const client=runtime(manager,id);child=client.child;originalKill=child.kill.bind(child);
    if(!windows){
      // Synthetic transient OS delay: first actual force signal arrives after
      // the old secondary wait's 5s deadline but within original escalation.
      child.kill=()=>{timer??=setTimeout(()=>originalKill!("SIGKILL"),5_200);return true;};
    }
    const first=manager.stopSession(id,"alice");
    const second=client.stop(target.acpSessionId);
    const both=await Promise.allSettled([first,second]);
    assert.equal(both[0].status,"fulfilled");assert.equal(both[1].status,"fulfilled","concurrent caller must await same termination attempt");
    assert.equal(both[0].value.status,SessionStatus.STOPPED);
    assert.ok(child.exitCode!==null||child.signalCode!==null);
  }finally{
    if(timer)clearTimeout(timer);
    if(child&&originalKill){child.kill=originalKill;if(child.exitCode===null&&child.signalCode===null)originalKill("SIGKILL");}
    if(id)await waitUntil(()=>!manager.managedSessionIds("alice").includes(id!));
    await manager.stopAll();rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});
