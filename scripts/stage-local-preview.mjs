/** Explicit publisher-side local preview staging. Never installs dependencies,
 * launches the app, accesses the network or copies user settings. */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync,statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename,dirname,isAbsolute,join,relative,resolve,sep } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_ROOT=fileURLToPath(new URL("../",import.meta.url));
const MANIFEST="PREVIEW-MANIFEST.json";
const FORMAT="uap-prebuilt-local-preview";
const DEPENDENCIES="install-frozen-lockfile-on-target";
const MAX_FILES=2000,MAX_FILE_BYTES=16*1024*1024,MAX_TOTAL_BYTES=128*1024*1024,MAX_MANIFEST_BYTES=1024*1024;
const SHA=/^[a-f0-9]{64}$/;
const RUNTIME_DIRS=new Set(["adapters","collaboration","environment","local-git","mcp-host","platform","sdk"]);
const ROOT_DIST=["server.js","server.d.ts"];
const PUBLIC=[
 "index.html","appearance.js","dashboard.css","dashboard.js","mcp-room-admin.js","mcp-room-register.js","room-repositories.js","room-references.js",
 "trio.html","trio.js","trio.css","messages.html","messages-group.js","messages.css","messages.js","internal-navigation-guard.js",
 "peer-room.html","peer-room.css","peer-room-ui.js","peer-group.html","peer-group-ui.js",
 "device-setup.html","device-setup.js","device-setup.css","file-pair.html","file-pair.css","file-pair-ui.js",
].map(name=>"public/"+name);
const FIXED=new Map([
 ...["LICENSE","package.json","bun.lock","Start-UAP-Preview.cmd","Start-UAP-Preview.sh","Start-UAP-Setup.cmd","Start-UAP-Setup.sh","Start-UAP-Browser.cmd","Start-UAP-Browser.sh",
 "scripts/launch-local.mjs","scripts/local-owner-profile.mjs","scripts/local-profile-snapshot.mjs","scripts/local-setup-guide.mjs","scripts/sqlite-snapshot.mjs",
 "scripts/touchpoint_observer.py","scripts/acp-provider-doctor.mjs","scripts/acp-initialize-probe.mjs","scripts/signaling-device-admin.mjs","scripts/stage-local-preview.mjs",
 "docs/QUICKSTART_LOCAL_TR.md","docs/LOCAL_LAUNCH_DIAGNOSTICS_TR.md","docs/UI_NAVIGATION_TR.md","docs/SQLITE_SNAPSHOT_TR.md",
 "docs/ACP_SETUP.md","docs/ACP_PROVIDER_PREFLIGHT_TR.md","docs/ACP_MODEL_SELECTOR_TR.md","docs/ACP_PLAN_COUNTS_TR.md","docs/WORK_RECORD_INSTRUCTION_TR.md","docs/MCP_SETUP.md","docs/MCP_HOST_BRIDGE_TR.md","docs/MCP_HOST_REPOSITORIES_TR.md","docs/LOCAL_BEARER_IDENTITY_TR.md","docs/PREBUILT_PREVIEW_TR.md","docs/LOCAL_SETUP_GUIDE_TR.md","docs/WINDOWS_PORTABLE_SETUP_TR.md","docs/LOCAL_PROCESS_RESOURCES_TR.md",
 "docs/BLENDER_SCENE_SDK_TR.md","docs/ROOM_REFERENCES_TR.md","docs/ROOM_REPOSITORIES_TR.md","docs/ROOM_REPOSITORY_SDK_TR.md","docs/ROOM_TASKS_TR.md","docs/ROOM_TASK_SDK_TR.md","docs/ROOM_NOTES_TR.md","docs/ROOM_NOTES_SDK_TR.md","docs/GAME_STATE_SDK_TR.md","docs/GAME_ENVIRONMENT_STREAM_TR.md","docs/PEER_OWNER_GROUP_TR.md","docs/SESSION_LABEL_TR.md","docs/STRUCTURAL_CONTEXT_API_TR.md","docs/STRUCTURAL_CONTEXT_GUIDANCE_TR.md","docs/STRUCTURAL_ACTION_VERIFICATION_TR.md","docs/HOST_STRUCTURAL_ACTION_RUNNER_TR.md","docs/DESKTOP_TOUCHPOINT_SETUP.md","docs/SESSION_LABEL_SDK_TR.md","docs/DEVICE_ENROLLMENT_INVITES_TR.md",
 "docs/BROWSER_OBSERVATION_SETUP.md","docs/MCP_FORK_PRESETS_TR.md","docs/PEER_SAFE_SETUP_TR.md","docs/PLAYWRIGHT_MCP_FIXTURE_TR.md","docs/VISUAL_FALLBACK_TR.md","integrations/minecraft-bedrock/README.tr.md","docs/SIGNALING_DEVICE_ADMIN_TR.md","docs/DEVICE_WORKER_STAGING_README_TR.md","docs/CLOUDFLARE_SIGNALING_TR.md",...PUBLIC].map(path=>[path,path]),
 ["README-ONIZLEME.md","README-ONIZLEME.md"],
]);
const REQUIRED_DIST=["dist/server.js","dist/server.d.ts","dist/platform/local-identity.js","dist/platform/sqlite-snapshot.js","dist/platform/work-record-preference.js","dist/collaboration/peer-sdk.js","dist/sdk/index.js","dist/environment/sdk.js","dist/mcp-host/stdio.js"];
class StageError extends Error {constructor(code){super("UAP-PREVIEW:"+code);}}
function fail(code){throw new StageError(code);}
function checked(code,action){try{return action();}catch(error){if(error instanceof StageError)throw error;return fail(code);}}
function hash(bytes){return createHash("sha256").update(bytes).digest("hex");}
function canonical(value){return Buffer.from(JSON.stringify(value,null,2)+"\n");}
function localAbsolute(path){return typeof path==="string"&&isAbsolute(path)&&(process.platform!=="win32"||!/^[/\\]{2}/.test(path));}
function inside(base,candidate){const r=relative(base,candidate);return r===""||(!isAbsolute(r)&&r!==".."&&!r.startsWith(".."+sep));}
function safePath(path){return typeof path==="string"&&path.length<=240&&path.split("/").every(part=>part.length>0&&!/[^A-Za-z0-9_.-]/.test(part)&&part!=="."&&part!=="..");}
function runtimePath(rel){return safePath(rel)&&rel.startsWith("dist/")&&((ROOT_DIST.includes(rel.slice(5)))||
 RUNTIME_DIRS.has(rel.split("/")[1])&&/\.(?:js|d\.ts)$/.test(rel));}
