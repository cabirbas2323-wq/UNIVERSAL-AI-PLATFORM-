import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { canonicalRoomRepositoryUrl, parseRoomRepositoryInput, ROOM_REPOSITORY_LIMIT, GLOBAL_REPOSITORY_LIMIT, type RoomRepositoryLink } from "../platform/room-repository-contract.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { SQLitePlatformStore, matchesPlatformSchema, platformSchemaVersion, validateRoomRepositoryCatalog } from "../platform/sqlite.js";
import { createLocalSQLiteSnapshot, validateLocalSQLiteSnapshot } from "../platform/sqlite-snapshot.js";

const status=(code:number)=>(error:unknown)=>typeof error==="object"&&error!==null&&"statusCode" in error&&error.statusCode===code;
const repo=(name:string,kind:"repo"|"fork"="repo")=>({url:`https://github.com/Synthetic-Owner/${name}`,kind});
function fixture(store:InMemoryPlatformStore){
 const ws=store.createWorkspace("Catalog fixture","alice"),room=store.createRoom(ws.workspaceId,"alice","Shared room"),other=store.createRoom(ws.workspaceId,"alice","Other room");
 store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);store.addWorkspaceMember(ws.workspaceId,"alice","carol",WorkspaceRole.VIEWER);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);store.addRoomMember(room.roomId,"alice","carol",RoomRole.VIEWER);
 return {ws,room,other};
}
const badUrls=["http://github.com/a/b","https://www.github.com/a/b","https://github.com.evil.test/a/b","https://github.com@evil.test/a/b","https://user:synthetic-private-token@github.com/a/b","https://github.com:443/a/b","https://github.com/a/b?token=synthetic-private-token","https://github.com/a/b#main","https://github.com/a/b/","https://github.com/a/b/tree/main","https://github.com/a/../b","https://github.com/a/.","https://github.com/a/..","https://github.com/a/b.git","https://github.com/a/b.GIT","https://github.com/a/%62","https://github.com/a/b%2Fmain","https://github.com/a/b\\other","https://github.com/a/b\n"," https://github.com/a/b","https://github.com/a/b ","https://github.com/a/b\0x","https://GitHub.com/a/b","https://github.com/-a/b","https://github.com/a-/b","https://github.com/a--b/c","https://github.com/"+"a".repeat(40)+"/b","https://github.com/a/"+"b".repeat(101),"https://github.com/ö/b","file:///tmp/synthetic","../repo"];

test("canonical GitHub metadata accepts ASCII owner/repo, lowercases aliases and rejects credentials/path tricks without echoing input",()=>{
 assert.equal(canonicalRoomRepositoryUrl("https://github.com/Example-Owner/My_Repo.v1"),"https://github.com/example-owner/my_repo.v1");
 assert.equal(canonicalRoomRepositoryUrl("https://github.com/A/.github"),"https://github.com/a/.github");
 assert.equal(canonicalRoomRepositoryUrl("https://github.com/"+"a".repeat(39)+"/"+"B".repeat(100)).length,159);
 for(const url of badUrls)assert.throws(()=>canonicalRoomRepositoryUrl(url),error=>status(400)(error)&&!String(error).includes("synthetic-private-token"));
 for(const input of [null,[],{},{url:repo("ok").url,kind:"verified"},{...repo("ok"),token:"synthetic-private-token"}, {url:new URL(repo("ok").url),kind:"repo"}])
  assert.throws(()=>parseRoomRepositoryInput(input),status(400));
 let called=false;const getter={kind:"repo",get url(){called=true;return repo("ok").url;}};assert.throws(()=>parseRoomRepositoryInput(getter),status(400));assert.equal(called,false);
 const proxy=new Proxy(repo("ok"),{get(){called=true;throw Error("private getter");}});assert.throws(()=>parseRoomRepositoryInput(proxy),status(400));assert.equal(called,false);
});

