import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { InMemoryPlatformStore } from "../platform/store.js";
import { SQLitePlatformStore, validateRoomNoteCatalog, matchesPlatformSchema, platformSchemaVersion } from "../platform/sqlite.js";
import { createLocalSQLiteSnapshot, validateLocalSQLiteSnapshot } from "../platform/sqlite-snapshot.js";
import { RoomRole, WorkspaceRole, PlatformError, SessionStatus } from "../platform/models.js";
import { GLOBAL_ROOM_NOTE_LIMIT, ROOM_NOTE_PER_ACTOR_LIMIT, ROOM_NOTE_PER_ROOM_LIMIT, type RoomNoteRecord } from "../platform/room-note-contract.js";

const status=(code:number)=>(e:unknown)=>e instanceof PlatformError&&e.statusCode===code;
const blank=(roomId:string)=>({roomId,text:"",revision:0,updatedAt:null});
function fixture(store:InMemoryPlatformStore) {
  const owner="note-owner",editor="note-editor",viewer="note-viewer",nonmember="note-nonmember";
  const ws=store.createWorkspace("Note fixture",owner),room=store.createRoom(ws.workspaceId,owner,"Main"),other=store.createRoom(ws.workspaceId,owner,"Other");
  for(const [actor,role] of [[editor,WorkspaceRole.EDITOR],[viewer,WorkspaceRole.VIEWER],[nonmember,WorkspaceRole.EDITOR]] as const)
    store.addWorkspaceMember(ws.workspaceId,owner,actor,role);
  store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
  return {owner,editor,viewer,nonmember,ws,room,other};
}
test("private notes are actor/room local, explicit revision edits, viewer own history, membership revoke and rejoin",()=>{
  const store=new InMemoryPlatformStore(),f=fixture(store),r=f.room.roomId;
  const original=store.exportSnapshot(),authority=store.captureActionAuthorityRevision(r,f.editor);
  assert.deepEqual(store.getRoomNote(r,f.editor),blank(r));
  assert.deepEqual(store.updateRoomNote(r,f.editor,{expectedRevision:0,text:""}),blank(r));
  assert.deepEqual(store.exportSnapshot(),original,"GET and absent empty submit create no note");
  const note=store.updateRoomNote(r,f.editor,{expectedRevision:0,text:"  First\r\n\tline  "});
  assert.deepEqual(note,{roomId:r,text:"  First\n\tline  ",revision:1,updatedAt:note.updatedAt});
  assert.ok(note.updatedAt);assert.deepEqual(Object.keys(note).sort(),["revision","roomId","text","updatedAt"]);
  assert.equal(store.captureActionAuthorityRevision(r,f.editor),authority);
  assert.deepEqual(store.getRoomNote(r,f.owner),blank(r));assert.deepEqual(store.getRoomNote(r,f.viewer),blank(r));
  assert.throws(()=>store.getRoomNote(r,f.nonmember),status(403));assert.throws(()=>store.getRoomNote(f.other.roomId,f.editor),status(403));
  const own=store.updateRoomNote(r,f.owner,{expectedRevision:0,text:"Owner distinct"});
  assert.deepEqual(store.getRoomNote(r,f.editor),note);assert.deepEqual(store.getRoomNote(r,f.owner),own);
  assert.throws(()=>store.updateRoomNote(r,f.viewer,{expectedRevision:0,text:"Denied"}),status(403));
  assert.throws(()=>store.updateRoomNote(r,f.editor,{expectedRevision:0,text:note.text}),status(409));
  assert.deepEqual(store.updateRoomNote(r,f.editor,{expectedRevision:1,text:note.text}),note);
  const cleared=store.updateRoomNote(r,f.editor,{expectedRevision:1,text:""});
  assert.equal(cleared.revision,2);assert.equal(cleared.text,"");assert.ok(cleared.updatedAt);
  assert.throws(()=>store.updateRoomNote(r,f.editor,{expectedRevision:0,text:"Stale recreate"}),status(409));
  const again=store.updateRoomNote(r,f.editor,{expectedRevision:2,text:"Private history"});
  store.addRoomMember(r,f.owner,f.editor,RoomRole.VIEWER);
  assert.deepEqual(store.getRoomNote(r,f.editor),again);
  assert.throws(()=>store.updateRoomNote(r,f.editor,{expectedRevision:3,text:"Denied"}),status(403));
  store.addRoomMember(r,f.owner,f.editor,RoomRole.EDITOR);
  store.addWorkspaceMember(f.ws.workspaceId,f.owner,f.editor,WorkspaceRole.VIEWER);
  assert.deepEqual(store.getRoomNote(r,f.editor),again);
  assert.throws(()=>store.updateRoomNote(r,f.editor,{expectedRevision:3,text:"Denied"}),status(403));
  store.addWorkspaceMember(f.ws.workspaceId,f.owner,f.editor,WorkspaceRole.EDITOR);
  store.removeRoomMember(r,f.owner,f.editor);
  assert.throws(()=>store.getRoomNote(r,f.editor),status(403));assert.deepEqual(store.getRoomNote(r,f.owner),own);
  store.addRoomMember(r,f.owner,f.editor,RoomRole.EDITOR);
  assert.deepEqual(store.getRoomNote(r,f.editor),again,"same actor rejoin recovers own local text");
  assert.equal(store.listRoomSessions(r,f.owner).length,0);
});

