/** Actual local prebuilt staging, manifest/source regressions and loopback
 * launch. Installed dependencies copied ONLY into disposable test preview. */
import assert from "node:assert/strict";
import { createHash,randomBytes } from "node:crypto";
import { spawn,spawnSync } from "node:child_process";
import { copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname,join,relative,resolve,sep } from "node:path";
import { fileURLToPath } from "node:url";
import { copyPortableFixtureTree } from "./portable-fixture-copy.mjs";
import { initializeLocalOwnerProfile, readLocalOwnerProfile } from "./local-owner-profile.mjs";
import { SQLitePlatformStore } from "../dist/platform/sqlite.js";
const root=fileURLToPath(new URL("../",import.meta.url)),fixture=mkdtempSync(join(tmpdir(),"uap-prebuilt-smoke-"));
const entry=join(root,"scripts","stage-local-preview.mjs"),marker="PRIVATE_STAGE_FIXTURE_NEVER_COPIED";
const portableWrapper=readFileSync(join(root,"packaging","windows-portable","Start-UAP-Portable.cmd"),"utf8");
assert.match(portableWrapper,/cd \/d "%~dp0app"/i);
assert.match(portableWrapper,/docs\\LOCAL_SETUP_GUIDE_TR\.md/);
assert.doesNotMatch(portableWrapper,/app\\docs\\LOCAL_SETUP_GUIDE_TR\.md/);
const portableBuilder=readFileSync(join(root,"scripts","build-windows-portable.ps1"),"utf8");
for(const text of ["127.0.0.1","Yerel Bearer","Ctrl+C","URL'ye","parola kasasına"])
 assert.ok(portableBuilder.includes(text),"generated portable README misses first-run instruction: "+text);
console.log("PASS portable launcher failure help is relative to app CWD; generated README explains loopback URL, local Bearer, token handling and Ctrl+C");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const env={PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,SystemRoot:process.env.SystemRoot,
 TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,PATHEXT:process.env.PATHEXT,NODE_ENV:"development",HOST:"127.0.0.1",PORT:"0"};
