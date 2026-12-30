/** Standalone opt-in local PATH metadata doctor. Never import into HTTP/runtime. */
import { accessSync, constants, lstatSync, readlinkSync } from "node:fs";
import { posix, win32 } from "node:path";
import { pathToFileURL } from "node:url";

export const PROVIDERS = Object.freeze([
  Object.freeze({ providerId: "codex", basename: "codex-acp" }),
  Object.freeze({ providerId: "claude", basename: "claude-agent-acp" }),
  Object.freeze({ providerId: "gemini", basename: "gemini" }),
  Object.freeze({ providerId: "antigravity", basename: "agy" }),
]);
const WINDOWS_SUFFIXES = Object.freeze([".com", ".exe", ".bat", ".cmd"]);
const PATH_LIMIT = 32768, DIR_LIMIT = 128, LINK_LIMIT = 8;
const unsafeChars = /[\u0000-\u001f\u007f]/;
const windowsDeviceName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

function safeAbsolutePath(value, platform) {
  if (typeof value !== "string" || !value || value.length > 4096 || unsafeChars.test(value)) return null;
  if (platform === "windows") {
    // No UNC, device namespaces, relative-drive path, ADS, or device components.
    // Keep ordinary spaces; do not expand variables or let the shell interpret them.
    if (!/^[a-z]:[\\/]/i.test(value) || /[<>"|?*:]/.test(value.slice(2))) return null;
    const parts = value.slice(3).split(/[\\/]/);
    if (parts.some(part => windowsDeviceName.test(part) || (part && part !== "." && part !== ".." && /[. ]$/.test(part)))) return null;
    return win32.normalize(value);
  }
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  return posix.normalize(value);
}

function pathEntries(value, platform) {
  const paths = [], seen = new Set();
  if (typeof value !== "string" || !value || value.length > PATH_LIMIT) return { paths, limited: true };
  let limited = false;
  const entries = value.split(platform === "windows" ? ";" : ":");
  if (entries.length > DIR_LIMIT) limited = true;
  for (let entry of entries.slice(0, DIR_LIMIT)) {
    // Windows PATH may quote a complete directory with spaces. POSIX PATH uses
    // literal characters; never strip quotes from a POSIX directory name.
    if (platform === "windows" && entry.startsWith('"') && entry.endsWith('"')) entry = entry.slice(1,-1);
    // Reject lexical traversal rather than normalizing it to another PATH
    // location (an intervening directory symlink could change its meaning).
    const parts = entry.split(platform === "windows" ? /[\\/]/ : /\//);
    if (parts.some(part => part === "." || part === "..")) { limited = true; continue; }
    const normalized = safeAbsolutePath(entry, platform);
    if (!normalized) { limited = true; continue; }
    const compare = platform === "windows" ? normalized.toLowerCase() : normalized;
    // A repeated textual PATH directory is not another provider installation.
    const key = compare.replace(platform === "windows" ? /\\+$/ : /\/+$/, "") || compare;
    if (seen.has(key)) continue;
    seen.add(key); paths.push(normalized);
  }
  return { paths, limited: limited || paths.length === 0 };
}

function suffixes(platform, pathExt) {
  if (platform !== "windows") return { values: [""], limited: false };
  // Check conventional executable suffixes in configured PATHEXT order. Do not
  // parse/execute arbitrary script types; unsupported extensions are out of scope.
  if (typeof pathExt !== "string" || !pathExt || pathExt.length > 4096) return { values: [], limited: true };
  const configured = pathExt.split(";").map(x=>x.trim().toLowerCase());
  const values = [...new Set(configured.filter(x=>WINDOWS_SUFFIXES.includes(x)))];
  return { values, limited: values.length === 0 };
}

/** Filesystem metadata only. Optional bounded link following is for ordinary
 * POSIX npm global shims; never interpret provider contents or launch anything.
 * The user must already trust PATH locations and link targets as local; lexical
 * path checks cannot establish physical filesystem locality/mount type. */
export function inspectExecutableCandidate(candidate, platform) {
  const paths = platform === "windows" ? win32 : posix;
  let current = safeAbsolutePath(candidate, platform);
  if (!current) return "indeterminate";
  const seen = new Set();
  for (let links=0;links<=LINK_LIMIT;links++) {
    const key=platform==="windows"?current.toLowerCase():current;
    if(seen.has(key))return "indeterminate";
    seen.add(key);
    let metadata;
    try { metadata=lstatSync(current); }
    catch(error) {
      if(error?.code==="ENOENT"||error?.code==="ENOTDIR")return links===0?"missing":"invalid";
      return "indeterminate";
    }
    if(metadata.isSymbolicLink()) {
      if(links===LINK_LIMIT)return "indeterminate";
      let target;
      try{target=readlinkSync(current);}catch{return "indeterminate";}
      if(unsafeChars.test(target)||!target||target.length>4096)return "indeterminate";
      // Reject network/device paths and Windows root-relative/drive-relative
      // targets before path.resolve could convert them to an ordinary drive path.
      if(platform==="windows"&&((/^[\\/]/.test(target)||/^[a-z]:/i.test(target))&&!safeAbsolutePath(target,platform)))return "indeterminate";
      if(platform!=="windows"&&target.startsWith("//"))return "indeterminate";
      current=safeAbsolutePath(paths.resolve(paths.dirname(current),target),platform);
      if(!current)return "indeterminate";
      continue;
    }
    if(!metadata.isFile())return "invalid";
    try { accessSync(current,platform==="windows"?constants.R_OK:constants.X_OK); }
    catch(error) { return error?.code==="EACCES"||error?.code==="EPERM"?"invalid":"indeterminate"; }
    return "candidate";
  }
  return "indeterminate";
}

/** Pure orchestration with injectable metadata for Windows simulation tests. */
export function scanProviderCandidates({ platform, pathValue, alternatePathValue, pathExt, inspect = inspectExecutableCandidate }) {
  const supported=platform==="posix"||platform==="windows";
  const conflicting=platform==="windows"&&typeof pathValue==="string"&&typeof alternatePathValue==="string"&&pathValue!==alternatePathValue;
  const selected=pathValue??(platform==="windows"?alternatePathValue:undefined);
  const entries=supported&&!conflicting?pathEntries(selected,platform):{paths:[],limited:true};
  const ext=supported?suffixes(platform,pathExt):{values:[],limited:true};
  const paths=platform==="windows"?win32:posix;
  const results=PROVIDERS.map(({providerId,basename})=>{
    let candidates=0,invalid=false,uncertain=entries.limited||ext.limited;
    for(const dir of entries.paths)for(const extension of ext.values){
      let result="indeterminate";
      try{result=inspect(paths.join(dir,basename+extension),platform);}catch{}
      if(result==="candidate")candidates++;
      else if(result==="invalid")invalid=true;
      else if(result!=="missing")uncertain=true;
    }
    const status=candidates>1||(candidates===1&&invalid)?"ambiguous":uncertain?"indeterminate":candidates===1?"candidate_present":invalid?"invalid_candidate":"not_found";
    return {providerId,basename,status,candidates:candidates>1?"multiple":candidates===1?"one":"none",invalidCandidateSeen:invalid,searchLimited:uncertain};
  });
  return {source:"explicit-local-path-metadata",verified:false,launchChecked:false,authenticationChecked:false,acpReadinessChecked:false,results};
}

const messages={candidate_present:"Komut adayı bulundu (başlatma doğrulanmadı)",ambiguous:"Birden fazla aday var; hangi komutun seçileceği doğrulanmadı",indeterminate:"Kontrol sınırlı/belirsiz; kesin yokluk değil",invalid_candidate:"Uygun olmayan aday görüldü (dosya/izin)",not_found:"İncelenen PATH adaylarında bulunamadı"};
const usage="Kullanım: node scripts/acp-provider-doctor.mjs --trusted-local-path [--json]\nYalnız güvendiğiniz yerel PATH dizinleri ve link hedefleri için çalıştırın. Komut çalıştırılmaz; hesap/ACP hazır olma durumu doğrulanmaz.";
export function main(args) {
  if(args.length===1&&args[0]==="--help"){console.log(usage);return 0;}
  if(!args.includes("--trusted-local-path")||args.some(x=>x!=="--trusted-local-path"&&x!=="--json")||new Set(args).size!==args.length){console.error(usage);return 2;}
  const platform=process.platform==="win32"?"windows":"posix";
  const report=scanProviderCandidates({platform,pathValue:process.env.PATH,alternatePathValue:platform==="windows"?process.env.Path:undefined,pathExt:platform==="windows"?process.env.PATHEXT:undefined});
  if(args.includes("--json")){console.log(JSON.stringify(report));return 0;}
  for(const result of report.results)console.log(`${result.basename}: ${messages[result.status]}`);
  console.log("Yalnız dosya metadata kontrolü. Sağlayıcı çalıştırılmadı; giriş, sürüm, ACP uyumluluğu veya kullanılabilirlik doğrulanmadı.");
  return 0;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=main(process.argv.slice(2));