test("strict text/revision/scope and internal snapshot validation refuse malformed values without reading getters",()=>{
  const store=new InMemoryPlatformStore(),f=fixture(store),r=f.room.roomId;
  const good={expectedRevision:0,text:"ok"},getter={...good,get text():string{throw Error("getter executed");}},
    proxy=new Proxy({}, {ownKeys(){throw Error("proxy executed");}});
  const original=store.exportSnapshot();
  for(const raw of [
    {...good,text:"x".repeat(4001)},{...good,text:"x\r"}, {...good,text:"\u0000"}, {...good,text:"\u202eX"},
    {...good,text:"\ud800"}, {...good,text:"\u2028"},{...good,actorId:f.owner},{...good,roomId:f.other.roomId},
    {...good,expectedRevision:-1},{...good,expectedRevision:1.5},{...good,expectedRevision:Number.MAX_SAFE_INTEGER+1},
    {...good,expectedRevision:"0"},{...good,text:null},{...good,[Symbol()]:1},Object.defineProperty({...good},"hidden",{value:true}),
    getter,proxy,[],null,{},
  ]) assert.throws(()=>store.updateRoomNote(r,f.editor,raw),status(400));
  for(const id of [" room","..","a/b","a\\b","x".repeat(129),"\u202e"])
    assert.throws(()=>store.getRoomNote(id,f.editor),status(400));
  assert.deepEqual(store.exportSnapshot(),original);
  const note=store.updateRoomNote(r,f.editor,{expectedRevision:0,text:"  \n\t"});
  assert.equal(note.text,"  \n\t");
  const state=store.exportSnapshot(),before=store.captureActionAuthorityRevision(r,f.editor);
  const record=state.roomNotes![0];
  for(const records of [[{...record,text:"secret\r"}],[{...record,roomId:"absent"}],[{...record,actorId:" bad"}],[{...record,revision:0}],
    [{...record,updatedAt:"bad"}],[record,record]]) {
    assert.throws(()=>store.restoreSnapshot({...state,roomNotes:records}),e=>String(e).includes("Invalid private room note metadata")&&!String(e).includes("secret"));
    assert.deepEqual(store.getRoomNote(r,f.editor),note);
    assert.equal(store.captureActionAuthorityRevision(r,f.editor),before);
  }
});

