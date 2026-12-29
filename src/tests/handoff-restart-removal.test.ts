import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { TaskHandoffQueue } from "../platform/task-handoff.js";

function createReady(store:SQLitePlatformStore,roomId:string,owner:string){
  const session=store.createAgentSession(roomId,owner,"gemini","Synthetic fixture");
  store.updateAgentSessionStatus(session.sessionId,owner,SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(session.sessionId,owner,SessionStatus.READY);
  return store.setAgentMessaging(session.sessionId,owner,true).sessionId;
}
function execution(queue:TaskHandoffQueue,sender:string,recipient:string,senderOwner:string,recipientOwner:string,done:boolean){
  const body="Synthetic handoff";
  const {task}=queue.offer(sender,recipient,senderOwner,body);
  queue.decide(recipient,recipientOwner,task.taskId,"accept");
  const request=randomUUID(),run=randomUUID();
  queue.beginExecution(recipient,recipientOwner,task.taskId,body,request);
  queue.attachPromptRun(recipient,recipientOwner,task.taskId,request,run);
  if(done)queue.finishExecution(recipient,recipientOwner,task.taskId,request,{promptRunId:run,stopReason:"end_turn",response:"Fixture",cancelRequested:false});
  return task.taskId;
}
function fixture(){
  const root=mkdtempSync(join(tmpdir(),"uap-handoff-removal-restart-")),path=join(root,"fixture.sqlite");
  const store=new SQLitePlatformStore(path);
  const w=store.createWorkspace("Fixture","alice"),r=store.createRoom(w.workspaceId,"alice","Room"),other=store.createRoom(w.workspaceId,"alice","Other");
  store.addWorkspaceMember(w.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
  store.addWorkspaceMember(w.workspaceId,"alice","charlie",WorkspaceRole.EDITOR);
  store.addRoomMember(r.roomId,"alice","charlie",RoomRole.EDITOR);
  store.addRoomMember(r.roomId,"alice","bob",RoomRole.EDITOR);store.addRoomMember(other.roomId,"alice","bob",RoomRole.EDITOR);
  const a=createReady(store,r.roomId,"alice"),b=createReady(store,r.roomId,"bob"),c=createReady(store,other.roomId,"alice"),d=createReady(store,other.roomId,"bob");
  const e=createReady(store,r.roomId,"charlie");
  const q=new TaskHandoffQueue(store,()=>{},Date.now,undefined,store);
  const out=execution(q,b,a,"bob","alice",true),incoming=execution(q,a,b,"alice","bob",false),unrelated=execution(q,c,d,"alice","bob",true);
  const unrelatedMember=execution(q,a,e,"alice","charlie",true);
  return {root,path,store,r,other,a,b,c,d,e,q,out,incoming,unrelated,unrelatedMember};
}
const status=(n:number)=>(error:unknown)=>typeof error==="object"&&error!==null&&"statusCode" in error&&error.statusCode===n;

test("durable membership removal tombstones both directions before a crash or re-add, without touching other rooms",()=>{
  const f=fixture();let store=f.store;
  try {
    store.removeRoomMember(f.r.roomId,"alice","bob");
    // Simulate process loss after atomic membership commit but before the route's queue.revoke.
    store.close();store=new SQLitePlatformStore(f.path);
    store.addRoomMember(f.r.roomId,"alice","bob",RoomRole.EDITOR);
    const recovered=new TaskHandoffQueue(store,()=>{},Date.now,undefined,store);
    assert.throws(()=>recovered.readExecutionRecord(f.a,"alice",f.out),status(404));
    assert.throws(()=>recovered.readExecutionRecord(f.b,"bob",f.incoming),status(404));
    assert.equal(store.readHandoffExecution(f.out)?.status,"revoked");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"revoked");
    assert.equal(recovered.readExecutionRecord(f.d,"bob",f.unrelated).status,"completed");
    assert.equal(recovered.readExecutionRecord(f.e,"charlie",f.unrelatedMember).status,"completed");
  } finally {store.close();rmSync(f.root,{recursive:true,force:true});}
});

test("membership removal and handoff revocation commit atomically on a SQLite write abort",()=>{
  const f=fixture();let store=f.store;
  try {
    store.database.exec("CREATE TRIGGER fail_handoff_member_revocation BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='revoked' BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END;");
    assert.throws(()=>store.removeRoomMember(f.r.roomId,"alice","bob"),/synthetic rollback/);
    assert.equal(store.requireRoomRole(f.r.roomId,"bob",new Set([RoomRole.EDITOR])),RoomRole.EDITOR);
    assert.equal(store.getSessionInternal(f.b)?.messagingEnabled,true);
    assert.equal(store.readHandoffExecution(f.out)?.status,"completed");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"running");
    store.database.exec("DROP TRIGGER fail_handoff_member_revocation");
    store.close();store=new SQLitePlatformStore(f.path);
    assert.equal(store.requireRoomRole(f.r.roomId,"bob",new Set([RoomRole.EDITOR])),RoomRole.EDITOR);
    assert.equal(store.readHandoffExecution(f.out)?.status,"completed");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"unverified");
  } finally {store.close();rmSync(f.root,{recursive:true,force:true});}
});

