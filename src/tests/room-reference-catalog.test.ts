import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {canonicalPublicReferenceUrl,canonicalReferenceTitle,ROOM_REFERENCE_LIMIT,GLOBAL_REFERENCE_LIMIT} from "../platform/room-reference-shape.js";
import {parseRoomReferenceInput,type RoomReferenceLink} from "../platform/room-reference-contract.js";
import {InMemoryPlatformStore} from "../platform/store.js";
import {SQLitePlatformStore,matchesPlatformSchema,platformSchemaVersion,validateRoomReferenceCatalog} from "../platform/sqlite.js";
import {createLocalSQLiteSnapshot,restoreLocalSQLiteSnapshot,validateLocalSQLiteSnapshot} from "../platform/sqlite-snapshot.js";
import {WorkspaceRole,RoomRole} from "../platform/models.js";
const status=(n:number)=>(e:unknown)=>typeof e==="object"&&e!==null&&"statusCode" in e&&e.statusCode===n;
const ref=(suffix="Guide")=>({title:"Türkçe kılavuz",url:"https://Docs.Example.COM/"+suffix});
function fixture(store:InMemoryPlatformStore){
  const ws=store.createWorkspace("Resources","admin");
  store.addWorkspaceMember(ws.workspaceId,"admin","owner",WorkspaceRole.EDITOR);
  store.addWorkspaceMember(ws.workspaceId,"admin","reader",WorkspaceRole.VIEWER);
  const room=store.createRoom(ws.workspaceId,"owner","Reference room"),other=store.createRoom(ws.workspaceId,"admin","Other room");
  store.addRoomMember(room.roomId,"owner","reader",RoomRole.VIEWER);
  store.addRoomMember(room.roomId,"owner","admin",RoomRole.EDITOR);
  return {ws,room,other};
}

