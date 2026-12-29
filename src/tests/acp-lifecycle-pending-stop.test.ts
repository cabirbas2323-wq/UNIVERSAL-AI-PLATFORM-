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
const windows=process.platform==="win32";
const status=(code:number)=>(error:unknown)=>typeof error==="object"&&error!==null&&"statusCode" in error&&error.statusCode===code;
async function waitUntil(predicate:()=>boolean,timeout=5000){const deadline=Date.now()+timeout;while(!predicate()){if(Date.now()>deadline)throw Error("fixture did not reach its expected state");await new Promise(r=>setTimeout(r,10));}}

test("ACP permanent stop fence settles held RPC with the bounded cleanup attempt, without reporting canceled or successful provider work",async()=>{
 const root=mkdtempSync(join(tmpdir(),"uap-acp-held-stop-"));const store=new InMemoryPlatformStore();
 const w=store.createWorkspace("Fixture","alice"),room=store.createRoom(w.workspaceId,"alice","Fixture");
 store.addWorkspaceMember(w.workspaceId,"alice","bob",WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
 const manager=new ACPPlatformSessionManager(store,{workspaceRoot:join(root,"workspaces"),startupTimeoutMs:5000,promptTimeoutMs:30_000,maxSessions:1,providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,args:[fixture,...(windows?[]:["--stubborn-stop"])],installHint:"synthetic fixture"}}});
 let child:ChildProcessWithoutNullStreams|undefined,originalKill:ChildProcessWithoutNullStreams["kill"]|undefined,id:string|undefined,settled=false;
 let observed:Promise<{ok:true;stopReason:string}|{ok:false;error:unknown}>|undefined;
 try{
  const target=await manager.startSession({roomId:room.roomId,actorUserId:"bob",provider:"gemini",label:"Synthetic"});id=target.session.sessionId;
  const client=(manager as unknown as {managed:Map<string,{client:{child:ChildProcessWithoutNullStreams}}>}).managed.get(id)?.client;assert.ok(client);child=client.child;originalKill=child.kill.bind(child);
  // Earlier provider-confirmed success remains successful. The following
  // separate held turn has no verified result when the stop fence is applied.
  const confirmed=await manager.prompt(id,"bob","confirmed before stop");assert.equal(confirmed.stopReason,"end_turn");assert.equal(confirmed.response,"fake reply: confirmed before stop");
  observed=manager.prompt(id,"bob","hold-cancel").then(value=>{settled=true;return {ok:true as const,stopReason:value.stopReason};},error=>{settled=true;return {ok:false as const,error};});
  await waitUntil(()=>manager.listSessionEvents(id!,"bob").some(event=>JSON.stringify(event.update).includes("waiting")));
  if(!windows){child.kill=()=>false;await assert.rejects(manager.stopSession(id,"alice"),status(504));
   assert.equal(store.getSessionInternal(id)?.status,SessionStatus.BUSY,"failed close cannot report STOPPED or successful prompt");
   // The original provider request timeout is 30s. A fenced request cannot
   // stay pending after the shared bounded termination attempt has failed.
   await waitUntil(()=>settled,1000);
   const outcome=await observed;assert.equal(outcome.ok,false);assert.ok(!outcome.ok&&status(503)(outcome.error));
   assert.throws(()=>manager.assertNotStopping(id!),/stopping/);
   child.kill=originalKill;const stopped=await manager.stopSession(id,"bob");assert.equal(stopped.status,SessionStatus.STOPPED);
   assert.throws(()=>process.kill(target.processId!,0),{code:"ESRCH"});
  }else{
   // Windows control exercises concurrent held RPC + real native termination
   // without pretending the POSIX signal-failure injection is portable.
   const stopped=await manager.stopSession(id,"alice");assert.equal(stopped.status,SessionStatus.STOPPED);await waitUntil(()=>settled,1000);assert.equal((await observed).ok,false);
  }
 }finally{
  if(child&&originalKill){child.kill=originalKill;if(child.exitCode===null&&child.signalCode===null)originalKill("SIGKILL");}
  if(id)await waitUntil(()=>!manager.managedSessionIds("bob").includes(id!));
  await observed;await manager.stopAll();rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 }
});
