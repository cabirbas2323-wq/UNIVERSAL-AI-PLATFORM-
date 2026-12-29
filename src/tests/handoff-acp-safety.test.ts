import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ACPPlatformSessionManager } from "../adapters/acp.js";
import { RoomRole, WorkspaceRole, SessionStatus } from "../platform/models.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { TaskHandoffQueue } from "../platform/task-handoff.js";

const fakeProvider=fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs",import.meta.url));
const status=(n:number)=>(error:unknown)=>typeof error==="object"&&error!==null&&"statusCode" in error&&error.statusCode===n;
function roomFixture(store:SQLitePlatformStore){
  const workspace=store.createWorkspace("Safety fixture","alice");
  const room=store.createRoom(workspace.workspaceId,"alice","Handoff room");
  store.addWorkspaceMember(workspace.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
  return room;
}
function ready(store:SQLitePlatformStore,roomId:string,owner:string){
  const s=store.createAgentSession(roomId,owner,"gemini","Synthetic session");
  store.updateAgentSessionStatus(s.sessionId,owner,SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(s.sessionId,owner,SessionStatus.READY);
  return store.setAgentMessaging(s.sessionId,owner,true);
}
function manualFixture(){
  const store=new SQLitePlatformStore(":memory:");
  const room=roomFixture(store);
  const a=ready(store,room.roomId,"alice"),b=ready(store,room.roomId,"bob");
  const queue=new TaskHandoffQueue(store,()=>{},Date.now,undefined,store);
  return {store,room,a,b,queue};
}
function reserve(queue:TaskHandoffQueue,a:string,b:string,body="fixture"){
  const task=queue.offer(a,b,"alice",body,"key-"+randomUUID()).task;
  queue.decide(b,"bob",task.taskId,"accept");
  const nonce=randomUUID();const run=randomUUID();
  queue.beginExecution(b,"bob",task.taskId,body,nonce);
  return {task,nonce,run};
}
function complete(queue:TaskHandoffQueue,a:string,b:string){
  const {task,nonce,run}=reserve(queue,a,b);
  queue.attachPromptRun(b,"bob",task.taskId,nonce,run);
  // Keep the actual provider outcome's run correlation at the queue boundary.
  const outcome={promptRunId:run,stopReason:"end_turn",response:"synthetic result",cancelRequested:false};
  queue.finishExecution(b,"bob",task.taskId,nonce,outcome);
  return {task,nonce,run};
}

function runtimeFixture(){
  const root=mkdtempSync(join(tmpdir(),"uap-handoff-safety-"));
  const store=new SQLitePlatformStore(join(root,"fixture.sqlite"));
  const room=roomFixture(store);
  const manager=new ACPPlatformSessionManager(store,{workspaceRoot:join(root,"workspaces"),providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,args:[fakeProvider],installHint:"synthetic fixture only"}},startupTimeoutMs:5000,promptTimeoutMs:5000,permissionTimeoutMs:5000});
  let cancelCount=0;
  const queue=new TaskHandoffQueue(store,id=>manager.assertNotStopping(id),Date.now,task=>{
    const owner=store.getSessionInternal(task.recipientSessionId)?.ownerUserId;
    const requestId=task.execution?.clientRequestId;
    if(!owner||!requestId)return;
    const active=manager.activePrompt(task.recipientSessionId,owner);
    if(active?.clientRequestId!==requestId)return;
    manager.cancelPrompt(task.recipientSessionId,owner,active.promptRunId);cancelCount++;
  },store);
  const start=async(owner:string)=>manager.startSession({roomId:room.roomId,actorUserId:owner,provider:"gemini",label:"Synthetic ACP"});
  async function cleanup(){try{await manager.stopAll();}finally{store.close();rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}}
  return {store,manager,queue,start,cleanup,cancelCount:()=>cancelCount};
}

test("durable receipt read revalidates live task authority before returning metadata",()=>{
  const {store,a,b,queue}=manualFixture();
  try {
    const {task}=complete(queue,a.sessionId,b.sessionId);
    assert.equal(queue.readExecutionRecord(b.sessionId,"bob",task.taskId).status,"completed");
    store.setAgentMessaging(a.sessionId,"alice",false);
    store.setAgentMessaging(a.sessionId,"alice",true);
    // No intervening list/offer call may be required to invalidate the receipt.
    assert.throws(()=>queue.readExecutionRecord(b.sessionId,"bob",task.taskId),status(404));
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"revoked");
  } finally {store.close();}
});