test("notes have bounded per-room, per-actor and global capacity; empty existing rows retain stale protection",()=>{
  const store=new InMemoryPlatformStore(),f=fixture(store),r=f.room.roomId,time=new Date().toISOString();
  const rooms=[f.room,...Array.from({length:ROOM_NOTE_PER_ACTOR_LIMIT},(_,i)=>store.createRoom(f.ws.workspaceId,f.owner,"Room "+i))];
  const base=store.exportSnapshot();
  const make=(roomId:string,actorId:string):RoomNoteRecord=>({roomId,actorId,text:"",revision:1,updatedAt:time});
  store.restoreSnapshot({...base,roomNotes:Array.from({length:ROOM_NOTE_PER_ROOM_LIMIT},(_,i)=>make(r,"former-room-"+i))});
  assert.throws(()=>store.updateRoomNote(r,f.owner,{expectedRevision:0,text:"Too many"}),status(429));
  assert.deepEqual(store.getRoomNote(r,f.owner),blank(r));
  store.restoreSnapshot({...base,roomNotes:rooms.slice(1).map(room=>make(room.roomId,f.owner))});
  assert.throws(()=>store.updateRoomNote(r,f.owner,{expectedRevision:0,text:"Too many"}),status(429));
  const full=Array.from({length:GLOBAL_ROOM_NOTE_LIMIT},(_,i)=>make(rooms[Math.floor(i/ROOM_NOTE_PER_ROOM_LIMIT)].roomId,"former-"+i));
  store.restoreSnapshot({...base,roomNotes:full});
  const available=rooms.at(-1)!.roomId;
  assert.throws(()=>store.updateRoomNote(available,f.owner,{expectedRevision:0,text:"Too many"}),status(429));
  assert.deepEqual(store.updateRoomNote(available,f.owner,{expectedRevision:0,text:""}),blank(available));
  assert.throws(()=>store.restoreSnapshot({...base,roomNotes:[...full,make(available,f.owner)]}),/Invalid private room note metadata/);
  assert.equal(store.exportSnapshot().roomNotes!.length,GLOBAL_ROOM_NOTE_LIMIT);
});