test("editor-to-viewer downgrade durably revokes both handoff directions before restart and promotion",()=>{
  const f=fixture();let store=f.store;
  try {
    // Normalized IDs must select the same durable room/member as domain validation.
    store.addRoomMember(` ${f.r.roomId} `,"alice"," bob ",RoomRole.VIEWER);
    assert.equal(store.getSessionInternal(f.b)?.messagingEnabled,false);
    store.close();store=new SQLitePlatformStore(f.path);
    store.addRoomMember(f.r.roomId,"alice","bob",RoomRole.EDITOR);
    const recovered=new TaskHandoffQueue(store,()=>{},Date.now,undefined,store);
    assert.throws(()=>recovered.readExecutionRecord(f.a,"alice",f.out),status(404));
    assert.throws(()=>recovered.readExecutionRecord(f.b,"bob",f.incoming),status(404));
    assert.equal(store.readHandoffExecution(f.out)?.status,"revoked");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"revoked");
    assert.equal(recovered.readExecutionRecord(f.d,"bob",f.unrelated).status,"completed");
    assert.equal(recovered.readExecutionRecord(f.e,"charlie",f.unrelatedMember).status,"completed");
  } finally {store.close();rmSync(f.root,{recursive:true,force:true});}
});

test("editor downgrade, consent withdrawal and receipt revocation roll back together on a SQLite abort",()=>{
  const f=fixture();let store=f.store;
  try {
    store.database.exec("CREATE TRIGGER fail_handoff_downgrade_revocation BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='revoked' BEGIN SELECT RAISE(ABORT,'synthetic downgrade rollback'); END;");
    assert.throws(()=>store.addRoomMember(f.r.roomId,"alice","bob",RoomRole.VIEWER),/synthetic downgrade rollback/);
    assert.equal(store.requireRoomRole(f.r.roomId,"bob",new Set([RoomRole.EDITOR])),RoomRole.EDITOR);
    assert.equal(store.getSessionInternal(f.b)?.messagingEnabled,true);
    assert.equal(store.readHandoffExecution(f.out)?.status,"completed");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"running");
    const consent=store.database.prepare("SELECT messaging_enabled FROM agent_sessions WHERE session_id=?").get(f.b);
    assert.equal(consent?.messaging_enabled,1);
    store.database.exec("DROP TRIGGER fail_handoff_downgrade_revocation");
    store.close();store=new SQLitePlatformStore(f.path);
    assert.equal(store.requireRoomRole(f.r.roomId,"bob",new Set([RoomRole.EDITOR])),RoomRole.EDITOR);
    assert.equal(store.readHandoffExecution(f.out)?.status,"completed");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"unverified");
    store.addRoomMember(f.r.roomId,"alice","bob",RoomRole.VIEWER);
    assert.equal(store.readHandoffExecution(f.out)?.status,"revoked");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"revoked");
  } finally {store.close();rmSync(f.root,{recursive:true,force:true});}
});

test("ordinary room membership adds and editor reaffirmation do not revoke valid handoff receipts",()=>{
  const f=fixture();let store=f.store;
  try {
    store.addWorkspaceMember(store.getRoom(f.r.roomId,"alice").workspaceId,"alice","dana",WorkspaceRole.VIEWER);
    store.addRoomMember(f.r.roomId,"alice","dana",RoomRole.VIEWER);
    store.addRoomMember(f.r.roomId,"alice","dana",RoomRole.VIEWER);
    store.addRoomMember(f.r.roomId,"alice","bob",RoomRole.EDITOR);
    store.close();store=new SQLitePlatformStore(f.path);
    const recovered=new TaskHandoffQueue(store,()=>{},Date.now,undefined,store);
    assert.equal(recovered.readExecutionRecord(f.a,"alice",f.out).status,"completed");
    assert.equal(recovered.readExecutionRecord(f.b,"bob",f.incoming).status,"unverified");
    assert.equal(recovered.readExecutionRecord(f.e,"charlie",f.unrelatedMember).status,"completed");
  } finally {store.close();rmSync(f.root,{recursive:true,force:true});}
});