test("failed durable revoke still cancels the actual local prompt and hides its receipt until storage can reconcile",async()=>{
  const {store,manager,queue,start,cleanup,cancelCount}=runtimeFixture();
  let pending:Promise<unknown>|undefined;
  try {
    const a=await start("alice"),b=await start("bob");const aid=a.session.sessionId,bid=b.session.sessionId;
    store.setAgentMessaging(aid,"alice",true);store.setAgentMessaging(bid,"bob",true);
    const body="hold-cancel";const {task,nonce}=reserve(queue,aid,bid,body);
    const prompt=manager.prompt(bid,"bob",body,nonce);pending=prompt;void prompt.catch(()=>{});
    const active=manager.activePrompt(bid,"bob")!;queue.attachPromptRun(bid,"bob",task.taskId,nonce,active.promptRunId);
    store.database.exec("CREATE TRIGGER fail_handoff_revoke BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='revoked' BEGIN SELECT RAISE(ABORT, 'synthetic-private-db-error'); END;");
    store.setAgentMessaging(aid,"alice",false);
    const revoke=(()=>{try{queue.revoke(aid);return undefined;}catch(e){return e;}})();
    assert.equal(cancelCount(),1,"failed durable revoke must not postpone provider cancellation");
    assert.ok(status(503)(revoke));assert.doesNotMatch((revoke as Error).message,/synthetic-private/);
    assert.equal((await prompt).stopReason,"cancelled");
    // Explicit opt-in cannot resurrect the earlier task during storage outage.
    store.setAgentMessaging(aid,"alice",true);
    assert.throws(()=>queue.readExecutionRecord(bid,"bob",task.taskId),status(404));
    assert.deepEqual(queue.list(bid,"bob"),[]);
    assert.throws(()=>queue.offer(aid,bid,"alice","fresh work"),status(503));
    store.database.exec("DROP TRIGGER fail_handoff_revoke");
    queue.revoke(aid);
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"revoked");
    assert.throws(()=>queue.readExecutionRecord(bid,"bob",task.taskId),status(404));
    assert.equal(queue.offer(aid,bid,"alice","fresh work").created,true);
  } finally {store.database.exec("DROP TRIGGER IF EXISTS fail_handoff_revoke");await cleanup();await pending?.catch(()=>{});}
});

test("failed lazy durable invalidation leaves a bounded fail-closed receipt marker while an independent task works",()=>{
  const {store,a,b,room,queue}=manualFixture();
  try {
    const {task}=complete(queue,a.sessionId,b.sessionId);
    const c=ready(store,room.roomId,"alice"),d=ready(store,room.roomId,"bob");
    const unrelated=complete(queue,c.sessionId,d.sessionId).task;
    store.database.exec("CREATE TRIGGER fail_handoff_revoke BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='revoked' BEGIN SELECT RAISE(ABORT, 'synthetic fixture'); END;");
    store.setAgentMessaging(a.sessionId,"alice",false);store.setAgentMessaging(a.sessionId,"alice",true);
    assert.throws(()=>queue.readExecutionRecord(b.sessionId,"bob",task.taskId),status(404));
    assert.deepEqual(queue.list(b.sessionId,"bob"),[]);
    assert.equal(queue.readExecutionRecord(d.sessionId,"bob",unrelated.taskId).status,"completed");
    store.database.exec("DROP TRIGGER fail_handoff_revoke");
    assert.throws(()=>queue.readExecutionRecord(b.sessionId,"bob",task.taskId),status(404));
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"revoked");
  } finally {store.close();}
});

test("handoff attachment requires the recipient owner and an opaque UUID run ID",()=>{
  const {store,a,b,queue}=manualFixture();
  try {
    const {task,nonce,run}=reserve(queue,a.sessionId,b.sessionId);
    assert.throws(()=>queue.attachPromptRun(a.sessionId,"alice",task.taskId,nonce,run),status(403));
    assert.throws(()=>queue.attachPromptRun(b.sessionId,"bob",task.taskId,nonce,"x".repeat(36)),status(400));
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"reserved");
    queue.attachPromptRun(b.sessionId,"bob",task.taskId,nonce,run);
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"running");
  } finally {store.close();}
});