function exactKeys(value,keys){return value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));}
function physicalRoot(path,code){return checked(code,()=>{const stat=lstatSync(path);if(!stat.isDirectory()||stat.isSymbolicLink())fail(code);return realpathSync(path);});}
function pathInside(root,rel,code,kind){
 if(!safePath(rel))fail(code);
 let cursor=root;const parts=rel.split("/");
 for(let i=0;i<parts.length;i++){
  cursor=join(cursor,parts[i]);const info=checked(code,()=>lstatSync(cursor));
  if(info.isSymbolicLink()||(i<parts.length-1?!info.isDirectory():kind==="dir"?!info.isDirectory():!info.isFile()))fail(code);
 }
 if(!inside(root,checked(code,()=>realpathSync(cursor))))fail(code);
 return cursor;
}
function readRegular(root,rel,code,max=MAX_FILE_BYTES){
 const path=pathInside(root,rel,code,"file");
 const st=checked(code,()=>statSync(path));
 if(st.size<1||st.size>max)fail(code);
 const bytes=checked(code,()=>readFileSync(path));if(bytes.length!==st.size||bytes.length>max)fail(code);
 return bytes;
}
function listDir(root,rel,code){return checked(code,()=>readdirSync(pathInside(root,rel,code,"dir"),{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0));}
function walkFiles(root,rel,code,predicate,result=[],state={entries:0}){
 if(rel.split("/").length>20)fail(code);
 for(const entry of listDir(root,rel,code)){
  if(++state.entries>MAX_FILES*4)fail("LIMIT");
  const path=rel+"/"+entry.name;if(!safePath(path)||entry.isSymbolicLink())fail(code);
  if(entry.isDirectory()){const before=result.length;walkFiles(root,path,code,predicate,result,state);if(result.length===before)fail(code);}
  else if(entry.isFile()&&predicate(path))result.push(path);
  else fail(code);
  if(result.length>MAX_FILES)fail("LIMIT");
 }
 return result;
}
function distFiles(root,rel,allowTests){
 const code="DIST_LAYOUT",result=[];
 for(const entry of listDir(root,rel,code)){
  const path=rel+"/"+entry.name;
  if(allowTests&&entry.name==="tests"&&entry.isDirectory()&&!entry.isSymbolicLink())continue; // Never inspect test outputs in the source build.
  if(entry.isSymbolicLink())fail(code);
  if(entry.isDirectory()&&RUNTIME_DIRS.has(entry.name)){
   const before=result.length;walkFiles(root,path,code,p=>/\.(?:js|d\.ts)$/.test(p),result);if(result.length===before)fail(code);
  }else if(entry.isFile()&&ROOT_DIST.includes(entry.name))result.push(path);
  else fail(code);
 }
 if(result.length>MAX_FILES)fail("LIMIT");
 return result.sort();
}
function exactPaths(a,b,code){if(a.length!==b.length||a.some((path,i)=>path!==b[i]))fail(code);}
function publicCheck(root){
 const entries=listDir(root,"public","PUBLIC_LAYOUT");
 if(entries.length!==PUBLIC.length||entries.some(entry=>!entry.isFile()||entry.isSymbolicLink()))fail("PUBLIC_LAYOUT");
 exactPaths(entries.map(entry=>"public/"+entry.name).sort(),[...PUBLIC].sort(),"PUBLIC_LAYOUT");
}
function fixedSnapshot(root){
 publicCheck(root);
 const files=new Map();let total=0;
 for(const [destination,source] of FIXED){
  const bytes=readRegular(root,source,"FIXED_ASSET");total+=bytes.length;if(total>MAX_TOTAL_BYTES)fail("LIMIT");files.set(destination,bytes);
 }
 return files;
}
function sourceFingerprint(root,fixed){
 const paths=["src/server.ts","tsconfig.json"];
 for(const entry of listDir(root,"src","SOURCE_LAYOUT")){
  if(entry.name==="server.ts"&&entry.isFile()&&!entry.isSymbolicLink())continue;
  if(entry.name==="tests"&&entry.isDirectory()&&!entry.isSymbolicLink())continue;
  if(!entry.isDirectory()||entry.isSymbolicLink()||!RUNTIME_DIRS.has(entry.name))fail("SOURCE_LAYOUT");
  walkFiles(root,"src/"+entry.name,"SOURCE_LAYOUT",path=>/\.ts$/.test(path),paths);
 }
 const content=createHash("sha256");
 let total=0;
 for(const path of paths.sort()){
  const bytes=readRegular(root,path,"SOURCE_INPUT");total+=bytes.length;if(total>MAX_TOTAL_BYTES)fail("LIMIT");
  content.update(JSON.stringify([path,bytes.length,hash(bytes)])+"\n");
 }
 for(const [path,bytes] of [...fixed.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0))
  content.update(JSON.stringify([path,bytes.length,hash(bytes)])+"\n");
 return content.digest("hex");
}
function compilerEntry(root){
 return checked("LOCAL_COMPILER",()=>{
  const dependencies=realpathSync(join(root,"node_modules"));
  const pkg=realpathSync(join(root,"node_modules","typescript"));
  const entry=realpathSync(join(pkg,"bin","tsc"));
  if(!inside(root,dependencies)||!inside(dependencies,pkg)||!inside(pkg,entry)||!statSync(entry).isFile())fail("LOCAL_COMPILER");
  const manifestPath=realpathSync(join(pkg,"package.json"));
  if(!inside(pkg,manifestPath)||!statSync(manifestPath).isFile()||statSync(manifestPath).size>1024*1024)fail("LOCAL_COMPILER");
  const manifest=JSON.parse(readFileSync(manifestPath,"utf8"));
  if(manifest.name!=="typescript")fail("LOCAL_COMPILER");
  return entry;
 });
}
function freshBuild(root,remainingBytes){
 // This is the repository's deliberately simple local project configuration.
 // Reject extra project/output directives rather than letting a changed
 // tsconfig write outside the disposable outDir or broaden source discovery.
 const config=checked("BUILD_CONFIG",()=>JSON.parse(readRegular(root,"tsconfig.json","BUILD_CONFIG").toString("utf8")));
 const allowedOptions=["target","module","moduleResolution","outDir","rootDir","strict","declaration","esModuleInterop",
  "skipLibCheck","forceConsistentCasingInFileNames","resolveJsonModule"];
 if(!exactKeys(config,["compilerOptions","include","exclude"])||!exactKeys(config.compilerOptions,allowedOptions)||
  config.compilerOptions.rootDir!=="src"||config.compilerOptions.outDir!=="dist"||
  JSON.stringify(config.include)!=='["src/**/*"]'||JSON.stringify(config.exclude)!=='["node_modules","dist"]')fail("BUILD_CONFIG");
 const allocated=checked("TEMP_BUILD",()=>mkdtempSync(join(tmpdir(),"uap-preview-build-")));
 try{
  const tmp=checked("TEMP_BUILD",()=>realpathSync(allocated));
  const output=join(tmp,"dist");
  const result=spawnSync(process.execPath,[compilerEntry(root),"--project",join(root,"tsconfig.json"),"--outDir",output,"--pretty","false"],{
   cwd:root,shell:false,stdio:["ignore","pipe","pipe"],timeout:120000,maxBuffer:1024*1024,
   env:{PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,SystemRoot:process.env.SystemRoot,
    TMPDIR:process.env.TMPDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,PATHEXT:process.env.PATHEXT},
  });
  if(result.status!==0||result.error)fail("LOCAL_BUILD_VERIFICATION");
  const files=distFiles(tmp,"dist",true),existing=distFiles(root,"dist",true);
  exactPaths(files,existing,"STALE_OR_EXTRA_DIST");
  const snapshots=new Map();let total=0;
  for(const rel of files){
   const emitted=readRegular(tmp,rel,"FRESH_BUILD");
   const built=readRegular(root,rel,"BUILT_ASSET");
   if(!emitted.equals(built))fail("STALE_OR_CHANGED_DIST");
   total+=built.length;if(total>remainingBytes)fail("LIMIT");
   snapshots.set(rel,built);
  }
  for(const rel of REQUIRED_DIST)if(!snapshots.has(rel))fail("REQUIRED_DIST");
  return snapshots;
 }finally{checked("TEMP_CLEANUP",()=>rmSync(allocated,{recursive:true,force:true,maxRetries:5,retryDelay:100}));}
}
function checkOutput(root,output){
 if(!localAbsolute(output)||output.endsWith(sep)||basename(output)==="."||basename(output)==="..")fail("OUTPUT_PATH");
 const parent=physicalRoot(dirname(resolve(output)),"OUTPUT_PARENT");
 const path=join(parent,basename(output));
 if(inside(root,path)||inside(path,root))fail("OUTPUT_SCOPE");
 try{lstatSync(path);fail("OUTPUT_EXISTS");}catch(error){if(error instanceof StageError)throw error;if(error?.code!=="ENOENT")fail("OUTPUT_PATH");}
 return path;
}
function boundedManifest(files,sourceInputsSha256){
 let bytes=0;
 if(files.size<1||files.size>MAX_FILES)fail("LIMIT");
 const records=[...files.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,data])=>{
  bytes+=data.length;if(bytes>MAX_TOTAL_BYTES)fail("LIMIT");
  return {path,bytes:data.length,sha256:hash(data)};
 });
 return {format:FORMAT,schemaVersion:1,dependencyPolicy:DEPENDENCIES,sourceInputsSha256,files:records};
}
function mkdirParents(root,path){
 let cursor=root;for(const part of path.split("/").slice(0,-1)){
  cursor=join(cursor,part);
  try{mkdirSync(cursor);}catch(error){if(error?.code!=="EEXIST")fail("STAGE_WRITE");}
  const stat=checked("STAGE_WRITE",()=>lstatSync(cursor));if(!stat.isDirectory()||stat.isSymbolicLink())fail("STAGE_WRITE");
 }
}
function verifyDirectory(directory,expectedHash){
 const root=physicalRoot(directory,"VERIFY_ROOT");
 const manifestBytes=readRegular(root,MANIFEST,"MANIFEST_MISSING",MAX_MANIFEST_BYTES);
 const digest=hash(manifestBytes);if(expectedHash!==undefined&&digest!==expectedHash)fail("MANIFEST_HASH");
 const raw=checked("MANIFEST_FORMAT",()=>JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(manifestBytes)));
 if(!exactKeys(raw,["format","schemaVersion","dependencyPolicy","sourceInputsSha256","files"])||
  raw.format!==FORMAT||raw.schemaVersion!==1||raw.dependencyPolicy!==DEPENDENCIES||typeof raw.sourceInputsSha256!=="string"||
  raw.sourceInputsSha256.length!==64||!SHA.test(raw.sourceInputsSha256)||!Array.isArray(raw.files)||raw.files.length<1||raw.files.length>MAX_FILES||
  !canonical(raw).equals(manifestBytes))fail("MANIFEST_FORMAT"); // duplicate/escaped/alternate JSON cannot match canonical bytes
 const expected=new Set(),dist=[],managed=new Map([["scripts",[]],["docs",[]]]);
 let previous="",total=0;
 for(const item of raw.files){
  if(!exactKeys(item,["path","bytes","sha256"])||!safePath(item.path)||(!FIXED.has(item.path)&&!runtimePath(item.path))||
   item.path<=previous||!Number.isSafeInteger(item.bytes)||item.bytes<1||item.bytes>MAX_FILE_BYTES||
   typeof item.sha256!=="string"||item.sha256.length!==64||!SHA.test(item.sha256))fail("MANIFEST_FORMAT");
  previous=item.path;expected.add(item.path);total+=item.bytes;if(total>MAX_TOTAL_BYTES)fail("LIMIT");
  if(runtimePath(item.path))dist.push(item.path);
  const group=managed.get(item.path.split("/")[0]);if(group)group.push(item.path);
  const file=readRegular(root,item.path,"FILE_MISSING_OR_INVALID");
  if(file.length!==item.bytes||hash(file)!==item.sha256)fail("FILE_HASH");
 }
 for(const rel of [...FIXED.keys(),...REQUIRED_DIST])if(!expected.has(rel))fail("MANIFEST_REQUIRED");
 publicCheck(root);exactPaths(distFiles(root,"dist",false),dist,"EXTRA_DIST");
 for(const [group,paths] of managed)exactPaths(walkFiles(root,group,"EXTRA_MANAGED_ASSET",p=>expected.has(p)).sort(),paths.sort(),"EXTRA_MANAGED_ASSET");
 return {digest,files:expected.size};
}
function stage(outputPath){
 const root=physicalRoot(SOURCE_ROOT.replace(/[\\/]+$/,""),"SOURCE_ROOT"),output=checkOutput(root,outputPath);
 const fixed=fixedSnapshot(root),before=sourceFingerprint(root,fixed);
 const budget=MAX_TOTAL_BYTES-[...fixed.values()].reduce((total,bytes)=>total+bytes.length,0);
 const built=freshBuild(root,budget);
 // Detect allowed inputs changed during the independent local build, then
 // copy the detached byte snapshots only; never copy arbitrary directory trees.
 if(sourceFingerprint(root,fixedSnapshot(root))!==before)fail("SOURCE_CHANGED");
 const files=new Map([...fixed,...built]);
 const manifest=boundedManifest(files,before),bytes=canonical(manifest);
 if(bytes.length>MAX_MANIFEST_BYTES)fail("LIMIT");
 // Atomic reservation: mkdir must fail if any existing output appears. Only
 // exclusive writes to a freshly reserved directory; manifest written last.
 try{mkdirSync(output,{mode:0o700});}catch(error){fail(error?.code==="EEXIST"?"OUTPUT_EXISTS":"STAGE_WRITE");}
 for(const [path,data] of files){
  mkdirParents(output,path);checked("STAGE_WRITE",()=>writeFileSync(join(output,...path.split("/")),data,{flag:"wx",mode:0o600}));
 }
 checked("STAGE_WRITE",()=>writeFileSync(join(output,MANIFEST),bytes,{flag:"wx",mode:0o600}));
 const verified=verifyDirectory(output,hash(bytes));
 console.log("UAP local preview staged and verified: "+verified.files+" allowlisted files. Locked dependencies must be installed on target OS; no install/build on target performed.");
 console.log("PREVIEW_MANIFEST_SHA256="+verified.digest);
}
function main(){
 const args=process.argv.slice(2);
 if(args.length===2&&args[0]==="--output"&&localAbsolute(args[1]))return stage(args[1]);
 if((args.length===2||args.length===4)&&args[0]==="--verify"&&localAbsolute(args[1])&&
   (args.length===2||args[2]==="--expect-manifest-sha256"&&args[3].length===64&&SHA.test(args[3]))){
  const verified=verifyDirectory(args[1],args[3]);console.log("UAP preview verified: "+verified.files+" listed files; installed dependencies and other user data not checked.");
  console.log("PREVIEW_MANIFEST_SHA256="+verified.digest);return;
 }
 fail("USAGE");
}
try{main();}catch(error){
 console.error(error instanceof StageError?error.message:"UAP-PREVIEW:UNEXPECTED");
 console.error("Preview staging/verification not completed. Do not use a partial output. Existing directories are never overwritten.");
 process.exitCode=1;
}
