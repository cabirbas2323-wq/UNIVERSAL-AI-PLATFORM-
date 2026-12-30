import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import * as snapshot from "../platform/sqlite-snapshot.js";
import {SQLitePlatformStore} from "../platform/sqlite.js";
import {loadLocalIdentity} from "../platform/local-identity.js";
const {initializeLocalOwnerProfile,readLocalOwnerProfile}=await import(new URL("../../scripts/local-owner-profile.mjs",import.meta.url).href) as {
 initializeLocalOwnerProfile:(path:string)=>{token:string};
 readLocalOwnerProfile:(path:string)=>{config:string;databasePath:string;workspaceRoot:string};
};
const {runLocalProfileSnapshot}=await import(new URL("../../scripts/local-profile-snapshot.mjs",import.meta.url).href) as {
 runLocalProfileSnapshot:(args:string[],api:typeof snapshot)=>{operation:string;schemaVersion:number;authCopied:boolean;workspaceFilesCopied:boolean;databaseOnly:boolean};
};
const digest=(path:string)=>createHash("sha256").update(readFileSync(path)).digest("hex");
function fixture(run:(path:string)=>void){const dir=realpathSync(mkdtempSync(join(tmpdir(),"uap-profile-snapshot-test-")));try{run(dir);}finally{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}}
const command=(...args:string[])=>runLocalProfileSnapshot(args,snapshot);
test("explicit local profile backup and fresh-profile restore preserve database records and independent identity, not workspace files",()=>fixture(dir=>{
 const aPath=join(dir,"First Ö profile"),bPath=join(dir,"New Ö profile"),backup=join(dir,"Chosen backup.sqlite");
 const a=initializeLocalOwnerProfile(aPath),b=initializeLocalOwnerProfile(bPath);
 const ap=readLocalOwnerProfile(aPath),bp=readLocalOwnerProfile(bPath);
 const aHash=digest(join(aPath,"owner-auth.json")),bHash=digest(join(bPath,"owner-auth.json"));
 mkdirSync(ap.workspaceRoot);writeFileSync(join(ap.workspaceRoot,"synthetic-private.txt"),"local file must not be backed up");
 const s=new SQLitePlatformStore(ap.databasePath);
 try{
  const w=s.createWorkspace("Synthetic owner workspace","user_owner",{workspaceId:"fixture-ws"});
  s.createRoom(w.workspaceId,"user_owner","Synthetic saved room",{roomId:"fixture-room"});
  assert.equal(command("validate",aPath).schemaVersion,7);
  const before=digest(ap.databasePath);
  const result=command("backup",aPath,backup);
  assert.equal(result.schemaVersion,7);assert.equal(result.authCopied,false);assert.equal(result.workspaceFilesCopied,false);assert.equal(result.databaseOnly,true);
  assert.equal(digest(ap.databasePath),before);
  const bk=digest(backup);
  assert.throws(()=>command("backup",aPath,backup));assert.equal(digest(backup),bk);
  s.createRoom(w.workspaceId,"user_owner","Created after backup",{roomId:"after-backup"});
  const restore=command("restore-new-profile",backup,bPath);
  assert.equal(restore.schemaVersion,7);assert.equal(restore.authCopied,false);
  assert.equal(digest(backup),bk);
  assert.equal(digest(join(aPath,"owner-auth.json")),aHash);assert.equal(digest(join(bPath,"owner-auth.json")),bHash);
  assert.ok(!existsSync(bp.workspaceRoot));
  const identity=loadLocalIdentity({HOST:"127.0.0.1",NODE_ENV:"development",UAP_LOCAL_AUTH_JSON:bp.config});
  assert.ok(identity);
  assert.throws(()=>identity.resolve({rawHeaders:["Authorization","Bearer "+a.token],socket:{remoteAddress:"127.0.0.1"}}));
  assert.equal(identity.resolve({rawHeaders:["Authorization","Bearer "+b.token],socket:{remoteAddress:"127.0.0.1"}}),"user_owner");
  const restored=new SQLitePlatformStore(bp.databasePath);
  try{
   assert.deepEqual(restored.listRooms(w.workspaceId,"user_owner").map(r=>r.roomId),["fixture-room"]);
   assert.equal(s.listRooms(w.workspaceId,"user_owner").length,2);
   assert.throws(()=>command("restore-new-profile",backup,bPath));
  }finally{restored.close();}
  assert.equal(digest(backup),bk);
 }finally{s.close();}
}));
test("profile backup and restore reject ambiguous paths, stale lease, malformed backup and nonempty profile without overwriting",()=>fixture(dir=>{
 const orig=join(dir,"Original"),fresh=join(dir,"Fresh"),bad=join(dir,"Invalid.sqlite"),backup=join(dir,"Snapshot.sqlite");
 initializeLocalOwnerProfile(orig);initializeLocalOwnerProfile(fresh);
 const ap=readLocalOwnerProfile(orig),bp=readLocalOwnerProfile(fresh);
 const source=new SQLitePlatformStore(ap.databasePath);source.close();
 writeFileSync(bad,"synthetic invalid database");
 assert.throws(()=>command("restore-new-profile",bad,fresh));assert.ok(!existsSync(bp.databasePath));
 assert.throws(()=>command("backup",orig,join(orig,"disallowed.sqlite")));
 assert.throws(()=>command("backup",orig,"relative.sqlite"));
 assert.throws(()=>command("validate",orig,backup));
 const stale=backup+".uap-writer";writeFileSync(stale,"preserve lease marker");
 assert.throws(()=>command("backup",orig,backup));assert.equal(readFileSync(stale,"utf8"),"preserve lease marker");rmSync(stale);
 command("backup",orig,backup);
 const authHash=digest(join(fresh,"owner-auth.json"));
 const file=join(fresh,"unrelated.txt");writeFileSync(file,"preserve");assert.throws(()=>command("restore-new-profile",backup,fresh));assert.equal(readFileSync(file,"utf8"),"preserve");rmSync(file);
 const lease=bp.databasePath+".uap-writer";writeFileSync(lease,"do not touch");assert.throws(()=>command("restore-new-profile",backup,fresh));assert.equal(readFileSync(lease,"utf8"),"do not touch");rmSync(lease);
 if(process.platform!=="win32"){
  const alias=join(dir,"Alias.sqlite");symlinkSync(backup,alias);assert.throws(()=>command("restore-new-profile",alias,fresh));
  assert.throws(()=>command("backup",orig,alias));
 }
 assert.equal(digest(join(fresh,"owner-auth.json")),authHash);assert.ok(!existsSync(bp.databasePath));
}));
