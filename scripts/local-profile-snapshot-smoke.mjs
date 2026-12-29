/** Compiled profile backup/restore CLI through actual synthetic SQLite files. */
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,realpathSync,rmSync,existsSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {initializeLocalOwnerProfile,readLocalOwnerProfile} from "./local-owner-profile.mjs";
import {SQLitePlatformStore} from "../dist/platform/sqlite.js";
import {loadLocalIdentity} from "../dist/platform/local-identity.js";
const fixture=realpathSync(mkdtempSync(join(tmpdir(),"uap-profile-snapshot-smoke-")));
const cli=fileURLToPath(new URL("./local-profile-snapshot.mjs",import.meta.url));
const source=join(fixture,"Original Ö"),target=join(fixture,"Restored Ö"),backup=join(fixture,"Snapshot.sqlite");
const secrets=[];let original,restored;
function call(args,expect){
 const r=spawnSync(process.execPath,[cli,...args],{cwd:fixture,encoding:"utf8",timeout:15000});
 assert.equal(r.status,expect);
 assert.ok(!secrets.some(s=>r.stdout.includes(s)||r.stderr.includes(s)));
 assert.ok(!r.stdout.includes(fixture)&&!r.stderr.includes(fixture));
 return expect===0?JSON.parse(r.stdout):null;
}
try{
 const a=initializeLocalOwnerProfile(source),b=initializeLocalOwnerProfile(target);
 secrets.push(a.token,b.token,"Synthetic confidential test data");
 const ap=readLocalOwnerProfile(source),bp=readLocalOwnerProfile(target);
 const config=readFileSync(join(target,"owner-auth.json"),"utf8");
 original=new SQLitePlatformStore(ap.databasePath);
 const w=original.createWorkspace(secrets[2],"user_owner",{workspaceId:"profile-fixture"});
 original.createRoom(w.workspaceId,"user_owner","Synthetic backed-up room",{roomId:"profile-room"});
 assert.equal(call(["validate",source],0).schemaVersion,4);
 assert.equal(call(["backup",source,backup],0).authCopied,false);
 const backupBytes=readFileSync(backup);
 original.createRoom(w.workspaceId,"user_owner","Later room",{roomId:"later-room"});
 call(["backup",source,backup],1);
 assert.deepEqual(readFileSync(backup),backupBytes);
 const stale=bp.databasePath+".uap-writer";writeFileSync(stale,"fixture marker");
 call(["restore-new-profile",backup,target],1);assert.ok(!existsSync(bp.databasePath));rmSync(stale);
 assert.equal(call(["restore-new-profile",backup,target],0).workspaceFilesCopied,false);
 assert.equal(readFileSync(join(target,"owner-auth.json"),"utf8"),config);
 const identity=loadLocalIdentity({HOST:"127.0.0.1",NODE_ENV:"development",UAP_LOCAL_AUTH_JSON:bp.config});
 assert.throws(()=>identity.resolve({rawHeaders:["Authorization","Bearer "+a.token],socket:{remoteAddress:"127.0.0.1"}}));
 assert.equal(identity.resolve({rawHeaders:["Authorization","Bearer "+b.token],socket:{remoteAddress:"127.0.0.1"}}),"user_owner");
 restored=new SQLitePlatformStore(bp.databasePath);
 assert.deepEqual(restored.listRooms(w.workspaceId,"user_owner").map(r=>r.roomId),["profile-room"]);
 assert.equal(original.listRooms(w.workspaceId,"user_owner").length,2);
 call(["restore-new-profile",backup,target],1);
 assert.deepEqual(readFileSync(backup),backupBytes);
 console.log("PASS actual compiled profile snapshot CLI: committed local SQLite backup, independent new profile/token, preserved records, no overwrite/secret/path output, stale lease rejected");
}finally{
 restored?.close();original?.close();rmSync(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