test("room-scoped repository catalog enforces owner current role, exact idempotence, stale remove and non-membership privacy",()=>{
 const store=new InMemoryPlatformStore(),{ws,room,other}=fixture(store);
 const added=store.addRoomRepository(room.roomId,"alice",repo("Project","fork"));assert.equal(added.created,true);assert.equal(added.link.verified,false);
 assert.deepEqual(store.addRoomRepository(room.roomId,"alice",{url:"https://github.com/synthetic-owner/project",kind:"fork"}),{created:false,link:added.link});
 assert.throws(()=>store.addRoomRepository(room.roomId,"alice",repo("Project","repo")),status(409));
 for(const viewer of ["bob","carol"]){assert.deepEqual(store.listRoomRepositories(room.roomId,viewer),[added.link]);assert.throws(()=>store.addRoomRepository(room.roomId,viewer,repo("Other")),status(403));assert.throws(()=>store.removeRoomRepository(room.roomId,viewer,added.link.linkId),status(403));}
 assert.throws(()=>store.listRoomRepositories(other.roomId,"bob"),status(403));assert.throws(()=>store.listRoomRepositories(room.roomId,"outsider"),status(403));
 const separately=store.addRoomRepository(other.roomId,"alice",repo("PROJECT","repo"));assert.notEqual(separately.link.linkId,added.link.linkId);
 assert.deepEqual(store.removeRoomRepository(room.roomId,"alice",separately.link.linkId),{removed:false,linkId:separately.link.linkId});assert.deepEqual(store.listRoomRepositories(other.roomId,"alice"),[separately.link]);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);assert.deepEqual(store.listRoomRepositories(room.roomId,"bob"),[added.link]);assert.throws(()=>store.addRoomRepository(room.roomId,"bob",repo("Denied")),status(403));
 store.removeRoomMember(room.roomId,"alice","bob");assert.throws(()=>store.listRoomRepositories(room.roomId,"bob"),status(403));
 assert.deepEqual(store.removeRoomRepository(room.roomId,"alice",added.link.linkId),{removed:true,linkId:added.link.linkId});
 const readded=store.addRoomRepository(room.roomId,"alice",repo("Project","repo"));assert.notEqual(readded.link.linkId,added.link.linkId);
 assert.deepEqual(store.removeRoomRepository(room.roomId,"alice",added.link.linkId),{removed:false,linkId:added.link.linkId});assert.deepEqual(store.listRoomRepositories(room.roomId,"alice"),[readded.link]);
 // Workspace owner is not silently elevated to another user's room owner.
 const owned=store.createRoom(ws.workspaceId,"alice","Independent owner");assert.throws(()=>store.addRoomRepository(owned.roomId,"carol",repo("Denied")),status(403));
});

test("catalog capacity is bounded across rooms and globally, duplicate replay uses no extra capacity",()=>{
 const store=new InMemoryPlatformStore(),ws=store.createWorkspace("Capacity","owner");
 const rooms=Array.from({length:9},(_,i)=>store.createRoom(ws.workspaceId,"owner","Room "+i));
 for(let r=0;r<GLOBAL_REPOSITORY_LIMIT/ROOM_REPOSITORY_LIMIT;r++)for(let i=0;i<ROOM_REPOSITORY_LIMIT;i++)store.addRoomRepository(rooms[r].roomId,"owner",repo(`r${r}-${i}`));
 const first=store.listRoomRepositories(rooms[0].roomId,"owner")[0];assert.equal(store.addRoomRepository(rooms[0].roomId,"owner",{url:first.url,kind:first.kind}).created,false);
 for(const room of [rooms[0],rooms[8]])assert.throws(()=>store.addRoomRepository(room.roomId,"owner",repo("additional")),error=>status(429)(error)&&!String(error).includes(first.url));
 store.removeRoomRepository(rooms[0].roomId,"owner",first.linkId);
 assert.equal(store.addRoomRepository(rooms[8].roomId,"owner",repo("additional")).created,true);
 assert.equal(store.exportSnapshot().roomRepositories?.length,GLOBAL_REPOSITORY_LIMIT);
});

test("invalid room repository snapshot validation happens before mutating the existing in-memory catalog",()=>{
 const store=new InMemoryPlatformStore(),{room}=fixture(store),link=store.addRoomRepository(room.roomId,"alice",repo("fixture")).link;
 const before=store.exportSnapshot();
 const invalids=[
  [{...link,url:"https://github.com/UpperCase/repo"}],
  [{...link,url:"https://github.com/a/x?token=synthetic-private-token"}],
  [{...link,verified:true}],
  [{...link,roomId:"missing-room"}],
  [link,link],Array.from({length:ROOM_REPOSITORY_LIMIT+1},(_,i)=>({...link,linkId:randomUUID(),url:`https://github.com/a/repo-${i}`})),
  Array(1),null,
 ];
 for(const links of invalids){assert.throws(()=>store.restoreSnapshot({...before,roomRepositories:links as RoomRepositoryLink[]}),/Invalid room repository catalog metadata/);assert.deepEqual(store.listRoomRepositories(room.roomId,"alice"),[link]);}
});