function invoke(script,args,expected,code,extra={},readJson=false){
 const result=spawnSync(process.execPath,[script,...args],{cwd:fixture,env:{...env,...extra},encoding:"utf8",timeout:180000});
 const output=(result.stdout||"")+(result.stderr||"");
 assert.ifError(result.error);
 assert.equal(output.includes(marker),false,"private fixture marker exposed");
 assert.equal(result.status,expected,"unexpected stage/launcher exit; "+(code||"expected success"));
 if(code)assert.ok(output.includes("UAP-PREVIEW:"+code),"expected fixed failure category absent: "+code);
 if(readJson){
  const diagnostics=result.stderr.trim().split(/\r?\n/).filter(line=>line &&
   !/^\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time$/.test(line) &&
   !/^\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)$/.test(line));
  assert.equal(diagnostics.length,0,"unexpected snapshot CLI stderr");
  return JSON.parse(result.stdout);
 }
 return output;
}
const verify=(release,digest)=>invoke(join(release,"scripts","stage-local-preview.mjs"),["--verify",release,"--expect-manifest-sha256",digest],0);
function stage(sourceScript,out){
 const text=invoke(sourceScript,["--output",out],0);
 const digest=/PREVIEW_MANIFEST_SHA256=([a-f0-9]{64})/.exec(text)?.[1];
 assert.ok(digest);assert.equal(digest,hash(readFileSync(join(out,"PREVIEW-MANIFEST.json"))));
 return digest;
}
function rejects(sourceScript,out,category){
 invoke(sourceScript,["--output",out],1,category);assert.equal(existsSync(out),false,"invalid input created output");
}
let child,done;
try{
 const release=join(fixture,"Önizleme Kopyası");
 const digest=stage(entry,release);
 const manifestFile=join(release,"PREVIEW-MANIFEST.json"),manifestBytes=readFileSync(manifestFile),manifest=JSON.parse(manifestBytes);
 assert.ok(manifest.files.length>100&&manifest.files.length<2000);
 for(const path of ["src","node_modules",".git",".env","profiles","test-logs","dist/tests","data.sqlite","config.json","tsconfig.json"])
  assert.equal(existsSync(join(release,path)),false,"excluded path unexpectedly created");
 verify(release,digest);
 for(const path of ["Start-UAP-Setup.cmd","Start-UAP-Setup.sh","Start-UAP-Browser.cmd","Start-UAP-Browser.sh","scripts/local-setup-guide.mjs","scripts/local-profile-snapshot.mjs","docs/LOCAL_SETUP_GUIDE_TR.md","docs/WINDOWS_PORTABLE_SETUP_TR.md"])
  assert.ok(manifest.files.some(f=>f.path===path)&&existsSync(join(release,path)),"required setup asset not staged");
 const guide=join(release,"scripts","local-setup-guide.mjs");
 assert.match(invoke(guide,["--help"],0),/etkileşimli terminalde/);
 invoke(guide,[],1);
 console.log("PASS staged local setup guide, wrappers and documentation included; non-TTY refuses to start");
 for(const name of ["Start-UAP-Browser.cmd","Start-UAP-Browser.sh"]){
  const wrapper=readFileSync(join(release,name),"utf8");assert.match(wrapper,/--temporary-owner --open-browser/);
 }
 for(const name of ["Start-UAP-Preview.cmd","Start-UAP-Preview.sh","Start-UAP-Setup.cmd","Start-UAP-Setup.sh"])
  assert.doesNotMatch(readFileSync(join(release,name),"utf8"),/--open-browser/);

 for(const path of ["docs/BLENDER_SCENE_SDK_TR.md","docs/ROOM_REFERENCES_TR.md","docs/ROOM_REPOSITORIES_TR.md","docs/ROOM_REPOSITORY_SDK_TR.md","docs/MCP_HOST_BRIDGE_TR.md","docs/MCP_HOST_REPOSITORIES_TR.md","docs/LOCAL_BEARER_IDENTITY_TR.md","docs/ROOM_TASKS_TR.md","docs/ROOM_TASK_SDK_TR.md","docs/ROOM_NOTES_TR.md","docs/ROOM_NOTES_SDK_TR.md","docs/GAME_STATE_SDK_TR.md","docs/GAME_ENVIRONMENT_STREAM_TR.md","docs/PEER_OWNER_GROUP_TR.md","docs/SESSION_LABEL_TR.md","docs/STRUCTURAL_CONTEXT_API_TR.md","docs/STRUCTURAL_CONTEXT_GUIDANCE_TR.md","docs/STRUCTURAL_ACTION_VERIFICATION_TR.md","docs/HOST_STRUCTURAL_ACTION_RUNNER_TR.md","docs/DESKTOP_TOUCHPOINT_SETUP.md","docs/SESSION_LABEL_SDK_TR.md","docs/DEVICE_ENROLLMENT_INVITES_TR.md",
   "docs/BROWSER_OBSERVATION_SETUP.md","docs/MCP_FORK_PRESETS_TR.md","docs/PEER_SAFE_SETUP_TR.md","docs/PLAYWRIGHT_MCP_FIXTURE_TR.md","docs/WINDOWS_PORTABLE_SETUP_TR.md","docs/VISUAL_FALLBACK_TR.md","integrations/minecraft-bedrock/README.tr.md","docs/SIGNALING_DEVICE_ADMIN_TR.md","docs/DEVICE_WORKER_STAGING_README_TR.md","docs/CLOUDFLARE_SIGNALING_TR.md","scripts/signaling-device-admin.mjs","scripts/acp-initialize-probe.mjs","public/room-references.js",
   "docs/WORK_RECORD_INSTRUCTION_TR.md","dist/platform/work-record-preference.js","dist/platform/session-label-contract.js","dist/platform/room-note-contract.js","dist/collaboration/device-enrollment-invite.js","dist/environment/browser-viewport-verification.js","dist/environment/context-control-states.js","dist/environment/context-game-state.js","dist/environment/game-destination-verification.js","dist/environment/local-game-context-tool.js","dist/environment/context-explanation.js","dist/collaboration/peer-text-send-tool.js","public/device-setup.html"])
   assert.ok(manifest.files.some(f=>f.path===path)&&existsSync(join(release,path)),"required current functionality/guide not staged");
 const listedDocs=new Set(JSON.parse(readFileSync(join(release,"PREVIEW-MANIFEST.json"),"utf8")).files.map(row=>row.path));
 for(const rel of listedDocs){
  if(!rel.endsWith(".md"))continue;
  const text=readFileSync(join(release,rel),"utf8");
  for(const match of text.matchAll(/\]\(([^) ]+\.md(?:#[^ )]+)?)\)/g)){
   const target=match[1].split("#")[0];if(target.includes("://"))continue;
   const resolved=relative(release,resolve(release,dirname(rel),target)).split(sep).join("/");
   assert.ok(listedDocs.has(resolved),"Missing packaged Markdown link from "+rel);
  }
 }
 assert.match(readFileSync(join(release,"README-ONIZLEME.md"),"utf8"),/Start-UAP-Setup\.cmd/);
 console.log("PASS root quickstart and all relative packaged Markdown document links resolve; guides only, no extra runtime integration");
 console.log("PASS release includes current local task/label, device invite and environment runtime and guides; no operator credential or user profile included");

 invoke(entry,["--output",release],1,"OUTPUT_EXISTS");assert.equal(hash(readFileSync(manifestFile)),digest);
 invoke(join(release,"scripts","stage-local-preview.mjs"),["--verify",release,"--expect-manifest-sha256","0".repeat(64)],1,"MANIFEST_HASH");
 const asset=join(release,"public","dashboard.js"),assetBytes=readFileSync(asset);
 writeFileSync(asset,Buffer.concat([assetBytes,Buffer.from(marker)]));
 invoke(entry,["--verify",release],1,"FILE_HASH");writeFileSync(asset,assetBytes);
 rmSync(asset);invoke(entry,["--verify",release],1,"FILE_MISSING_OR_INVALID");writeFileSync(asset,assetBytes);
 writeFileSync(join(release,"dist","extra.js"),"// "+marker);
 invoke(entry,["--verify",release],1,"DIST_LAYOUT");rmSync(join(release,"dist","extra.js"));
 // Canonical manifest verification rejects duplicate JSON keys; external
 // trusted hash remains the authenticity comparison, not a signature.
 const duplicate=manifestBytes.toString("utf8").replace('"format":','"format":"uap-prebuilt-local-preview","format":');
 writeFileSync(manifestFile,duplicate);invoke(entry,["--verify",release],1,"MANIFEST_FORMAT");writeFileSync(manifestFile,manifestBytes);
 verify(release,digest);
 console.log("PASS actual staged Unicode preview: exact content hash, existing output protected, altered/missing file, extra dist, duplicate manifest, wrong expected hash rejected");

 // Local installed dependencies are deliberately NOT in the staged package.
 // Copy them only in this disposable same-platform fixture to launch it.
 copyPortableFixtureTree(join(root,"node_modules"),join(release,"node_modules"));
 const profileCli=join(release,"scripts","local-profile-snapshot.mjs");
 const syntheticProfile=join(fixture,"synthetic backup source profile"),syntheticRestored=join(fixture,"synthetic restored profile"),syntheticBackup=join(fixture,"synthetic offline backup.sqlite");
 initializeLocalOwnerProfile(syntheticProfile);initializeLocalOwnerProfile(syntheticRestored);
 const syntheticSource=readLocalOwnerProfile(syntheticProfile),syntheticTarget=readLocalOwnerProfile(syntheticRestored);
 const syntheticStore=new SQLitePlatformStore(syntheticSource.databasePath);
 try {
  const workspace=syntheticStore.createWorkspace("Synthetic offline snapshot fixture","user_owner",{workspaceId:"staged-snapshot-workspace"});
  syntheticStore.createRoom(workspace.workspaceId,"user_owner","Synthetic offline room",{roomId:"staged-snapshot-room"});
 } finally { syntheticStore.close(); }
 const stagedValidate=invoke(profileCli,["validate",syntheticProfile],0,undefined,{},true);
 assert.equal(stagedValidate.schemaVersion,8);assert.equal(stagedValidate.databaseOnly,true);assert.equal(stagedValidate.authCopied,false);
 const stagedBackup=invoke(profileCli,["backup",syntheticProfile,syntheticBackup],0,undefined,{},true);
 assert.equal(stagedBackup.databaseOnly,true);assert.equal(stagedBackup.workspaceFilesCopied,false);
 const stagedRestore=invoke(profileCli,["restore-new-profile",syntheticBackup,syntheticRestored],0,undefined,{},true);
 assert.equal(stagedRestore.databaseOnly,true);assert.equal(stagedRestore.authCopied,false);assert.equal(existsSync(syntheticTarget.databasePath),true);
 const restoredStore=new SQLitePlatformStore(syntheticTarget.databasePath);
 try { assert.deepEqual(restoredStore.listRooms("staged-snapshot-workspace","user_owner").map(row=>row.roomId),["staged-snapshot-room"]); }
 finally { restoredStore.close(); }
 assert.equal(existsSync(join(syntheticProfile,"owner-auth.json")),true,"backup must preserve original profile identity file");
 console.log("PASS staged profile-snapshot helper validates, backs up and restores only disposable offline SQLite into a new synthetic profile");
 verify(release,digest);
 const token=randomBytes(32).toString("base64url"),fingerprint=hash(token);
 const auth=JSON.stringify([{actorId:"user_owner",sha256:fingerprint}]);
 const launch=join(release,"scripts","launch-local.mjs"),privateDir=join(fixture,"must-not-create-data");
 const runtimeEnv={...env,UAP_LOCAL_AUTH_JSON:auth,UAP_DB_PATH:join(privateDir,"data.sqlite"),UAP_WORKSPACE_ROOT:join(privateDir,"workspaces")};
 const check=invoke(launch,["--check","--memory"],0,undefined,runtimeEnv);
 assert.ok(check.includes("ön kontrol geçti"));assert.ok(!check.includes(token)&&!check.includes(fingerprint));
 child=spawn(process.execPath,[launch,"--memory","--port","0"],{cwd:fixture,env:runtimeEnv,stdio:["ignore","pipe","pipe"],shell:false});
 let stdout="",stderr="";child.stdout.on("data",part=>stdout+=String(part));child.stderr.on("data",part=>stderr+=String(part));
 done=once(child,"exit");let port;
 for(let i=0;i<250&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];if(child.exitCode!==null)break;if(!port)await new Promise(r=>setTimeout(r,40));}
 assert.ok(port,"prebuilt launcher did not start");
 const base="http://127.0.0.1:"+port;
 const ui=await fetch(base+"/ui/dashboard.js",{signal:AbortSignal.timeout(5000)});assert.equal(ui.status,200);assert.ok((await ui.text()).length>0);
 const mcpRegistration=await fetch(base+"/ui/mcp-room-register.js",{signal:AbortSignal.timeout(5000)});assert.equal(mcpRegistration.status,200);assert.ok((await mcpRegistration.text()).length>0);
 assert.equal((await fetch(base+"/api/identity",{signal:AbortSignal.timeout(5000)})).status,401);
 const identity=await fetch(base+"/api/identity",{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(5000)});
 assert.equal(identity.status,200);assert.deepEqual(await identity.json(),{actorId:"user_owner",mode:"local-bearer"});
 child.kill("SIGTERM");const force=setTimeout(()=>child.kill("SIGKILL"),5000);
 let stopped;try{stopped=await done;}finally{clearTimeout(force);}
 if(process.platform!=="win32")assert.deepEqual(stopped,[0,null]);
 assert.ok(!stdout.includes(token)&&!stderr.includes(token)&&!stdout.includes(fingerprint)&&!stderr.includes(fingerprint));
 assert.equal(existsSync(join(privateDir,"data.sqlite")),false);
 await assert.rejects(fetch(base+"/api/identity",{signal:AbortSignal.timeout(1000)}));
 console.log("PASS actual staged prebuilt loopback Bearer launch, static UI, unauthorized denial and shutdown; no real account/DB");
 // Exercise the actual packaged launcher with a disposable persistent owner
 // profile. Only preference metadata belongs to it, not AI note contents.
 const recordProfile=join(fixture,"synthetic record profile");
 const {token:recordToken}=initializeLocalOwnerProfile(recordProfile);
 const recordPref=join(recordProfile,"workspace.sqlite.work-record-preference.json");
 const recordHash=hash(recordToken);
 for(const [before,change] of [[false,true],[true,false],[false,undefined]]){
  child=spawn(process.execPath,[launch,"--profile",recordProfile,"--port","0"],
    {cwd:fixture,env,stdio:["ignore","pipe","pipe"],shell:false});
  let out="",err="";child.stdout.on("data",part=>out+=String(part));child.stderr.on("data",part=>err+=String(part));
  done=once(child,"exit");let profilePort;
  for(let i=0;i<250&&!profilePort;i++){
   profilePort=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(out)?.[1];
   if(child.exitCode!==null||child.signalCode!==null)break;
   if(!profilePort)await new Promise(r=>setTimeout(r,40));
  }
  assert.ok(profilePort,"persistent packaged profile did not start");
  const endpoint="http://127.0.0.1:"+profilePort+"/api/settings/work-record-instruction";
  const pref=async(value)=>{
   const res=await fetch(endpoint,{method:value===undefined?"GET":"PUT",headers:{Authorization:"Bearer "+recordToken,"content-type":"application/json"},
    body:value===undefined?undefined:JSON.stringify({enabled:value}),signal:AbortSignal.timeout(5000)});
   assert.equal(res.status,200);return res.json();
  };
  assert.deepEqual(await pref(),{enabled:before});
  if(change!==undefined)assert.deepEqual(await pref(change),{enabled:change});
  child.kill("SIGTERM");const timeout=setTimeout(()=>child.kill("SIGKILL"),5000);
  let outcome;try{outcome=await done;}finally{clearTimeout(timeout);}
  if(process.platform!=="win32")assert.deepEqual(outcome,[0,null]);
  assert.ok(!out.includes(recordToken)&&!err.includes(recordToken)&&!out.includes(recordHash)&&!err.includes(recordHash));
  const stored=change??before;assert.deepEqual(JSON.parse(readFileSync(recordPref,"utf8")),stored?["user_owner"]:[]);
 }
 assert.equal(existsSync(join(release,"workspace.sqlite.work-record-preference.json")),false);
 console.log("PASS actual staged persistent launcher: preference survives enable/disable restarts, separate profile metadata, no note files copied");


 // Independent source fixture, never edit the real source checkout.
 const source=join(fixture,"synthetic source");mkdirSync(source);
 for(const dir of ["src","dist","public","node_modules"])copyPortableFixtureTree(join(root,dir),join(source,dir));
 for(const path of ["LICENSE","README-ONIZLEME.md","package.json","bun.lock","tsconfig.json","Start-UAP-Preview.cmd","Start-UAP-Preview.sh","Start-UAP-Setup.cmd","Start-UAP-Setup.sh","Start-UAP-Browser.cmd","Start-UAP-Browser.sh",
  "scripts/stage-local-preview.mjs","scripts/launch-local.mjs","scripts/local-owner-profile.mjs","scripts/local-profile-snapshot.mjs","scripts/local-setup-guide.mjs","scripts/sqlite-snapshot.mjs",
  "scripts/touchpoint_observer.py","scripts/acp-provider-doctor.mjs","scripts/acp-initialize-probe.mjs","scripts/signaling-device-admin.mjs","docs/QUICKSTART_LOCAL_TR.md","docs/LOCAL_LAUNCH_DIAGNOSTICS_TR.md",
  "docs/SQLITE_SNAPSHOT_TR.md","docs/UI_NAVIGATION_TR.md","docs/ACP_SETUP.md","docs/ACP_PROVIDER_PREFLIGHT_TR.md","docs/ACP_MODEL_SELECTOR_TR.md","docs/ACP_PLAN_COUNTS_TR.md","docs/WORK_RECORD_INSTRUCTION_TR.md","docs/MCP_SETUP.md","docs/PREBUILT_PREVIEW_TR.md","docs/LOCAL_SETUP_GUIDE_TR.md","docs/LOCAL_PROCESS_RESOURCES_TR.md",
  "docs/BLENDER_SCENE_SDK_TR.md","docs/ROOM_REFERENCES_TR.md","docs/ROOM_REPOSITORIES_TR.md","docs/ROOM_REPOSITORY_SDK_TR.md","docs/MCP_HOST_BRIDGE_TR.md","docs/MCP_HOST_REPOSITORIES_TR.md","docs/LOCAL_BEARER_IDENTITY_TR.md","docs/ROOM_TASKS_TR.md","docs/ROOM_TASK_SDK_TR.md","docs/ROOM_NOTES_TR.md","docs/ROOM_NOTES_SDK_TR.md","docs/GAME_STATE_SDK_TR.md","docs/GAME_ENVIRONMENT_STREAM_TR.md","docs/PEER_OWNER_GROUP_TR.md","docs/SESSION_LABEL_TR.md","docs/STRUCTURAL_CONTEXT_API_TR.md","docs/STRUCTURAL_CONTEXT_GUIDANCE_TR.md","docs/STRUCTURAL_ACTION_VERIFICATION_TR.md","docs/HOST_STRUCTURAL_ACTION_RUNNER_TR.md","docs/DESKTOP_TOUCHPOINT_SETUP.md","docs/SESSION_LABEL_SDK_TR.md","docs/DEVICE_ENROLLMENT_INVITES_TR.md",
  "docs/BROWSER_OBSERVATION_SETUP.md","docs/MCP_FORK_PRESETS_TR.md","docs/PEER_SAFE_SETUP_TR.md","docs/PLAYWRIGHT_MCP_FIXTURE_TR.md","docs/WINDOWS_PORTABLE_SETUP_TR.md","docs/VISUAL_FALLBACK_TR.md","integrations/minecraft-bedrock/README.tr.md","docs/SIGNALING_DEVICE_ADMIN_TR.md","docs/DEVICE_WORKER_STAGING_README_TR.md","docs/CLOUDFLARE_SIGNALING_TR.md"]){
  const target=join(source,...path.split("/"));mkdirSync(dirname(target),{recursive:true});copyFileSync(join(root,...path.split("/")),target);
 }
 for(const path of [".env",".git/config","profile/auth.json","data.sqlite","workspace.sqlite.work-record-preference.json","test-logs/private.log","config.json"]){
  const target=join(source,...path.split("/"));mkdirSync(dirname(target),{recursive:true});writeFileSync(target,marker);
 }
 const clonedEntry=join(source,"scripts","stage-local-preview.mjs"),cleanRelease=join(fixture,"clean synthetic release");
 stage(clonedEntry,cleanRelease);
 for(const path of [".env",".git","profile","data.sqlite","workspace.sqlite.work-record-preference.json","test-logs","config.json","src","dist/tests","node_modules"])assert.equal(existsSync(join(cleanRelease,path)),false);
 const built=join(source,"dist","server.js"),original=readFileSync(built);
 writeFileSync(built,Buffer.concat([original,Buffer.from("\n// "+marker)]));
 rejects(clonedEntry,join(fixture,"stale-out"),"STALE_OR_CHANGED_DIST");writeFileSync(built,original);
 writeFileSync(join(source,"dist","platform","obsolete.js"),"// "+marker);
 rejects(clonedEntry,join(fixture,"extra-out"),"STALE_OR_EXTRA_DIST");rmSync(join(source,"dist","platform","obsolete.js"));
 rmSync(built);rejects(clonedEntry,join(fixture,"missing-out"),"STALE_OR_EXTRA_DIST");writeFileSync(built,original);
 rmSync(join(source,"public","dashboard.js"));rejects(clonedEntry,join(fixture,"missing-public-out"),"PUBLIC_LAYOUT");
 console.log("PASS source markers excluded; stale/changed/missing/extra compiled artifacts, unsafe build config and missing public asset fail before output creation");
 console.log("PASS complete prebuilt staging smoke; no dependency installation/network outside loopback, user accounts or installer");
}finally{
 if(child&&child.exitCode===null&&child.signalCode===null){child.kill("SIGKILL");await done;}
 rmSync(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