test("public-intended canonical URL/title syntax excludes unsafe forms and no arbitrary getters/proxies",()=>{
  assert.equal(canonicalPublicReferenceUrl("https://Docs.Example.COM/Guide"),"https://docs.example.com/Guide");
  assert.equal(canonicalPublicReferenceUrl("https://docs.example.com"),"https://docs.example.com/");
  assert.equal(canonicalReferenceTitle("  Tu\u0308rkc\u0327e  "),"Türkçe");
  for(const url of ["http://docs.example.com","https://localhost","https://localhost.example.com/","https://docs.local",
    "https://internal.corp","https://127.0.0.1","https://2130706433","https://0x7f.0.0.1","https://[::1]","https://10.0.0.1.nip.io",
    "https://example.com:443/","https://user:PRIVATE@example.com/","https://example.com?q=PRIVATE","https://example.com/#PRIVATE",
    "https://example.com/a%2fb","https://example.com/a\\b","https://example.com/a/../b","https://example.com/a/./b",
    "https://example.com//x","https://example.com/a\n","https://example.com./","https://xn--foo.example.com","https://-foo.com",
    "https://foo.123","https://foo.com/"+"a".repeat(1024),"https://foo.com/<script>","file:///tmp/private","https://foo.com/a b"]){
    assert.equal(canonicalPublicReferenceUrl(url),null,url);
    assert.throws(()=>parseRoomReferenceInput({title:"Title",url}),e=>status(400)(e)&&!String(e).includes("PRIVATE"));
  }
  for(const title of ["", "   ","a".repeat(121),"bad\u202e","bad\u0000","bad\ud800","title\n"])
    assert.equal(canonicalReferenceTitle(title),null);
  let called=false;
  assert.throws(()=>parseRoomReferenceInput({title:"T",get url(){called=true;return ref().url;}}),status(400));
  assert.throws(()=>parseRoomReferenceInput(new Proxy(ref(),{get(){called=true;throw Error("PRIVATE");}})),status(400));
  assert.throws(()=>parseRoomReferenceInput({...ref(),credentials:"PRIVATE"}),status(400));assert.equal(called,false);
});
test("members list, actual owner plus workspace write mutates, exact dedupe and scope-safe stale deletion",()=>{
  const store=new InMemoryPlatformStore(),{ws,room,other}=fixture(store);
  const created=store.addRoomReference(room.roomId,"owner",ref());
  assert.equal(created.created,true);assert.equal(created.link.verified,false);
  assert.deepEqual(store.addRoomReference(room.roomId,"owner",{...ref(),url:created.link.url}),{link:created.link,created:false});
  assert.throws(()=>store.addRoomReference(room.roomId,"owner",{...ref(),title:"Different"}),status(409));
  for(const member of ["reader","admin"]){
    assert.deepEqual(store.listRoomReferences(room.roomId,member),[created.link]);
    assert.throws(()=>store.addRoomReference(room.roomId,member,ref("Other")),status(403));
    assert.throws(()=>store.removeRoomReference(room.roomId,member,created.link.linkId),status(403));
  }
  assert.throws(()=>store.listRoomReferences(other.roomId,"reader"),status(403));
  const foreign=store.addRoomReference(other.roomId,"admin",ref()).link;
  assert.deepEqual(store.removeRoomReference(room.roomId,"owner",foreign.linkId),{removed:false,linkId:foreign.linkId});
  store.addWorkspaceMember(ws.workspaceId,"admin","owner",WorkspaceRole.VIEWER);
  assert.throws(()=>store.addRoomReference(room.roomId,"owner",ref("New")),status(403));
  assert.throws(()=>store.removeRoomReference(room.roomId,"owner",created.link.linkId),status(403));
  assert.deepEqual(store.listRoomReferences(room.roomId,"owner"),[created.link]);
  store.addWorkspaceMember(ws.workspaceId,"admin","owner",WorkspaceRole.EDITOR);
  const beforeMembership=store.exportSnapshot();
  store.restoreSnapshot({...beforeMembership,workspaceMembers:beforeMembership.workspaceMembers.filter(m=>m.userId!=="reader")});
  assert.throws(()=>store.listRoomReferences(room.roomId,"reader"),status(403));
  store.restoreSnapshot(beforeMembership);
  store.removeRoomMember(room.roomId,"owner","reader");
  assert.throws(()=>store.listRoomReferences(room.roomId,"reader"),status(403));
  assert.deepEqual(store.removeRoomReference(room.roomId,"owner",created.link.linkId),{removed:true,linkId:created.link.linkId});
  assert.deepEqual(store.removeRoomReference(room.roomId,"owner",created.link.linkId),{removed:false,linkId:created.link.linkId});
  assert.deepEqual(store.listRoomReferences(other.roomId,"admin"),[foreign]);
});
test("capacity and strict restore fail before mutating prior record or authority",()=>{
  const store=new InMemoryPlatformStore(),ws=store.createWorkspace("Cap","admin");
  const rooms=Array.from({length:9},(_,i)=>store.createRoom(ws.workspaceId,"admin","Room "+i));
  for(let r=0;r<GLOBAL_REFERENCE_LIMIT/ROOM_REFERENCE_LIMIT;r++)
    for(let i=0;i<ROOM_REFERENCE_LIMIT;i++)store.addRoomReference(rooms[r].roomId,"admin",ref("R"+r+"-"+i));
  const link=store.listRoomReferences(rooms[0].roomId,"admin")[0],before=store.exportSnapshot();
  assert.equal(store.addRoomReference(rooms[0].roomId,"admin",{title:link.title,url:link.url}).created,false);
  assert.throws(()=>store.addRoomReference(rooms[0].roomId,"admin",ref("Extra")),status(429));
  assert.throws(()=>store.addRoomReference(rooms[8].roomId,"admin",ref("Extra")),status(429));
  const epoch=store.captureActionAuthorityRevision(rooms[0].roomId,"admin");
  for(const bad of [[{...link,verified:true}],[{...link,url:"https://localhost/"}],[{...link,roomId:"other"}],
    [link,link],Array(1),null]){
    assert.throws(()=>store.restoreSnapshot({...before,roomReferences:bad as RoomReferenceLink[]}),/Invalid room reference catalog metadata/);
    assert.equal(store.captureActionAuthorityRevision(rooms[0].roomId,"admin"),epoch);
  }
  assert.equal(store.exportSnapshot().roomReferences?.length,GLOBAL_REFERENCE_LIMIT);
});
test("SQLite v8 write/readback failure preserves memory/authority, persisted and backup restore exact metadata",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-reference-")),path=join(dir,"base.sqlite"),backup=join(dir,"backup.sqlite"),restored=join(dir,"restored.sqlite");
  let store=new SQLitePlatformStore(path);
  try{
    const {room,other}=fixture(store),epoch=store.captureActionAuthorityRevision(other.roomId,"admin");
    store.database.exec("CREATE TRIGGER fail_reference_insert BEFORE INSERT ON room_reference_links BEGIN SELECT RAISE(ABORT,'PRIVATE'); END;");
    assert.throws(()=>store.addRoomReference(room.roomId,"owner",ref()),e=>status(503)(e)&&!String(e).includes("PRIVATE"));
    assert.deepEqual(store.listRoomReferences(room.roomId,"owner"),[]);
    store.database.exec("DROP TRIGGER fail_reference_insert; CREATE TRIGGER wrong_reference_readback AFTER INSERT ON room_reference_links BEGIN UPDATE room_reference_links SET title='Wrong title' WHERE link_id=NEW.link_id; END;");
    assert.throws(()=>store.addRoomReference(room.roomId,"owner",ref()),status(503));
    assert.equal(store.database.prepare("SELECT count(*) AS n FROM room_reference_links").get()?.n,0);
    store.database.exec("DROP TRIGGER wrong_reference_readback;");
    const link=store.addRoomReference(room.roomId,"owner",ref()).link;
    store.database.exec("CREATE TRIGGER fail_reference_delete BEFORE DELETE ON room_reference_links BEGIN SELECT RAISE(ABORT,'PRIVATE'); END;");
    assert.throws(()=>store.removeRoomReference(room.roomId,"owner",link.linkId),status(503));
    assert.deepEqual(store.listRoomReferences(room.roomId,"reader"),[link]);
    assert.equal(store.captureActionAuthorityRevision(other.roomId,"admin"),epoch);
    store.database.exec("DROP TRIGGER fail_reference_delete;");
    validateRoomReferenceCatalog(store.database);assert.equal(platformSchemaVersion(store.database),8);
    assert.ok(matchesPlatformSchema(store.database));store.close();
    assert.equal(createLocalSQLiteSnapshot(path,backup).schemaVersion,8);
    assert.equal(restoreLocalSQLiteSnapshot(backup,restored).schemaVersion,8);
    store=new SQLitePlatformStore(restored);assert.deepEqual(store.listRoomReferences(room.roomId,"reader"),[link]);
    assert.deepEqual(store.removeRoomReference(room.roomId,"owner",link.linkId),{removed:true,linkId:link.linkId});
    store.close();store=new SQLitePlatformStore(restored);assert.deepEqual(store.listRoomReferences(room.roomId,"reader"),[]);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
test("canonical v7 migration preserves old data and old backup; interrupted v8 rolls back; corrupt reference data fails reopen/backup",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-reference-v7-")),path=join(dir,"base.sqlite"),legacy=join(dir,"legacy.sqlite"),rejectPath=join(dir,"reject.sqlite");
  let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);const original=DatabaseSync.prototype.exec;
  try{
    const {room}=fixture(store);store.updateRoomNote(room.roomId,"owner",{expectedRevision:0,text:"Existing private note"});
    store.addRoomRepository(room.roomId,"owner",{url:"https://github.com/a/b",kind:"repo"});
    store.close();store=undefined;
    let db=new DatabaseSync(path);db.exec("DROP TABLE room_reference_links; DELETE FROM schema_migrations WHERE version>7");
    assert.ok(matchesPlatformSchema(db,7));assert.equal(platformSchemaVersion(db),7);db.close();
    assert.equal(createLocalSQLiteSnapshot(path,legacy).schemaVersion,7);
    DatabaseSync.prototype.exec=function(this:DatabaseSync,sql:string){
      original.call(this,sql);if(sql.includes("CREATE TABLE room_reference_links")&&this.prepare("PRAGMA database_list").all().some(x=>x.file===path))throw Error("synthetic interrupted v8");
    };
    assert.throws(()=>new SQLitePlatformStore(path),/synthetic interrupted v8/);DatabaseSync.prototype.exec=original;
    db=new DatabaseSync(path);assert.ok(matchesPlatformSchema(db,7));assert.equal(platformSchemaVersion(db),7);db.close();
    store=new SQLitePlatformStore(path);assert.equal(platformSchemaVersion(store.database),8);
    assert.equal(store.getRoomNote(room.roomId,"owner").text,"Existing private note");
    assert.equal(store.listRoomRepositories(room.roomId,"owner").length,1);
    assert.deepEqual(store.listRoomReferences(room.roomId,"owner"),[]);
    const added=store.addRoomReference(room.roomId,"owner",ref()).link;
    // Invalid UTF-8 TEXT can pass SQLite length checks; the startup validator
    // must reject it rather than decode a replacement character.
    store.database.prepare("UPDATE room_reference_links SET title=CAST(X'80' AS TEXT) WHERE link_id=?").run(added.linkId);
    assert.throws(()=>validateRoomReferenceCatalog(store!.database),/Invalid room reference catalog metadata/);
    store.database.prepare("UPDATE room_reference_links SET title=? WHERE link_id=?").run(added.title,added.linkId);
    // Direct corruption remains SQL-shape compatible but fails domain validation.
    store.database.prepare("UPDATE room_reference_links SET url=? WHERE link_id=?").run("https://localhost/PRIVATE",added.linkId);
    assert.throws(()=>validateRoomReferenceCatalog(store!.database),e=>String(e).includes("Invalid room reference catalog")&&!String(e).includes("PRIVATE"));
    store.close();store=undefined;
    assert.throws(()=>new SQLitePlatformStore(path),e=>String(e).includes("Invalid room reference catalog")&&!String(e).includes("PRIVATE"));
    assert.throws(()=>validateLocalSQLiteSnapshot(path));
    assert.throws(()=>createLocalSQLiteSnapshot(path,rejectPath));assert.equal(existsSync(rejectPath),false);
    assert.equal(validateLocalSQLiteSnapshot(legacy).schemaVersion,7);
  }finally{DatabaseSync.prototype.exec=original;store?.close();rmSync(dir,{recursive:true,force:true});}
});