test("SQLite private note CAS, exact readback, rollback, unrelated snapshots, backup and reopen preserve actor isolation",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-note-sqlite-")),path=join(dir,"notes.sqlite"),backup=join(dir,"backup.sqlite");
  let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);
  try{
    const f=fixture(store),r=f.room.roomId;
    assert.equal(platformSchemaVersion(store.database),8);
    const sender=store.createAgentSession(r,f.owner,"local","Sender");store.updateAgentSessionStatus(sender.sessionId,f.owner,SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(sender.sessionId,f.owner,SessionStatus.READY);store.setAgentMessaging(sender.sessionId,f.owner,true);
    const stable=store.captureActionAuthorityRevision(r,f.owner,sender.sessionId);
    assert.deepEqual(store.getRoomNote(r,f.editor),blank(r));assert.deepEqual(store.updateRoomNote(r,f.editor,{expectedRevision:0,text:""}),blank(r));
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM room_private_notes").get()?.n,0);
    store.database.exec("CREATE TRIGGER fail_note_insert BEFORE INSERT ON room_private_notes BEGIN SELECT RAISE(ABORT,'private marker'); END");
    assert.throws(()=>store!.updateRoomNote(r,f.editor,{expectedRevision:0,text:"private marker"}),e=>status(503)(e)&&!String(e).includes("private marker"));
    assert.deepEqual(store.getRoomNote(r,f.editor),blank(r));assert.equal(store.captureActionAuthorityRevision(r,f.owner,sender.sessionId),stable);
    store.database.exec("DROP TRIGGER fail_note_insert");
    const saved=store.updateRoomNote(r,f.editor,{expectedRevision:0,text:"Private editor"});
    const owner=store.updateRoomNote(r,f.owner,{expectedRevision:0,text:"Private owner"});
    for(const trigger of [
      "CREATE TRIGGER fail_note_edit BEFORE UPDATE ON room_private_notes BEGIN SELECT RAISE(ABORT,'private marker'); END",
      "CREATE TRIGGER fail_note_edit AFTER UPDATE ON room_private_notes BEGIN UPDATE room_private_notes SET text='wrong' WHERE room_id=NEW.room_id AND actor_id=NEW.actor_id; END",
    ]){
      store.database.exec(trigger);
      assert.throws(()=>store!.updateRoomNote(r,f.editor,{expectedRevision:1,text:"Not saved"}),status(503));
      assert.deepEqual(store.getRoomNote(r,f.editor),saved);assert.deepEqual(store.getRoomNote(r,f.owner),owner);
      assert.equal(store.captureActionAuthorityRevision(r,f.owner,sender.sessionId),stable);
      assert.equal(store.database.prepare("SELECT text FROM room_private_notes WHERE room_id=? AND actor_id=?").get(r,f.editor)?.text,saved.text);
      store.database.exec("DROP TRIGGER fail_note_edit");
    }
    // Invalid UTF-8 text can be representable in SQLite; even if its decoded
    // replacement character equals the intended note, the exact bytes must differ.
    store.database.exec("CREATE TRIGGER wrong_note_utf8 AFTER UPDATE ON room_private_notes BEGIN UPDATE room_private_notes SET text=CAST(x'ff' AS TEXT) WHERE room_id=NEW.room_id AND actor_id=NEW.actor_id; END");
    assert.throws(()=>store!.updateRoomNote(r,f.editor,{expectedRevision:1,text:"\uFFFD"}),status(503));
    assert.deepEqual(store.getRoomNote(r,f.editor),saved);
    store.database.exec("DROP TRIGGER wrong_note_utf8");
    store.database.prepare("UPDATE room_private_notes SET text=? WHERE room_id=? AND actor_id=?").run("External",r,f.editor);
    assert.throws(()=>store!.updateRoomNote(r,f.editor,{expectedRevision:1,text:"Try"}),status(503));
    assert.throws(()=>store!.updateRoomNote(r,f.editor,{expectedRevision:1,text:saved.text}),status(503));
    store.database.prepare("UPDATE room_private_notes SET text=? WHERE room_id=? AND actor_id=?").run(saved.text,r,f.editor);
    const edited=store.updateRoomNote(r,f.editor,{expectedRevision:1,text:"\uFEFFPersisted editor🙂"});
    store.createRoom(f.ws.workspaceId,f.owner,"Unrelated");store.updateRoomProfile(r,f.owner,{expectedRevision:0,name:"Renamed",description:"Other metadata"});
    validateRoomNoteCatalog(store.database);
    const info=createLocalSQLiteSnapshot(path,backup);assert.equal(info.schemaVersion,8);assert.doesNotMatch(JSON.stringify(info),/Persisted editor|Private owner/);
    store.close();store=undefined;
    for(const location of [path,backup]){
      store=new SQLitePlatformStore(location);
      assert.deepEqual(store.getRoomNote(r,f.editor),edited);assert.deepEqual(store.getRoomNote(r,f.owner),owner);
      assert.deepEqual(store.getRoomNote(r,f.viewer),blank(r));assert.throws(()=>store!.updateRoomNote(r,f.editor,{expectedRevision:1,text:"Old"}),status(409));
      store.close();store=undefined;
    }
  }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
});