test("handoff outcome from a different prompt run cannot finalize the reserved execution",()=>{
  const {store,a,b,queue}=manualFixture();
  try {
    const {task,nonce,run}=reserve(queue,a.sessionId,b.sessionId);
    queue.attachPromptRun(b.sessionId,"bob",task.taskId,nonce,run);
    const wrong={promptRunId:randomUUID(),stopReason:"end_turn",response:"synthetic",cancelRequested:false};
    assert.throws(()=>queue.finishExecution(b.sessionId,"bob",task.taskId,nonce,wrong),status(409));
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"running");
    const valid={...wrong,promptRunId:run};
    assert.equal(queue.finishExecution(b.sessionId,"bob",task.taskId,nonce,valid).state,"completed");
  } finally {store.close();}
});

test("unrecognized provider stop reason must be rejected before a durable completion write",()=>{
  const {store,a,b,queue}=manualFixture();
  try {
    const {task,nonce,run}=reserve(queue,a.sessionId,b.sessionId);
    queue.attachPromptRun(b.sessionId,"bob",task.taskId,nonce,run);
    const bad={promptRunId:run,stopReason:"synthetic-private-provider-secret",response:"synthetic",cancelRequested:false};
    assert.throws(()=>queue.finishExecution(b.sessionId,"bob",task.taskId,nonce,bad),status(409));
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"running");
    assert.equal(store.readHandoffExecution(task.taskId)?.stopReason,null);
    queue.failExecution(b.sessionId,"bob",task.taskId,nonce);
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"unverified");
    assert.equal(queue.readExecutionRecord(b.sessionId,"bob",task.taskId).stopReason,undefined);
  } finally {store.close();}
});

test("legacy receipt with arbitrary provider stop-reason text is projected as unverified without private metadata",()=>{
  const {store,a,b,queue}=manualFixture();
  try {
    const {task}=complete(queue,a.sessionId,b.sessionId);
    // A prior-version malformed metadata value must not be exposed after an upgrade.
    store.database.prepare("UPDATE handoff_execution_records SET stop_reason=? WHERE task_id=?").run("synthetic-private-provider-secret",task.taskId);
    const receipt=queue.readExecutionRecord(b.sessionId,"bob",task.taskId);
    assert.equal(receipt.status,"unverified");assert.equal(receipt.stopReason,undefined);
    assert.doesNotMatch(JSON.stringify(receipt),/synthetic-private/);
  } finally {store.close();}
});

test("failed durable prompt attachment marks the local execution unverified and requests cancellation",async()=>{
  const {store,manager,queue,start,cleanup,cancelCount}=runtimeFixture();
  let pending:Promise<unknown>|undefined;
  try {
    const a=await start("alice"),b=await start("bob");const aid=a.session.sessionId,bid=b.session.sessionId;
    store.setAgentMessaging(aid,"alice",true);store.setAgentMessaging(bid,"bob",true);
    const body="hold-cancel";const {task,nonce}=reserve(queue,aid,bid,body);
    const prompt=manager.prompt(bid,"bob",body,nonce);pending=prompt;void prompt.catch(()=>{});
    const active=manager.activePrompt(bid,"bob")!;
    store.database.exec("CREATE TRIGGER fail_handoff_attach BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='running' BEGIN SELECT RAISE(ABORT, 'synthetic-private-db-error'); END;");
    assert.throws(()=>queue.attachPromptRun(bid,"bob",task.taskId,nonce,active.promptRunId),status(503));
    assert.equal(cancelCount(),1);
    assert.equal((await prompt).stopReason,"cancelled");
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"unverified");
    assert.equal(queue.list(bid,"bob")[0]?.state,"unverified");
    assert.equal(queue.readExecutionRecord(bid,"bob",task.taskId).status,"unverified");
    assert.equal(queue.beginExecution(bid,"bob",task.taskId,body,nonce).created,false);
    assert.throws(()=>queue.beginExecution(bid,"bob",task.taskId,body,randomUUID()),status(409));
  } finally {store.database.exec("DROP TRIGGER IF EXISTS fail_handoff_attach");await cleanup();await pending?.catch(()=>{});}
});

