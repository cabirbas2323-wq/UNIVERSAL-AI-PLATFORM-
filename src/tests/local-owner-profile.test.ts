import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {mkdtempSync,realpathSync,rmSync,lstatSync,readFileSync,writeFileSync,mkdirSync,renameSync,symlinkSync,linkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const modulePath=new URL("../../scripts/local-owner-profile.mjs",import.meta.url);
const {initializeLocalOwnerProfile,readLocalOwnerProfile}=await import(modulePath.href) as {
 initializeLocalOwnerProfile:(path:string)=>{token:string};
 readLocalOwnerProfile:(path:string)=>{config:string;databasePath:string;workspaceRoot:string};
};
const {launchConfiguration}=await import(new URL("../../scripts/launch-local.mjs",import.meta.url).href) as {
 launchConfiguration:(args:string[],env:Record<string,string|undefined>)=>{profilePath?:string;memory:boolean;dev:boolean};
};
function fixture(run:(p:string)=>void){const parent=realpathSync(mkdtempSync(join(tmpdir(),"uap-profile-test-")));try{run(parent);}finally{rmSync(parent,{force:true,recursive:true});}}
test("local owner profile exists only after explicit new directory creation; hash-only, independent, immutable re-init",()=>fixture(parent=>{
 const path=join(parent,"Profile Ö space"),other=join(parent,"Other");
 const a=initializeLocalOwnerProfile(path),b=initializeLocalOwnerProfile(other);
 assert.notEqual(a.token,b.token);assert.match(a.token,/^[A-Za-z0-9_-]{43}$/);
 const profile=readLocalOwnerProfile(path), fingerprint=createHash("sha256").update(a.token).digest("hex");
 assert.deepEqual(JSON.parse(profile.config),[{actorId:"user_owner",sha256:fingerprint}]);
 assert.equal(profile.databasePath,join(path,"workspace.sqlite"));assert.equal(profile.workspaceRoot,join(path,"workspaces"));
 assert.ok(!readFileSync(join(path,"owner-auth.json"),"utf8").includes(a.token));
 assert.throws(()=>lstatSync(profile.databasePath));assert.throws(()=>lstatSync(profile.workspaceRoot));
 assert.throws(()=>initializeLocalOwnerProfile(path));assert.deepEqual(readLocalOwnerProfile(path),profile);
 if(process.platform!=="win32"){assert.equal(lstatSync(path).mode&0o777,0o700);assert.equal(lstatSync(join(path,"owner-auth.json")).mode&0o777,0o600);}
}));
test("local profile refuses existing dirs, malformed hash config, DB links and workspace link",()=>fixture(parent=>{
 const path=join(parent,"Profile");mkdirSync(path);assert.throws(()=>initializeLocalOwnerProfile(path));
 const fresh=join(parent,"Fresh");initializeLocalOwnerProfile(fresh);
 const auth=join(fresh,"owner-auth.json"),original=readFileSync(auth);
 writeFileSync(auth,'[{"actorId":"user_owner","sha256":"bad"}]');assert.throws(()=>readLocalOwnerProfile(fresh));writeFileSync(auth,original);
 const db=join(fresh,"workspace.sqlite");mkdirSync(db);assert.throws(()=>readLocalOwnerProfile(fresh));rmSync(db,{recursive:true});
 if(process.platform!=="win32"){
  const ext=join(parent,"outside-file");writeFileSync(ext,"not a DB");symlinkSync(ext,db);assert.throws(()=>readLocalOwnerProfile(fresh));rmSync(db);
  symlinkSync(ext,db+".uap-writer");assert.throws(()=>readLocalOwnerProfile(fresh));rmSync(db+".uap-writer");
  linkSync(ext,db);assert.throws(()=>readLocalOwnerProfile(fresh));rmSync(db);
  symlinkSync(ext,db+".uap-writer");assert.throws(()=>readLocalOwnerProfile(fresh));rmSync(db+".uap-writer");
  symlinkSync(parent,join(fresh,"workspaces"));assert.throws(()=>readLocalOwnerProfile(fresh));rmSync(join(fresh,"workspaces"));
  const renamed=join(fresh,"auth-backup");renameSync(auth,renamed);symlinkSync(renamed,auth);assert.throws(()=>readLocalOwnerProfile(fresh));rmSync(auth);renameSync(renamed,auth);
  symlinkSync(fresh,join(parent,"alias"));assert.throws(()=>readLocalOwnerProfile(join(parent,"alias")));
 }
 assert.ok(readLocalOwnerProfile(fresh).config);
}));
test("profile mode is exclusive and redirected initialization cannot produce an identity",()=>fixture(parent=>{
 const path=join(parent,"New");
 const c=launchConfiguration(["--profile",path],{});assert.equal(c.profilePath,path);assert.equal(c.memory,false);assert.equal(c.dev,false);
 for(const args of [["--profile",path,"--dev"],["--profile",path,"--temporary-owner"],["--profile",path,"--memory"],["--profile"]])assert.throws(()=>launchConfiguration(args,{}));
 for(const env of [{UAP_LOCAL_AUTH_JSON:"[]"}, {UAP_DB_PATH:"forbidden"}, {UAP_WORKSPACE_ROOT:"forbidden"},{UAP_STORAGE:"sqlite"},{UAP_ENABLE_INSECURE_DEV_AUTH:"true"}])
  assert.throws(()=>launchConfiguration(["--profile",path],env));
 const result=spawnSync(process.execPath,[fileURLToPath(modulePath),"--init",path],{encoding:"utf8",timeout:7000});assert.equal(result.status,1);assert.throws(()=>lstatSync(path));assert.doesNotMatch(result.stdout+result.stderr,/[A-Za-z0-9_-]{43}/);
}));