test("v6 to v8 private note migration preserves previous data and historical v6 backup; interrupted v7 rollback is atomic",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-note-v6-")),path=join(dir,"store.sqlite"),backup=join(dir,"legacy.sqlite");
  let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);const originalExec=DatabaseSync.prototype.exec;
  function previous(db:DatabaseSync){
    const names=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migrations','room_private_notes','room_reference_links') ORDER BY name").all();
    return names.map(({name})=>[name,db.prepare("SELECT * FROM "+String(name)).all().map(row=>JSON.stringify(row)).sort()]);
  }
  try{
    const f=fixture(store);
    store.updateRoomProfile(f.room.roomId,f.owner,{expectedRevision:0,name:"Existing",description:"Old"});
    store.addRoomRepository(f.room.roomId,f.owner,{url:"https://github.com/example/project",kind:"repo"});
    store.createRoomTask(f.room.roomId,f.owner,{title:"Existing task"});
    store.createAgentSession(f.room.roomId,f.owner,"local","Existing agent");
    store.close();store=undefined;
    let db=new DatabaseSync(path);db.exec("DROP TABLE room_reference_links; DROP TABLE room_private_notes; DELETE FROM schema_migrations WHERE version>6");
    assert.equal(platformSchemaVersion(db),6);assert.equal(matchesPlatformSchema(db,6),true);
    const prior=previous(db);db.close();
    assert.equal(createLocalSQLiteSnapshot(path,backup).schemaVersion,6);
    DatabaseSync.prototype.exec=function(this:DatabaseSync,sql:string){
      originalExec.call(this,sql);
      if(sql.includes("CREATE TABLE room_private_notes")&&this.prepare("PRAGMA database_list").all().some(item=>item.file===path))
        throw Error("synthetic interrupted private note migration");
    };
    assert.throws(()=>new SQLitePlatformStore(path),/synthetic interrupted private note migration/);DatabaseSync.prototype.exec=originalExec;
    db=new DatabaseSync(path);assert.equal(platformSchemaVersion(db),6);assert.equal(matchesPlatformSchema(db,6),true);assert.deepEqual(previous(db),prior);db.close();
    store=new SQLitePlatformStore(path);assert.equal(platformSchemaVersion(store.database),8);assert.equal(matchesPlatformSchema(store.database),true);
    assert.deepEqual(previous(store.database),prior);assert.deepEqual(store.getRoomNote(f.room.roomId,f.owner),blank(f.room.roomId));
    assert.equal(store.updateRoomNote(f.room.roomId,f.owner,{expectedRevision:0,text:"New note"}).revision,1);
    assert.equal(validateLocalSQLiteSnapshot(backup).schemaVersion,6);
  }finally{DatabaseSync.prototype.exec=originalExec;store?.close();rmSync(dir,{recursive:true,force:true});}
});

test("corrupt notes fail startup and snapshot validation before unrelated handoff recovery; error text sanitized",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-note-invalid-")),path=join(dir,"store.sqlite"),out=join(dir,"rejected.sqlite");
  let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);
  try{
    const f=fixture(store),r=f.room.roomId,sender=store.createAgentSession(r,f.owner,"local","Sender"),recipient=store.createAgentSession(r,f.editor,"local","Recipient");
    const taskId=randomUUID(),requestId=randomUUID();
    assert.equal(store.reserveHandoffExecution({taskId,roomId:r,senderSessionId:sender.sessionId,recipientSessionId:recipient.sessionId,
      recipientOwnerUserId:f.editor,clientRequestId:requestId,expiresAt:Date.now()+60_000}),true);
    store.attachHandoffPromptRun(taskId,requestId,randomUUID());
    const insert=store.database.prepare("INSERT INTO room_private_notes(room_id,actor_id,text,revision,updated_at) VALUES(?,?,?,?,?)"),now=new Date().toISOString();
    assert.throws(()=>insert.run("missing",f.editor,"orphan",1,now),/FOREIGN KEY/);
    insert.run(r,f.editor,"private-marker\u0007",1,now);
    assert.equal(store.database.prepare("PRAGMA integrity_check(1)").get()?.integrity_check,"ok");
    assert.throws(()=>validateRoomNoteCatalog(store!.database),e=>String(e).includes("Invalid private room note metadata")&&!String(e).includes("private-marker"));
    store.database.prepare("UPDATE room_private_notes SET text=CAST(x'ff' AS TEXT) WHERE room_id=? AND actor_id=?").run(r,f.editor);
    assert.throws(()=>validateRoomNoteCatalog(store!.database),/Invalid private room note metadata/);

    assert.throws(()=>createLocalSQLiteSnapshot(path,out),e=>String(e).includes("integrity")&&!String(e).includes("private-marker"));
    assert.equal(existsSync(out),false);store.close();store=undefined;
    assert.throws(()=>new SQLitePlatformStore(path),e=>String(e).includes("Invalid private room note metadata")&&!String(e).includes("private-marker"));
    const db=new DatabaseSync(path);assert.equal(db.prepare("SELECT status FROM handoff_execution_records WHERE task_id=?").get(taskId)?.status,"running");
    db.close();
  }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
});