test("successful explicit owner consent withdrawal survives process loss before local queue cleanup and later opt-in",()=>{
  const f=fixture();let store=f.store;
  try {
    assert.throws(()=>store.withdrawAgentMessagingConsent(f.b,"alice"),status(403));
    assert.equal(store.readHandoffExecution(f.out)?.status,"completed");
    const disabled=store.withdrawAgentMessagingConsent(` ${f.b} `,"bob");assert.equal(disabled.messagingEnabled,false);
    // No queue suppression call: simulate host loss immediately after DB commit.
    store.close();store=new SQLitePlatformStore(f.path);
    for (const [id,owner] of [[f.a,"alice"],[f.b,"bob"]]) {
      store.updateAgentSessionStatus(id,owner,SessionStatus.CONNECTING);
      store.updateAgentSessionStatus(id,owner,SessionStatus.READY);
      store.setAgentMessaging(id,owner,true);
    }
    const recovered=new TaskHandoffQueue(store,()=>{},Date.now,undefined,store);
    assert.throws(()=>recovered.readExecutionRecord(f.a,"alice",f.out),status(404));
    assert.throws(()=>recovered.readExecutionRecord(f.b,"bob",f.incoming),status(404));
    assert.equal(store.readHandoffExecution(f.out)?.status,"revoked");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"revoked");
    assert.equal(recovered.readExecutionRecord(f.d,"bob",f.unrelated).status,"completed");
    assert.equal(recovered.readExecutionRecord(f.e,"charlie",f.unrelatedMember).status,"completed");
    assert.equal(execution(recovered,f.b,f.a,"bob","alice",true).length,36);
  }finally{store.close();rmSync(f.root,{recursive:true,force:true});}
});

test("failed explicit withdrawal blocks direct callers locally without unrelated task invalidation or silent durable writes",()=>{
  const f=fixture();const store=f.store;
  try {
    const stableAuthority=store.captureHandoffAuthorityRevision(f.c,f.d);
    store.database.exec("CREATE TRIGGER fail_explicit_withdrawal BEFORE UPDATE ON handoff_execution_records WHEN NEW.status='revoked' BEGIN SELECT RAISE(ABORT,'synthetic-private-storage-fault'); END;");
    assert.throws(()=>store.withdrawAgentMessagingConsent(f.b,"bob"),error=>status(503)(error)&&!String(error).includes("synthetic-private"));
    assert.equal(store.hasPendingMessagingWithdrawal(f.b),true);
    assert.equal(store.getSessionInternal(f.b)?.messagingEnabled,true,"last committed consent projection stays unchanged on rollback");
    assert.equal(store.readHandoffExecution(f.out)?.status,"completed");
    store.database.exec("DROP TRIGGER fail_explicit_withdrawal");
    assert.throws(()=>store.setAgentMessaging(f.b,"bob",true),status(503));
    assert.throws(()=>store.sendAgentMessage(f.a,f.b,"alice","Denied"),status(503));
    assert.throws(()=>store.sendAgentMessage(f.b,f.a,"bob","Denied"),status(503));
    assert.throws(()=>f.q.readExecutionRecord(f.a,"alice",f.out),status(404));
    assert.throws(()=>f.q.readExecutionRecord(f.b,"bob",f.incoming),status(404));
    assert.deepEqual(f.q.list(f.b,"bob"),[]);
    // Even after storage heals, no deferred separate revocation write is allowed
    // before the explicit consent transaction retry.
    assert.equal(store.readHandoffExecution(f.out)?.status,"completed");
    assert.equal(store.readHandoffExecution(f.incoming)?.status,"running");
    assert.equal(store.captureHandoffAuthorityRevision(f.c,f.d),stableAuthority);
    assert.equal(f.q.readExecutionRecord(f.d,"bob",f.unrelated).status,"completed");
    assert.equal(f.q.readExecutionRecord(f.e,"charlie",f.unrelatedMember).status,"completed");
    assert.equal(store.sendAgentMessage(f.c,f.d,"alice","Unaffected").body,"Unaffected");
    assert.equal(store.withdrawAgentMessagingConsent(f.b,"bob").messagingEnabled,false);
    assert.equal(store.hasPendingMessagingWithdrawal(f.b),false);
    assert.equal(store.readHandoffExecution(f.out)?.status,"revoked");
    store.setAgentMessaging(f.b,"bob",true);
    assert.throws(()=>f.q.readExecutionRecord(f.a,"alice",f.out),status(404));
  }finally{store.close();rmSync(f.root,{recursive:true,force:true});}
});

// Internal false state has no explicit user intent: preserve recovery metadata.
test("ordinary internal consent shutdown does not tombstone durable handoff records",()=>{
  const f=fixture();let store=f.store;
  try {
    store.setAgentMessaging(f.b,"bob",false);
    store.close();store=new SQLitePlatformStore(f.path);
    const recovered=new TaskHandoffQueue(store,()=>{},Date.now,undefined,store);
    assert.equal(recovered.readExecutionRecord(f.a,"alice",f.out).status,"completed");
    assert.equal(recovered.readExecutionRecord(f.b,"bob",f.incoming).status,"unverified");
  }finally{store.close();rmSync(f.root,{recursive:true,force:true});}
});