test("SQLite v8 retains v5 catalog exact shared metadata across restart and snapshot, rollback leaves unrelated authority and rows intact",()=>{
 const root=mkdtempSync(join(tmpdir(),"uap-room-repo-")),path=join(root,"store.sqlite"),backup=join(root,"backup.sqlite");let store=new SQLitePlatformStore(path);
 try{
  const {room,other}=fixture(store);const stable=store.captureActionAuthorityRevision(other.roomId,"alice");
  store.database.exec("CREATE TRIGGER fail_repo_insert BEFORE INSERT ON room_repository_links BEGIN SELECT RAISE(ABORT,'synthetic-private-insert'); END;");
  assert.throws(()=>store.addRoomRepository(room.roomId,"alice",repo("failed")),error=>status(503)(error)&&!String(error).includes("synthetic-private"));assert.deepEqual(store.listRoomRepositories(room.roomId,"alice"),[]);assert.equal(store.captureActionAuthorityRevision(other.roomId,"alice"),stable);
  store.database.exec("DROP TRIGGER fail_repo_insert;");
  store.database.exec("CREATE TRIGGER wrong_repo_readback AFTER INSERT ON room_repository_links BEGIN UPDATE room_repository_links SET kind='fork' WHERE link_id=NEW.link_id; END;");
  assert.throws(()=>store.addRoomRepository(room.roomId,"alice",repo("readback")),status(503));assert.equal(store.database.prepare("SELECT count(*) AS n FROM room_repository_links").get()?.n,0);store.database.exec("DROP TRIGGER wrong_repo_readback;");
  const link=store.addRoomRepository(room.roomId,"alice",repo("Persisted","fork")).link,independent=store.addRoomRepository(other.roomId,"alice",repo("Separate")).link;
  store.database.exec("CREATE TRIGGER fail_repo_delete BEFORE DELETE ON room_repository_links BEGIN SELECT RAISE(ABORT,'synthetic-private-delete'); END;");
  assert.throws(()=>store.removeRoomRepository(room.roomId,"alice",link.linkId),error=>status(503)(error)&&!String(error).includes("synthetic-private"));assert.deepEqual(store.listRoomRepositories(room.roomId,"bob"),[link]);assert.equal(store.captureActionAuthorityRevision(other.roomId,"alice"),stable);store.database.exec("DROP TRIGGER fail_repo_delete;");
  validateRoomRepositoryCatalog(store.database);assert.equal(platformSchemaVersion(store.database),8);assert.equal(matchesPlatformSchema(store.database,8),true);
  const tables=store.database.prepare("SELECT name FROM pragma_table_info('room_repository_links') ORDER BY cid").all().map(v=>v.name);assert.deepEqual(tables,["link_id","room_id","url","kind","created_at"]);
  store.close();assert.equal(createLocalSQLiteSnapshot(path,backup).schemaVersion,8);assert.equal(validateLocalSQLiteSnapshot(backup).schemaVersion,8);
  store=new SQLitePlatformStore(backup);assert.deepEqual(store.listRoomRepositories(room.roomId,"bob"),[link]);assert.deepEqual(store.listRoomRepositories(other.roomId,"alice"),[independent]);store.close();store=new SQLitePlatformStore(path);
  assert.deepEqual(store.addRoomRepository(room.roomId,"alice",repo("PERSISTED","fork")),{link,created:false});assert.deepEqual(store.removeRoomRepository(room.roomId,"alice",link.linkId),{linkId:link.linkId,removed:true});
  store.close();store=new SQLitePlatformStore(path);assert.deepEqual(store.listRoomRepositories(room.roomId,"carol"),[]);assert.deepEqual(store.listRoomRepositories(other.roomId,"alice"),[independent]);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test("v4 to v8 migration is additive, interrupted migration rolls back schema and existing data, then succeeds",()=>{
 const root=mkdtempSync(join(tmpdir(),"uap-repo-v4-")),path=join(root,"base.sqlite");let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);
 const originalExec=DatabaseSync.prototype.exec;
 function priorData(db:DatabaseSync){const names=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migrations','room_repository_links','room_tasks','room_private_notes','room_reference_links') ORDER BY name").all();return names.map(({name})=>[name,db.prepare(`SELECT * FROM ${String(name)} `).all().map(row=>JSON.stringify(row)).sort()]);}
 try{
  const {room}=fixture(store);store.updateRoomProfile(room.roomId,"alice",{name:"Preserved",description:"Synthetic historical profile",expectedRevision:0});store.createAgentSession(room.roomId,"alice","gemini","Existing config");store.close();store=undefined;
  let db=new DatabaseSync(path);db.exec("DROP TABLE room_reference_links; DROP TABLE room_private_notes; DROP TABLE room_tasks; DROP TABLE room_repository_links; DELETE FROM schema_migrations WHERE version>4;");assert.equal(platformSchemaVersion(db),4);assert.equal(matchesPlatformSchema(db,4),true);const previous=priorData(db);db.close();
  DatabaseSync.prototype.exec=function(this:DatabaseSync,sql:string){originalExec.call(this,sql);if(sql.includes("CREATE TABLE room_repository_links")&&this.prepare("PRAGMA database_list").all().some(item=>item.file===path))throw new Error("synthetic interrupted migration");};
  assert.throws(()=>new SQLitePlatformStore(path),/synthetic interrupted migration/);DatabaseSync.prototype.exec=originalExec;
  db=new DatabaseSync(path);assert.equal(platformSchemaVersion(db),4);assert.equal(matchesPlatformSchema(db,4),true);assert.deepEqual(priorData(db),previous);db.close();
  store=new SQLitePlatformStore(path);assert.equal(platformSchemaVersion(store.database),8);assert.equal(matchesPlatformSchema(store.database),true);assert.deepEqual(priorData(store.database),previous);assert.deepEqual(store.listRoomRepositories(room.roomId,"alice"),[]);const created=store.addRoomRepository(room.roomId,"alice",repo("new-v5"));assert.equal(created.created,true);
 }finally{DatabaseSync.prototype.exec=originalExec;store?.close();rmSync(root,{recursive:true,force:true});}
});

test("v5 catalog preserves foreign-key integrity and rejects corrupt or overbounded persisted metadata without exposing raw input",()=>{
 const root=mkdtempSync(join(tmpdir(),"uap-repo-invalid-")),path=join(root,"store.sqlite");let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);
 try{
  const {room,other}=fixture(store);const link=store.addRoomRepository(room.roomId,"alice",repo("fixture")).link;
  const sender=store.createAgentSession(room.roomId,"alice","gemini","Existing sender"),receiver=store.createAgentSession(room.roomId,"bob","gemini","Existing recipient");
  const taskId=randomUUID(),requestId=randomUUID();
  assert.equal(store.reserveHandoffExecution({taskId,roomId:room.roomId,senderSessionId:sender.sessionId,recipientSessionId:receiver.sessionId,recipientOwnerUserId:"bob",clientRequestId:requestId,expiresAt:Date.now()+60_000}),true);
  store.attachHandoffPromptRun(taskId,requestId,randomUUID());
  const insert=store.database.prepare("INSERT INTO room_repository_links(link_id,room_id,url,kind,created_at) VALUES (?,?,?,?,?)");
  assert.throws(()=>insert.run(randomUUID(),"missing-room","https://github.com/a/b","repo",new Date().toISOString()),/FOREIGN KEY/);
  // URL is structurally SQL-checkable, but canonical owner syntax needs strict
  // domain revalidation at startup and on read-only backup validation.
  insert.run(randomUUID(),other.roomId,"https://github.com/a--b/c","repo",new Date().toISOString());
  assert.throws(()=>validateRoomRepositoryCatalog(store!.database),/Invalid room repository catalog metadata/);store.close();store=undefined;
  assert.throws(()=>new SQLitePlatformStore(path),error=>String(error).includes("Invalid room repository catalog metadata")&&!String(error).includes("a--b/c"));
  let db=new DatabaseSync(path);
  assert.equal(db.prepare("SELECT status FROM handoff_execution_records WHERE task_id=?").get(taskId)?.status,"running","invalid catalog must abort before unrelated startup recovery writes");
  db.exec("PRAGMA foreign_keys=ON; DELETE FROM room_repository_links WHERE url='https://github.com/a--b/c';");
  for(let i=0;i<ROOM_REPOSITORY_LIMIT;i++)db.prepare("INSERT INTO room_repository_links(link_id,room_id,url,kind,created_at) VALUES (?,?,?,?,?)").run(randomUUID(),room.roomId,`https://github.com/synthetic-owner/overflow-${i}`,"repo",new Date().toISOString());
  assert.throws(()=>validateRoomRepositoryCatalog(db),/Invalid room repository catalog metadata/);
  db.prepare("DELETE FROM room_repository_links WHERE room_id=? AND link_id!=?").run(room.roomId,link.linkId);validateRoomRepositoryCatalog(db);
  db.prepare("DELETE FROM rooms WHERE room_id=?").run(room.roomId);assert.equal(db.prepare("SELECT link_id FROM room_repository_links WHERE link_id=?").get(link.linkId),undefined);assert.equal(db.prepare("PRAGMA foreign_key_check").get(),undefined);db.close();
 }finally{store?.close();rmSync(root,{recursive:true,force:true});}
});
