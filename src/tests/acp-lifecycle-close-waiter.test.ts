import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ACPPlatformSessionManager } from "../adapters/acp.js";
import { SessionStatus } from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";

const fixture=fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs",import.meta.url));
type WaiterClient={waitForProcessClose(timeoutMs:number):Promise<boolean>;closePromise?:Promise<void>;closeWaiters?:Set<()=>void>};

test("ACP timed-out process-close waiters detach while actual provider lives and drain on confirmed close",async()=>{
 const root=mkdtempSync(join(tmpdir(),"uap-acp-close-waiters-"));const store=new InMemoryPlatformStore();const workspace=store.createWorkspace("Fixture","alice"),room=store.createRoom(workspace.workspaceId,"alice","Fixture");
 const manager=new ACPPlatformSessionManager(store,{workspaceRoot:join(root,"workspaces"),providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,args:[fixture],installHint:"Synthetic fixture only"}},startupTimeoutMs:5000,promptTimeoutMs:5000});
 try{
  const target=await manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"Fixture"});const id=target.session.sessionId;
  const client=(manager as unknown as {managed:Map<string,{client:WaiterClient}>}).managed.get(id)?.client;assert.ok(client);
  // Instrument the legacy promise-backed waiter only when present. It reports
  // attached unresolved reactions, not timers or memory-size guesses. The
  // fixed implementation exposes its private live waiter count instead.
  let legacyPending=0;
  if(client.closePromise){const promise=client.closePromise,then=promise.then.bind(promise);
   Object.defineProperty(promise,"then",{configurable:true,value:(onFulfilled:(value:void)=>unknown,onRejected?:(error:unknown)=>unknown)=>{
    legacyPending++;return then(value=>{legacyPending--;return onFulfilled(value);},error=>{legacyPending--;if(onRejected)return onRejected(error);throw error;});
   }});
  }
  const outstanding=()=>client.closeWaiters?.size??legacyPending;
  // Repeated short waits model internal stop deadlines without actually
  // stopping the child yet. Every expired observation must release its waiter.
  for(let batch=0;batch<8;batch++){
   const timed:boolean[]=await Promise.all(Array.from({length:4},():Promise<boolean>=>client.waitForProcessClose(5)));
   assert.deepEqual(timed,[false,false,false,false]);
  }
  assert.equal(outstanding(),0,"all 32 expired close waiters must detach before the child exits");
  assert.equal((await manager.prompt(id,"alice","still active")).response,"fake reply: still active");
  const two=[client.waitForProcessClose(5000),client.waitForProcessClose(5000)];assert.equal(outstanding(),2);
  const stopped=await manager.stopSession(id,"alice");assert.equal(stopped.status,SessionStatus.STOPPED);
  assert.deepEqual(await Promise.all(two),[true,true]);assert.equal(outstanding(),0,"confirmed child close drains every active waiter");
  assert.equal(await client.waitForProcessClose(1),true);assert.equal(outstanding(),0);
 }finally{await manager.stopAll();rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
