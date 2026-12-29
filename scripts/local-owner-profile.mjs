/** Explicit, local-only single owner profile. Never use this as account auth.
 * User selects a trusted existing parent on their own computer. A new profile
 * directory is created exclusively; only a token fingerprint is persisted. */
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync, fsyncSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const CONFIG = "owner-auth.json";
const DB = "workspace.sqlite";
const owner = "user_owner";
const error = message => { throw new Error(message); };
const equalPath=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
const inside=(base,p)=>{const q=relative(base,p);return q===""||(!isAbsolute(q)&&q!==".."&&!q.startsWith(".."+sep));};
function safePath(value) {
  if (typeof value!=="string"||value.length>4096||!isAbsolute(value)||/[\x00-\x1f\x7f]/.test(value)||
      value.split(process.platform==="win32"?/[\\/]/:/\//).some(p=>p==="."||p==="..")) error("Gerçek, mutlak bir yerel profil dizini seçin.");
  if(process.platform==="win32"&&(!/^[a-z]:[\\/]/i.test(value)||/[<>:"|?*]/.test(value.slice(2))))error("Ağ/aygıt yolu kabul edilmez.");
  if(process.platform!=="win32" && value.startsWith("//"))error("Ağ/aygıt yolu kabul edilmez.");
  if(process.platform==="win32" && value.slice(3).split(/[\\/]/).some(part=>part && (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)||/[. ]$/.test(part))))error("Aygıt yolu kabul edilmez.");
  const p=resolve(value);
  if(p===dirname(p)||inside(resolve(root),p))error("Profili kaynak deposu dışında ayrı bir yerel dizinde tutun.");
  return p;
}
function trustedDirectory(p, privateDir) {
  const st=lstatSync(p);
  if(!st.isDirectory()||st.isSymbolicLink()||!equalPath(realpathSync(p),p))error("Profil ve üst dizini gerçek, yerel dizin olmalıdır.");
  if(privateDir&&process.platform!=="win32"&&((st.mode&0o077)!==0||(process.getuid&&st.uid!==process.getuid())))error("Profil sahibi veya dizin izinleri güvenli değil (0700 beklenir).");
}
function ensureRegularOptional(p) {
  let st;try{st=lstatSync(p);}catch(e){if(e?.code==="ENOENT")return;throw e;}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)error("Profil dosyası normal tek bağlantılı yerel dosya olmalıdır.");
}
function createIdentity(){
  const raw=randomBytes(32);
  try {
    const token=raw.toString("base64url");
    return {token,config:JSON.stringify([{actorId:owner,sha256:createHash("sha256").update(token,"utf8").digest("hex")}])};
  } finally {raw.fill(0);}
}
/** Explicitly creates a NEW empty profile; no overwrite, recovery or deletes. */
export function initializeLocalOwnerProfile(value) {
  const p=safePath(value);
  trustedDirectory(dirname(p),false);
  // mkdir is atomic exclusive; failure cannot overwrite previous workspace.
  mkdirSync(p,{mode:0o700});
  trustedDirectory(p,true);
  const identity=createIdentity();
  const fd=openSync(join(p,CONFIG),constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|(constants.O_NOFOLLOW??0),0o600);
  try{writeFileSync(fd,identity.config+"\n","utf8");fsyncSync(fd);}finally{closeSync(fd);}
  // The only returned raw token is for this caller's explicit one-time display.
  return {token:identity.token};
}
/** Reads hash-only config and exact DB location. Does not open/create DB. */
export function readLocalOwnerProfile(value) {
  const p=safePath(value);
  trustedDirectory(p,true);
  const file=join(p,CONFIG);
  ensureRegularOptional(file);
  const st=lstatSync(file);
  if(st.size<1||st.size>4096||(!process.getuid?false:st.uid!==process.getuid())||
     (process.platform!=="win32"&&(st.mode&0o077)!==0))error("Profil kimlik dosyası güvenli değil.");
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  let raw;
  try {
    const opened=fstatSync(fd);
    if(!opened.isFile()||opened.nlink!==1||opened.size!==st.size||opened.ino!==st.ino||opened.dev!==st.dev)error("Profil kimlik dosyası değişti.");
    const bytes=Buffer.alloc(4097);let offset=0,n;
    while(offset<bytes.length&&(n=readSync(fd,bytes,offset,bytes.length-offset,null))>0)offset+=n;
    if(offset!==st.size||offset>4096)error("Profil kimlik dosyası değişti.");
    raw=bytes.subarray(0,offset).toString("utf8");
  } finally {closeSync(fd);}
  if(Buffer.byteLength(raw,"utf8")>4096)error("Profil kimlik dosyası büyük.");
  const parsed=JSON.parse(raw);
  if(!Array.isArray(parsed)||parsed.length!==1||!parsed[0]||Object.keys(parsed[0]).length!==2||
     parsed[0].actorId!==owner||typeof parsed[0].sha256!=="string"||!(/^[a-f0-9]{64}$/).test(parsed[0].sha256))error("Profil için tek sahip ve SHA-256 özeti gerekir.");
  const databasePath=join(p,DB);
  for(const suffix of ["","-wal","-shm","-journal",".uap-writer",".uap-writer-wal",".uap-writer-shm",".uap-writer-journal"])ensureRegularOptional(databasePath+suffix);
  // Under a trusted, explicitly chosen same-OS-account parent. This is not
  // protection against a malicious same-user process modifying it afterwards.
  const workspaceRoot=join(p,"workspaces");
  try{trustedDirectory(workspaceRoot,false);}catch(e){if(e?.code!=="ENOENT")throw e;}
  return {config:JSON.stringify(parsed),databasePath,workspaceRoot};
}
function direct(){try{return process.argv[1]&&equalPath(realpathSync(process.argv[1]),realpathSync(fileURLToPath(import.meta.url)));}catch{return false;}}
if(direct()){
  try {
    const args=process.argv.slice(2);
    if(args.length===1&&args[0]==="--help"){console.log("node scripts/local-owner-profile.mjs --init <yeni-mutlak-yerel-dizin>");}
    else {
      if(args.length!==2||args[0]!=="--init"||!process.stdout.isTTY)error("Yeni profil yalnız etkileşimli terminalde, --init ile oluşturulur.");
      const {token}=initializeLocalOwnerProfile(args[1]);
      console.log("Yeni yerel sahip profili hazır. Tokenı güvenilir yerel parola kasasına kaydet; paylaşma (yeniden gösterilmez).");
      console.log(token);
      console.log("Başlatıcıyı --profile ve aynı dizin ile çalıştır; bu üretim hesabı değildir.");
    }
  } catch {console.error("Profil oluşturulamadı. Var olan dizin değiştirilmez; yeni, güvenilir yerel dizin ve etkileşimli terminal seçin.");process.exitCode=1;}
}
