/** Explicit offline/local database-only backup and restore for an owner profile.
 * No profile token export, workspace file copy, overwrite, auto recovery, cloud,
 * or implicit path discovery. User chooses trusted absolute local paths. */
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readLocalOwnerProfile } from "./local-owner-profile.mjs";
const root=resolve(fileURLToPath(new URL("../",import.meta.url)));
const usage="node scripts/local-profile-snapshot.mjs validate <profil> | backup <profil> <yeni-yedek.sqlite> | restore-new-profile <yedek.sqlite> <yeni-hazırlanmış-profil>";
const invalid=()=>{throw Error("Gerçek, güvenilir yerel yollar ve yeni hedef gerekli.");};
const equal=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
function inside(base,p){const q=relative(base,p);return q===""||(!isAbsolute(q)&&q!==".."&&!q.startsWith(".."+sep));}
function selectedFile(path, mustExist) {
  if(typeof path!=="string"||path.length>4096||!isAbsolute(path)||/[\x00-\x1f\x7f]/.test(path)||
    path.split(process.platform==="win32"?/[\\/]/:/\//).some(p=>p==="."||p===".."))invalid();
  if(process.platform==="win32"&&(!/^[a-z]:[\\/]/i.test(path)||/[<>:"|?*]/.test(path.slice(2))||
    path.slice(3).split(/[\\/]/).some(p=>p&&(/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p)||/[. ]$/.test(p)))))invalid();
  if(process.platform!=="win32"&&path.startsWith("//"))invalid();
  const absolute=resolve(path), parent=dirname(absolute);
  if(inside(root,absolute)||!equal(realpathSync(parent),parent)||!lstatSync(parent).isDirectory())invalid();
  if(mustExist) {
    const st=lstatSync(absolute);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||!equal(realpathSync(absolute),absolute))invalid();
  } else {
    for(const suffix of ["","-wal","-shm","-journal",".uap-writer",".uap-writer-wal",".uap-writer-shm",".uap-writer-journal"]){
      try{lstatSync(absolute+suffix);invalid();}catch(e){if(e?.code!=="ENOENT")throw e;}
    }
  }
  return absolute;
}
/** Usage-independent core; CLI supplies the compiled local snapshot module.
 * Source tests supply the exact same implementation without requiring dist. */
export function runLocalProfileSnapshot(args, api) {
  const [cmd,a,b,...rest]=args;
  if(rest.length||!a||(cmd==="validate"?b!==undefined:(!["backup","restore-new-profile"].includes(cmd)||!b)))invalid();
  const profilePath=cmd==="restore-new-profile"?b:a;
  const profile=readLocalOwnerProfile(profilePath);
  let result;
  if(cmd==="validate")result=api.validateLocalSQLiteSnapshot(profile.databasePath);
  else if(cmd==="backup"){
    const target=selectedFile(b,false);
    if(inside(dirname(profile.databasePath),target))invalid();
    result=api.createLocalSQLiteSnapshot(profile.databasePath,target);
  }else{
    const source=selectedFile(a,true), profileRoot=dirname(profile.databasePath);
    // A freshly initialized profile only. No existing DB, lease, workspace,
    // or unknown artifacts are adopted. SDK's no-overwrite publish is final.
    if(inside(profileRoot,source)||readdirSync(profileRoot).some(name=>name!=="owner-auth.json"))invalid();
    result=api.restoreLocalSQLiteSnapshot(source,profile.databasePath);
  }
  return {operation:cmd,...result,databaseOnly:true,authCopied:false,workspaceFilesCopied:false};
}
function direct(){try{return process.argv[1]&&equal(realpathSync(process.argv[1]),realpathSync(fileURLToPath(import.meta.url)));}catch{return false;}}
if(direct()){
  try{
    const args=process.argv.slice(2);
    if(args.length===1&&args[0]==="--help")console.log(usage);
    else{
      const api=await import("../dist/platform/sqlite-snapshot.js");
      const result=runLocalProfileSnapshot(args,api);
      console.log(JSON.stringify(result));
    }
  }catch{
    // Never print paths, bearer fingerprints, database records or raw errors.
    console.error("Yerel profil yedekleme/geri yükleme işlemi durduruldu. Kaynağı, yeni hedefi ve güncel derlemeyi kontrol edin; mevcut veri üstüne yazılmaz.");
    process.exitCode=1;
  }
}