test("failed durable terminal failure write cannot leave execution running in the local queue or mislead receipt reads",async()=>{
  const {store,manager,queue,start,cleanup,cancelCount}=runtimeFixture();
  let pending:Promise<unknown>|undefined;
  try {
    const a=await start("alice"),b=await start("bob");const aid=a.session.sessionId,bid=b.session.sessionId;
    store.setAgentMessaging(aid,"alice",true);store.setAgentMessaging(bid,"bob",true);
    const body="hold-cancel";const {task,nonce}=reserve(queue,aid,bid,body);
    const prompt=manager.prompt(bid,"bob",body,nonce);pending=prompt;void prompt.catch(()=>{});
    queue.attachPromptRun(bid,"bob",task.taskId,nonce,manager.activePrompt(bid,"bob")!.promptRunId);
    store.database.exec("CREATE TRIGGER fail_handoff_terminal BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='unverified' BEGIN SELECT RAISE(ABORT, 'synthetic-private-db-error'); END;");
    const failure=(()=>{try{queue.failExecution(bid,"bob",task.taskId,nonce);return undefined;}catch(e){return e;}})();
    assert.equal(cancelCount(),1,"failure write must not block local prompt cancellation");
    assert.ok(status(503)(failure));assert.doesNotMatch((failure as Error).message,/synthetic-private/);
    assert.equal((await prompt).stopReason,"cancelled");
    assert.equal(queue.list(bid,"bob")[0]?.state,"unverified");
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"running","injected failure leaves durable metadata unresolved");
    assert.equal(queue.readExecutionRecord(bid,"bob",task.taskId).status,"unverified","live known uncertainty takes precedence over stale durable running state");
    assert.equal(queue.beginExecution(bid,"bob",task.taskId,body,nonce).created,false);
    store.database.exec("DROP TRIGGER fail_handoff_terminal");
    assert.equal(queue.readExecutionRecord(bid,"bob",task.taskId).status,"unverified");
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"unverified","receipt read idempotently reconciles earlier failure after recovery");
  } finally {store.database.exec("DROP TRIGGER IF EXISTS fail_handoff_terminal");await cleanup();await pending?.catch(()=>{});}
});

test("ACP rejects unknown provider stop reason rather than exposing model metadata or marking the provider ready",async()=>{
  const {store,manager,start,cleanup}=runtimeFixture();
  try {
    const a=await start("alice"),b=await start("bob");
    await assert.rejects(manager.prompt(a.session.sessionId,"alice","invalid-stop-reason"),error=>status(502)(error)&&!String(error).includes("synthetic-private-provider-secret"));
    assert.equal(store.getAgentSession(a.session.sessionId,"alice").status,SessionStatus.FAILED);
    if(process.platform!=="win32"&&a.processId!==null)assert.throws(()=>process.kill(a.processId!,0),{code:"ESRCH"});
    assert.equal((await manager.prompt(b.session.sessionId,"bob","unrelated")).response,"fake reply: unrelated");
  } finally {await cleanup();}
});

test("receipt is already hidden during a reentrant local cancellation callback",()=>{
  const store=new SQLitePlatformStore(":memory:");
  const room=roomFixture(store);const a=ready(store,room.roomId,"alice"),b=ready(store,room.roomId,"bob");
  let exposed=false,denial=false,called=false;
  let queue:TaskHandoffQueue;
  queue=new TaskHandoffQueue(store,()=>{},Date.now,task=>{
    called=true;
    try {queue.readExecutionRecord(b.sessionId,"bob",task.taskId);exposed=true;}
    catch(error){denial=status(404)(error);}
  },store);
  try {
    const {task,nonce,run}=reserve(queue,a.sessionId,b.sessionId);
    queue.attachPromptRun(b.sessionId,"bob",task.taskId,nonce,run);
    queue.revoke(a.sessionId);
    assert.equal(called,true);assert.equal(exposed,false);assert.equal(denial,true);
    assert.equal(store.readHandoffExecution(task.taskId)?.status,"revoked");
  } finally {store.close();}
});
