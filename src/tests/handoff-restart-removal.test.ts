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
