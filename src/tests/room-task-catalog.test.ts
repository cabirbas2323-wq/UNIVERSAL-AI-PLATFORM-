import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { GLOBAL_ROOM_TASK_LIMIT, ROOM_TASK_LIMIT, parseRoomTaskCreate, parseRoomTaskUpdate, type RoomTask } from "../platform/room-task-contract.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { SQLitePlatformStore, matchesPlatformSchema, platformSchemaVersion, validateRoomTaskCatalog } from "../platform/sqlite.js";
import { createLocalSQLiteSnapshot, validateLocalSQLiteSnapshot } from "../platform/sqlite-snapshot.js";

const status=(code:number)=>(error:unknown)=>typeof error==="object"&&error!==null&&"statusCode" in error&&error.statusCode===code;
const marker="synthetic-private-task-should-not-echo";
function fixture(store:InMemoryPlatformStore){
  const ws=store.createWorkspace("Task fixture","alice"),room=store.createRoom(ws.workspaceId,"alice","Shared room"),other=store.createRoom(ws.workspaceId,"alice","Other room");
  store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
  store.addWorkspaceMember(ws.workspaceId,"alice","carol",WorkspaceRole.VIEWER);
  store.addWorkspaceMember(ws.workspaceId,"alice","outside-room",WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
  store.addRoomMember(room.roomId,"alice","carol",RoomRole.VIEWER);
  return {ws,room,other};
}

test("task contract accepts only bounded single-line title and exact data fields, safe revisions and booleans",()=>{
  assert.deepEqual(parseRoomTaskCreate({title:"  Görev 😀  "}),{title:"Görev 😀"});
  assert.deepEqual(parseRoomTaskUpdate({expectedRevision:1,completed:false}),{expectedRevision:1,completed:false});
  assert.deepEqual(parseRoomTaskUpdate({expectedRevision:2,title:" next ",completed:true}),{expectedRevision:2,title:"next",completed:true});
  for(const title of [null,0,[],{},new String("bad"),"","   ","a".repeat(201),"x\n","\tX","x\x00secret",marker+"\u202e",marker+"\u2066","x\ud800","x\u2029"])
    assert.throws(()=>parseRoomTaskCreate({title}),e=>status(400)(e)&&!String(e).includes(marker));
  for(const input of [null,[],{}, {title:"x",actorUserId:marker},{title:"x",completed:false},{title:"x",taskId:randomUUID()},
     {title:"x",roomId:"forged"},{title:"x",__proto__: {title:"other"}}])
    assert.throws(()=>parseRoomTaskCreate(input),status(400));
  for(const input of [null,[],{}, {title:"x"},{expectedRevision:1},{expectedRevision:0,title:"x"},
    {expectedRevision:NaN,completed:true},{expectedRevision:1.5,completed:true},{expectedRevision:Infinity,completed:true},
    {expectedRevision:Number.MAX_SAFE_INTEGER+1,title:"x"},{expectedRevision:"1",completed:true},
    {expectedRevision:1,completed:1},{expectedRevision:1,completed:undefined},{expectedRevision:1,title:undefined},
    {expectedRevision:1,title:"x",actor:marker},{expectedRevision:1,title:"x",taskId:randomUUID()}])
    assert.throws(()=>parseRoomTaskUpdate(input),status(400));
  let getterCalled=false;const getter={get title(){getterCalled=true;return "evil";}};
  assert.throws(()=>parseRoomTaskCreate(getter),status(400));
  assert.throws(()=>parseRoomTaskUpdate(new Proxy({expectedRevision:1,title:"x"},{get(){getterCalled=true;throw Error(marker);}})),status(400));
  assert.equal(getterCalled,false);
});

test("room and workspace scope, no active provider required, exact revision CAS and independent returned records",()=>{
  const store=new InMemoryPlatformStore(),{ws,room,other}=fixture(store),r=room.roomId;
  assert.deepEqual(store.listRoomTasks(r,"carol"),{roomId:r,tasks:[]});
  assert.equal(store.listRoomSessions(r,"alice").length,0);
  const task=store.createRoomTask(r,"alice",{title:"Example"}),check=store.createRoomTask(r,"bob",{title:"Editor checklist"});
  assert.match(task.taskId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(task,{taskId:task.taskId,roomId:r,title:"Example",completed:false,revision:1,createdAt:task.createdAt,updatedAt:task.createdAt});
  assert.equal(new Date(task.createdAt).toISOString(),task.createdAt);
  const otherTask=store.createRoomTask(other.roomId,"alice",{title:marker});
  assert.deepEqual(store.listRoomTasks(r,"carol").tasks.map(x=>x.taskId).sort(),[task.taskId,check.taskId].sort());
  assert.doesNotMatch(JSON.stringify(store.listRoomTasks(r,"alice")),new RegExp(marker));
  for(const who of ["carol","outside-room","outsider"]){
    assert.throws(()=>store.createRoomTask(r,who,{title:"denied"}),status(403));
    assert.throws(()=>store.updateRoomTask(r,who,task.taskId,{expectedRevision:1,completed:true}),status(403));
  }
  for(const who of ["outside-room","outsider"])
    assert.throws(()=>store.listRoomTasks(r,who),status(403));
  for(const id of [otherTask.taskId,randomUUID()]){
    assert.throws(()=>store.updateRoomTask(r,"alice",id,{expectedRevision:1,title:"foreign"}),
      e=>status(404)(e)&&!String(e).includes(id)&&!String(e).includes(marker));
  }
  const completed=store.updateRoomTask(r,"bob",task.taskId,{expectedRevision:1,completed:true,title:"renamed"});
  assert.equal(completed.revision,2);assert.equal(completed.completed,true);assert.equal(completed.title,"renamed");
  assert.equal(completed.createdAt,task.createdAt);assert.ok(completed.updatedAt>=task.updatedAt);
  assert.deepEqual(store.updateRoomTask(r,"alice",task.taskId,{expectedRevision:2,completed:true}),completed);
  assert.throws(()=>store.updateRoomTask(r,"bob",task.taskId,{expectedRevision:1,completed:true}),status(409));
  const reopened=store.updateRoomTask(r,"alice",task.taskId,{expectedRevision:2,completed:false});
  assert.equal(reopened.revision,3);assert.equal(reopened.completed,false);
  (reopened as {title:string}).title="mutation of projection";
  (store.listRoomTasks(r,"carol").tasks[0] as {title:string}).title="mutation of list";
  assert.equal(store.listRoomTasks(r,"carol").tasks.find(x=>x.taskId===task.taskId)?.title,"renamed");
  assert.deepEqual(store.listRoomTasks(other.roomId,"alice").tasks,[otherTask]);
  // Current workspace write role may be revoked independently of room role.
  store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.VIEWER);
  assert.equal(store.listRoomTasks(r,"bob").tasks.length,2);
  assert.throws(()=>store.createRoomTask(r,"bob",{title:"blocked"}),status(403));
  assert.throws(()=>store.updateRoomTask(r,"bob",task.taskId,{expectedRevision:3,completed:true}),status(403));
  store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
  store.addRoomMember(r,"alice","bob",RoomRole.VIEWER);
  assert.throws(()=>store.updateRoomTask(r,"bob",task.taskId,{expectedRevision:3,completed:true}),status(403));
  store.removeRoomMember(r,"alice","bob");
  assert.throws(()=>store.listRoomTasks(r,"bob"),status(403));
  // Scope remains local metadata; no AI created or run by any operation.
  assert.equal(store.listRoomSessions(r,"alice").length,0);
});

test("per-room and global task counts are bounded, snapshot restore rejects malformed records before mutating live state",()=>{
  const store=new InMemoryPlatformStore(),ws=store.createWorkspace("Capacity","owner");
  const rooms=Array.from({length:GLOBAL_ROOM_TASK_LIMIT/ROOM_TASK_LIMIT+1},(_,i)=>store.createRoom(ws.workspaceId,"owner","room"+i));
  for(let n=0;n<rooms.length-1;n++)
    for(let i=0;i<ROOM_TASK_LIMIT;i++)store.createRoomTask(rooms[n].roomId,"owner",{title:"task "+i});
  assert.equal(store.exportSnapshot().roomTasks?.length,GLOBAL_ROOM_TASK_LIMIT);
  for(const r of [rooms[0],rooms.at(-1)!])
    assert.throws(()=>store.createRoomTask(r.roomId,"owner",{title:"over capacity"}),status(429));
  const snapshot=store.exportSnapshot(),record=snapshot.roomTasks![0],authority=store.captureActionAuthorityRevision(record.roomId,"owner");
  for(const tasks of [[{...record,roomId:"missing"}],[{...record,title:"not\ncanonical"}],[{...record,updatedAt:"2000-01-01T00:00:00.000Z"}],
      [{...record,revision:0}],[{...record,taskId:"fake"}],[{...record,completed:0}],[{...record,extra:marker}],[record,record],
      Array.from({length:ROOM_TASK_LIMIT+1},()=>({...record,taskId:randomUUID()})),
      Array(1),null]){
    assert.throws(()=>store.restoreSnapshot({...snapshot,roomTasks:tasks as RoomTask[]}),
      e=>String(e).includes("Invalid room task catalog metadata")&&!String(e).includes(marker));
    assert.equal(store.listRoomTasks(record.roomId,"owner").tasks.length,ROOM_TASK_LIMIT);
    assert.equal(store.captureActionAuthorityRevision(record.roomId,"owner"),authority);
  }
  const limited=new InMemoryPlatformStore();
  limited.restoreSnapshot({...snapshot,roomTasks:[{...record,revision:Number.MAX_SAFE_INTEGER}]});
  assert.throws(()=>limited.updateRoomTask(record.roomId,"owner",record.taskId,{expectedRevision:Number.MAX_SAFE_INTEGER,completed:true}),status(409));
});

test("SQLite tasks write before memory publication, survive reopen and backup, transaction rollback preserves unrelated authority",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-task-sqlite-")),path=join(dir,"store.sqlite"),backup=join(dir,"backup.sqlite");
  let store=new SQLitePlatformStore(path);
  try {
    const {room,other}=fixture(store),r=room.roomId;
    assert.equal(platformSchemaVersion(store.database),8);assert.equal(matchesPlatformSchema(store.database,8),true);
    const stable=store.captureActionAuthorityRevision(other.roomId,"alice");
    store.database.exec(`CREATE TRIGGER fail_task BEFORE INSERT ON room_tasks BEGIN SELECT RAISE(ABORT,'${marker}'); END;`);
    assert.throws(()=>store.createRoomTask(r,"alice",{title:"failed"}),e=>status(503)(e)&&!String(e).includes(marker));
    assert.deepEqual(store.listRoomTasks(r,"alice").tasks,[]);assert.equal(store.captureActionAuthorityRevision(other.roomId,"alice"),stable);
    store.database.exec("DROP TRIGGER fail_task");
    store.database.exec("CREATE TRIGGER wrong_task AFTER INSERT ON room_tasks BEGIN UPDATE room_tasks SET title='wrong' WHERE task_id=NEW.task_id; END;");
    assert.throws(()=>store.createRoomTask(r,"alice",{title:"expected"}),status(503));
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM room_tasks").get()?.n,0);
    store.database.exec("DROP TRIGGER wrong_task");
    const entry=store.createRoomTask(r,"bob",{title:"Persisted"}),separate=store.createRoomTask(other.roomId,"alice",{title:"Separate"});
    store.database.exec(`CREATE TRIGGER fail_task_edit BEFORE UPDATE ON room_tasks BEGIN SELECT RAISE(ABORT,'${marker}'); END;`);
    assert.throws(()=>store.updateRoomTask(r,"alice",entry.taskId,{expectedRevision:1,completed:true}),e=>status(503)(e)&&!String(e).includes(marker));
    assert.deepEqual(store.listRoomTasks(r,"alice").tasks,[entry]);
    assert.equal(store.captureActionAuthorityRevision(other.roomId,"alice"),stable);
    store.database.exec("DROP TRIGGER fail_task_edit");
    store.database.exec("CREATE TRIGGER wrong_task_edit AFTER UPDATE ON room_tasks BEGIN UPDATE room_tasks SET title='wrong' WHERE task_id=NEW.task_id; END;");
    assert.throws(()=>store.updateRoomTask(r,"alice",entry.taskId,{expectedRevision:1,completed:true}),status(503));
    assert.deepEqual(store.listRoomTasks(r,"alice").tasks,[entry]);
    assert.equal(store.database.prepare("SELECT title FROM room_tasks WHERE task_id=?").get(entry.taskId)?.title,entry.title);
    store.database.exec("DROP TRIGGER wrong_task_edit");
    const saved=store.updateRoomTask(r,"alice",entry.taskId,{expectedRevision:1,completed:true});
    const ws=store.getRoom(r,"alice").workspaceId;
    // Unrelated snapshot operations do not delete/overwrite dedicated task rows.
    store.createRoom(ws,"alice","third");store.updateRoomProfile(r,"alice",{expectedRevision:0,name:"Renamed",description:""});
    validateRoomTaskCatalog(store.database);assert.equal(createLocalSQLiteSnapshot(path,backup).schemaVersion,8);store.close();
    for(const location of [backup,path]) {
      store=new SQLitePlatformStore(location);
      assert.deepEqual(store.listRoomTasks(r,"carol").tasks,[saved]);
      assert.deepEqual(store.listRoomTasks(other.roomId,"alice").tasks,[separate]);
      assert.throws(()=>store.updateRoomTask(r,"bob",entry.taskId,{expectedRevision:1,completed:false}),status(409));
      assert.equal(store.updateRoomTask(r,"bob",entry.taskId,{expectedRevision:2,completed:false}).revision,3);
      store.close();
    }
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("v5 to v8 task migration is additive, interrupted migration rolls back, previous data and standalone v5 backup survive",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-task-v5-")),path=join(dir,"store.sqlite"),backup=join(dir,"legacy.sqlite");
  let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);
  const originalExec=DatabaseSync.prototype.exec;
  function priorData(db:DatabaseSync) {
    const names=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migrations','room_tasks','room_private_notes','room_reference_links') ORDER BY name").all();
    return names.map(({name})=>[name,db.prepare(`SELECT * FROM ${String(name)}`).all().map(x=>JSON.stringify(x)).sort()]);
  }
  try {
    const {room}=fixture(store);
    store.updateRoomProfile(room.roomId,"alice",{expectedRevision:0,name:"Original",description:"Old profile"});
    store.addRoomRepository(room.roomId,"alice",{url:"https://github.com/example/project",kind:"repo"});
    store.createAgentSession(room.roomId,"alice","codex","Existing config");
    store.close();store=undefined;
    let db=new DatabaseSync(path);
    db.exec("DROP TABLE room_reference_links; DROP TABLE room_private_notes; DROP TABLE room_tasks; DELETE FROM schema_migrations WHERE version>5");
    assert.equal(platformSchemaVersion(db),5);assert.equal(matchesPlatformSchema(db,5),true);
    const before=priorData(db);db.close();
    assert.equal(createLocalSQLiteSnapshot(path,backup).schemaVersion,5);
    DatabaseSync.prototype.exec=function(this:DatabaseSync,sql:string){
      originalExec.call(this,sql);
      if(sql.includes("CREATE TABLE room_tasks")&&this.prepare("PRAGMA database_list").all().some(item=>item.file===path))
        throw new Error("synthetic interrupted task migration");
    };
    assert.throws(()=>new SQLitePlatformStore(path),/synthetic interrupted task migration/);
    DatabaseSync.prototype.exec=originalExec;
    db=new DatabaseSync(path);assert.equal(platformSchemaVersion(db),5);assert.equal(matchesPlatformSchema(db,5),true);
    assert.deepEqual(priorData(db),before);db.close();
    store=new SQLitePlatformStore(path);assert.equal(platformSchemaVersion(store.database),8);assert.equal(matchesPlatformSchema(store.database),true);
    assert.deepEqual(priorData(store.database),before);assert.deepEqual(store.listRoomTasks(room.roomId,"alice").tasks,[]);
    assert.equal(store.createRoomTask(room.roomId,"alice",{title:"Migrated"}).revision,1);
    assert.equal(validateLocalSQLiteSnapshot(backup).schemaVersion,5);
  }finally{DatabaseSync.prototype.exec=originalExec;store?.close();rmSync(dir,{recursive:true,force:true});}
});

test("corrupt task metadata fails read-only snapshot and reopen before unrelated handoff recovery writes",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-task-invalid-")),path=join(dir,"store.sqlite"),backup=join(dir,"rejected.sqlite");
  let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);
  try {
    const {room,other}=fixture(store),r=room.roomId;
    const entry=store.createRoomTask(r,"alice",{title:"fixture"});
    const sender=store.createAgentSession(r,"alice","codex","Sender"),receiver=store.createAgentSession(r,"bob","codex","Receiver");
    const id=randomUUID(),requestId=randomUUID();
    assert.equal(store.reserveHandoffExecution({taskId:id,roomId:r,senderSessionId:sender.sessionId,recipientSessionId:receiver.sessionId,
      recipientOwnerUserId:"bob",clientRequestId:requestId,expiresAt:Date.now()+60_000}),true);
    store.attachHandoffPromptRun(id,requestId,randomUUID());
    const insert=store.database.prepare("INSERT INTO room_tasks(task_id,room_id,title,completed,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?)"),now=new Date().toISOString();
    assert.throws(()=>insert.run(randomUUID(),"missing-room","orphan",0,1,now,now),/FOREIGN KEY/);
    // A control in otherwise SQL-valid text requires domain validation.
    insert.run(randomUUID(),other.roomId,marker+"\n",0,1,now,now);
    assert.equal(store.database.prepare("PRAGMA integrity_check(1)").get()?.integrity_check,"ok");
    assert.throws(()=>validateRoomTaskCatalog(store!.database),/Invalid room task catalog metadata/);
    assert.throws(()=>createLocalSQLiteSnapshot(path,backup),e=>String(e).includes("integrity")&&!String(e).includes(marker));
    assert.equal(existsSync(backup),false);
    store.close();store=undefined;
    assert.throws(()=>new SQLitePlatformStore(path),e=>String(e).includes("Invalid room task catalog metadata")&&!String(e).includes(marker));
    const db=new DatabaseSync(path);
    try {
      assert.equal(db.prepare("SELECT status FROM handoff_execution_records WHERE task_id=?").get(id)?.status,"running");
      db.exec("PRAGMA foreign_keys=ON");
      db.prepare("DELETE FROM room_tasks WHERE room_id=?").run(other.roomId);
      for(let i=0;i<ROOM_TASK_LIMIT;i++)db.prepare("INSERT INTO room_tasks VALUES(?,?,?,?,?,?,?)").run(randomUUID(),r,"overflow "+i,0,1,now,now);
      assert.throws(()=>validateRoomTaskCatalog(db),/Invalid room task catalog metadata/);
      db.prepare("DELETE FROM room_tasks WHERE room_id=? AND task_id!=?").run(r,entry.taskId);
      validateRoomTaskCatalog(db);
      db.prepare("DELETE FROM rooms WHERE room_id=?").run(r);
      assert.equal(db.prepare("SELECT task_id FROM room_tasks WHERE task_id=?").get(entry.taskId),undefined);
      assert.equal(db.prepare("PRAGMA foreign_key_check").get(),undefined);
    }finally{db.close();}
  }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
});
