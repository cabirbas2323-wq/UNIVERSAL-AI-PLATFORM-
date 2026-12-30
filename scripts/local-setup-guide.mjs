/** Interactive local setup guide. Delegates all checks and profile writes to the existing hardened tools. */
import { spawn } from "node:child_process";
import { realpathSync, lstatSync, statSync, readdirSync, readFileSync, accessSync, constants, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, dirname, relative, resolve, sep, delimiter } from "node:path";
import { createInterface } from "node:readline/promises";
import { supportsNode } from "./launch-local.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const launcher = join(root, "scripts", "launch-local.mjs");
const initializer = join(root, "scripts", "local-owner-profile.mjs");
const verifier = join(root, "scripts", "stage-local-preview.mjs");
/** Preparatory success must not advance to launch after an observed cancel,
 * even if the preparatory subprocess itself exits zero. Runtime shutdown
 * may still be a successful graceful exit. */
export const setupChildSucceeded = (code, signal, preparatory, interrupted) =>
  code === 0 && !signal && !(preparatory && interrupted);
const SAFE_SETUP_FAILURES = new Set([
  "Node.js 22.13 veya yenisi gerekli. Resmi kurulum: https://nodejs.org/en/download. Kurulumdan sonra yeni bir terminal açıp bu başlatıcıyı yeniden çalıştırın.",
  "Etkileşimli terminal gerekli.",
  "Açık mutlak yerel profil yolu gerekli.",
  "Seçim geçersiz; hiçbir işlem başlatılmadı.",
]);
export function setupFailureMessage(error) {
  const message = error instanceof Error ? error.message : "";
  return SAFE_SETUP_FAILURES.has(message) ? message :
    "Sihirbaz beklenmeyen bir hatayla durdu. Güvenlik kontrollerini atlamayın; yeniden denemeden önce son aşamayı kontrol edin.";
}
const runExecutable = (executable, args, {io, cwd=root, env, preparatory, processGroupOnCancel=false}) => new Promise((resolve, reject) => {
  const posix = process.platform !== "win32";
  // On POSIX isolate the child process group, retain inherited terminal
  // handles and forward exactly one signal to the launcher, not its tools.
  // Windows keeps the same console, which delivers Ctrl+C itself.
  const child = spawn(executable, args, { cwd, ...(env?{env}:{}), stdio: io, shell: false, windowsHide: false, detached: posix });
  let forwarded = false, interrupted = false;
  const forward = signal => {
    interrupted = true;
    if (posix && !forwarded && child.exitCode === null && child.signalCode === null) {
      forwarded = true;
      // Bun may have dependency lifecycle children. On explicit cancel,
      // signal only its own detached POSIX process group; existing runtime
      // launcher keeps the original direct-child signal semantics.
      try { if(processGroupOnCancel&&Number.isInteger(child.pid))process.kill(-child.pid,signal);else child.kill(signal); } catch {}
    }
  };
  const onInt = () => forward("SIGINT"), onTerm = () => forward("SIGTERM");
  process.on("SIGINT", onInt); process.on("SIGTERM", onTerm);
  const cleanup = () => { process.off("SIGINT", onInt); process.off("SIGTERM", onTerm); };
  child.once("error", error => { cleanup(); reject(error); });
  child.once("close", (code, signal) => {
    // Keep the signal handler armed through the next event-loop turn,
    // including the child-exited/before-close preparation boundary.
    const finish = () => { cleanup(); resolve(setupChildSucceeded(code, signal, preparatory, interrupted)); };
    if (preparatory) setImmediate(finish); else finish();
  });
});
const runChild = (script,args,io)=>runExecutable(process.execPath,[script,...args],{
  io,preparatory:script===initializer||script===verifier||args.includes("--check")||args.includes("--check-new-profile"),
});

const PREVIEW_MANIFEST="PREVIEW-MANIFEST.json";
const MAX_MANIFEST_BYTES=1024*1024;
const PREVIEW_LAYOUT="Önizleme temiz ve yerel bir klasör olmalı. Var olan node_modules, ek dosya, symlink veya üst proje ayarı bulundu; güvenilir ZIP'i ayrı temiz klasöre çıkarın.";
const BUN_MISSING="Güvenilir yerel Bun PATH içinde bulunamadı. Önce kendi cihazınızda Bun'u kurun; sihirbaz Bun indirmez ve npm'e geçmez.";
const NODE_MISSING="Node.js 22.13 veya yenisi gerekli. Resmi kurulum: https://nodejs.org/en/download. Kurulumdan sonra yeni bir terminal açıp bu başlatıcıyı yeniden çalıştırın.";
class PreviewPreparationError extends Error {
  constructor(code){super(code);}
}
const previewFail=code=>{throw new PreviewPreparationError(code);};
const validLocalAbsolute=value=>typeof value==="string"&&value.length>0&&value.length<=4096&&isAbsolute(value)&&
  !/[\x00-\x1f\x7f]/.test(value)&&(process.platform!=="win32"||(/^[a-z]:[\\/]/i.test(value)&&value.indexOf(":",2)===-1));
function existing(path){
  try{return lstatSync(path);}catch(error){if(error?.code==="ENOENT")return undefined;throw error;}
}
function hasDependencyDirectory(packageRoot=root){
  try{const info=existing(join(packageRoot,"node_modules"));return !!info?.isDirectory()&&!info.isSymbolicLink();}
  catch{return false;}
}
/** A marker chooses whether to display option 4 only, never authenticates it. */
export function isFreshPreviewCandidate(packageRoot=root){
  try{
    const marker=existing(join(packageRoot,PREVIEW_MANIFEST));
    return !!marker?.isFile()&&!marker.isSymbolicLink()&&!existing(join(packageRoot,"src"));
  }catch{return false;}
}
function inside(parent,child){
  const rel=relative(parent,child);
  return rel===""||(!isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+sep));
}
// No ancestor package/workspace selection or local registry/environment config.
// Only metadata is inspected; none of these unrelated files are read.
const ANCESTOR_CONFIGS=["package.json","bun.lock","bun.lockb","bunfig.toml",".bunfig.toml",".npmrc",
  "package-lock.json","npm-shrinkwrap.json","pnpm-lock.yaml","pnpm-workspace.yaml","yarn.lock",".yarnrc",".yarnrc.yml",
  "node_modules",".env",".env.local",".env.development",".env.production",".env.development.local",".env.production.local"];
function manifestPlan(packageRoot){
  try{
    if(!validLocalAbsolute(packageRoot)||!isFreshPreviewCandidate(packageRoot))return previewFail("layout");
    const physical=realpathSync(packageRoot);
    if(!validLocalAbsolute(physical)||!lstatSync(resolve(packageRoot)).isDirectory()||lstatSync(resolve(packageRoot)).isSymbolicLink())return previewFail("layout");
    const marker=existing(join(physical,PREVIEW_MANIFEST));
    if(!marker?.isFile()||marker.isSymbolicLink()||marker.size<1||marker.size>MAX_MANIFEST_BYTES)return previewFail("layout");
    const bytes=readFileSync(join(physical,PREVIEW_MANIFEST));
    if(bytes.length<1||bytes.length>MAX_MANIFEST_BYTES||bytes.length!==marker.size)return previewFail("layout");
    const manifest=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    if(manifest?.format!=="uap-prebuilt-local-preview"||manifest.schemaVersion!==1||
      manifest.dependencyPolicy!=="install-frozen-lockfile-on-target"||
      !Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>2000)return previewFail("layout");
    // This is only a fresh-directory/config fence. Canonical manifest and
    // allowlisted content consistency remain the existing staging verifier,
    // not a signature/authenticity proof.
    const top=new Set([PREVIEW_MANIFEST]);
    for(const record of manifest.files){
      const path=record?.path;
      if(typeof path!=="string"||path.length>240||path.split("/").some(p=>!p||p==="."||p===".."||/[^A-Za-z0-9_.-]/.test(p)))return previewFail("layout");
      top.add(path.split("/")[0]);
    }
    if(top.has("node_modules")||top.has("src")||ANCESTOR_CONFIGS.some(name=>name!=="package.json"&&name!=="bun.lock"&&top.has(name)))return previewFail("layout");
    const entries=readdirSync(physical,{withFileTypes:true});
    if(entries.length!==top.size||entries.length>64||entries.some(e=>!top.has(e.name)||e.isSymbolicLink()||(!e.isFile()&&!e.isDirectory())))return previewFail("layout");
    // Bun consumes these two particular files. Revalidate their exact
    // bytes against the pinned manifest on every preparation pass, even
    // in the short interval after the full verifier and before dispatch.
    for(const path of ["package.json","bun.lock"]){
      const records=manifest.files.filter(row=>row?.path===path);
      const record=records[0],file=join(physical,path),info=existing(file);
      if(records.length!==1||!info?.isFile()||info.isSymbolicLink()||info.size<1||info.size>16*1024*1024||
        !Number.isSafeInteger(record?.bytes)||record.bytes!==info.size||typeof record.sha256!=="string"||!/^([a-f0-9]{64})$/.test(record.sha256))return previewFail("layout");
      const content=readFileSync(file);
      if(content.length!==info.size||createHash("sha256").update(content).digest("hex")!==record.sha256)return previewFail("layout");
    }
    let parent=dirname(physical);
    for(let n=0;;n++){
      if(n>64||ANCESTOR_CONFIGS.some(name=>existing(join(parent,name))))return previewFail("layout");
      const next=dirname(parent);if(next===parent)break;parent=next;
    }
    return {root:physical,manifestHash:createHash("sha256").update(bytes).digest("hex")};
  }catch(error){if(error instanceof PreviewPreparationError)throw error;return previewFail("layout");}
}
function physicalPathEntries(path,packageRoot){
  const dirs=[];
  if(typeof path!=="string"||path.length>64*1024)return dirs;
  for(const part of path.split(delimiter)){
    if(!validLocalAbsolute(part))continue;
    try{
      const actual=realpathSync(part);
      if(validLocalAbsolute(actual)&&statSync(actual).isDirectory()&&!inside(packageRoot,actual)&&!dirs.includes(actual))dirs.push(actual);
    }catch{}
  }
  return dirs;
}
function installedBun(packageRoot,env){
  const filename=process.platform==="win32"?"bun.exe":"bun";
  for(const directory of physicalPathEntries(env.PATH,packageRoot)){
    const path=join(directory,filename);
    try{
      if(!existing(path))continue;
      const actual=realpathSync(path),stat=statSync(actual);
      if(!validLocalAbsolute(actual)||inside(packageRoot,actual)||!stat.isFile()||
        (process.platform==="win32"&&!/\.exe$/i.test(actual)))return previewFail("bun");
      if(process.platform!=="win32")accessSync(actual,constants.X_OK);
      return {bun:actual,bunIdentity:Object.freeze([stat.dev,stat.ino,stat.size,stat.mtimeMs])};
    }catch(error){if(error instanceof PreviewPreparationError)throw error;}
  }
  return previewFail("bun");
}
export function preparePreviewInstall({packageRoot=root,env=process.env}={}){
  const plan=manifestPlan(packageRoot);
  return Object.freeze({...plan,...installedBun(plan.root,env)});
}
const samePlan=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
const preparationMessage=error=>error instanceof PreviewPreparationError&&error.message==="bun"?BUN_MISSING:PREVIEW_LAYOUT;
function installEnvironment(plan,temporary,source){
  const dirs=physicalPathEntries(source.PATH,plan.root),bunDir=dirname(plan.bun);
  if(!dirs.includes(bunDir))dirs.unshift(bunDir);
  const env={PATH:dirs.join(delimiter),HOME:temporary,USERPROFILE:temporary,
    APPDATA:temporary,LOCALAPPDATA:temporary,XDG_CONFIG_HOME:temporary,XDG_CACHE_HOME:temporary,
    TMPDIR:temporary,TMP:temporary,TEMP:temporary,BUN_INSTALL_CACHE_DIR:join(temporary,"cache")};
  if(process.platform==="win32"){
    const system=source.SystemRoot||source.SYSTEMROOT;
    if(!validLocalAbsolute(system))return previewFail("layout");
    env.SystemRoot=system;env.WINDIR=system;env.SystemDrive=system.slice(0,2);
    env.ComSpec=join(system,"System32","cmd.exe");
  }
  return env;
}
async function runPreviewBun(plan,io){
  // Repeat the fresh-root, exact local manifest and executable identity fence
  // immediately before the one approved subprocess. No automatic retry.
  if(!samePlan(plan,preparePreviewInstall()))return false;
  const parent=realpathSync(tmpdir());
  if(!validLocalAbsolute(parent)||inside(plan.root,parent))return previewFail("layout");
  const temporary=mkdtempSync(join(parent,"uap-preview-bun-"));
  try{
    return await runExecutable(plan.bun,["install","--frozen-lockfile"],{
      io,cwd:plan.root,env:installEnvironment(plan,temporary,process.env),preparatory:true,processGroupOnCancel:true});
  }finally{rmSync(temporary,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}

const validProfileInput = value => typeof value === "string" && value.trim() === value &&
  value.length > 0 && value.length <= 4096 && isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value);
export async function runSetupGuide({ input, output, isTTY, choose, execute = runChild,
  preview=isFreshPreviewCandidate(),dependenciesPresent=hasDependencyDirectory(),
  prepareInstall=preparePreviewInstall,installPreview=runPreviewBun }) {
  if (!isTTY) throw new Error("Sihirbaz yalnız etkileşimli terminalde çalışır; hiçbir işlem başlatılmadı.");
  const step = async (label, script, args) => {
    output.write(`Aşama: ${label}.\n`);
    try { return await execute(script, args, "inherit"); }
    catch { output.write(`${label} başlatılamadı; devam edilmedi.\n`); return false; }
  };
  const browserArgs = async () => {
    const answer=await choose("Yerel arayüzü varsayılan tarayıcıda aç? (evet/hayır, iptal için q): ");
    if(answer==="q"||answer==="hayır")return answer==="q"?null:[];
    if(answer==="evet")return ["--open-browser"];
    output.write("Seçim geçersiz; başlatma yapılmadı.\n");return null;
  };
  output.write("UAP yerel kurulum · mevcut veriler silinmez veya sıfırlanmaz.\n");
  output.write("Ön koşul: Node.js 22.13+ (resmi kurulum: https://nodejs.org/en/download). Kilitli önizleme bağımlılıkları yalnız ilk kurulumda, mevcut Bun ile ve açık onay sonrası hazırlanır.\n");
  output.write("1) Geçici demo (RAM, tek çalıştırmalık terminal tokenı)\n");
  output.write("2) Var olan ayrı profili aç\n");
  output.write("3) Yeni ayrı boş profil hazırla\n");
  const canPreparePreview=preview&&!dependenciesPresent;
  if(canPreparePreview)output.write("4) Temiz önizleme için kilitli bağımlılıkları kur (isteğe bağlı, ilk kurulum)\n");
  else if(preview)output.write("Önizleme bağımlılık klasörü zaten var; yeniden kurulum önerilmiyor. Eksik/hatalıysa temiz ZIP'i yeni klasöre çıkarın.\n");
  const option = await choose(canPreparePreview?"Seçim (1/2/3/4, iptal için q): ":"Seçim (1/2/3, iptal için q): ");
  if (option === "q") return "cancelled";
  if(option==="4"&&canPreparePreview){
    let plan;
    try{plan=prepareInstall();}catch(error){output.write(preparationMessage(error)+"\n");return "dependency_setup_failed";}
    output.write("Komut: bun install --frozen-lockfile\n");
    output.write("Yerel Bun: "+plan.bun+"\nKlasör: "+plan.root+"\n");
    output.write("Ağdan kilitli paketleri indirebilir; node_modules ve geçici ayrı önbellek oluşturur, izinli paket kurulum betikleri çalışabilir. Mevcut Bun kullanılır. Bu manifest eşleşmesi yayıncı imzası veya tedarik zinciri güvence denetimi değildir; yalnız güvendiğiniz ZIP'i kullanın. Profil/token/sunucu açılmaz.\n");
    if(await choose("Bu bağımlılık kurulumunu onaylıyor musunuz? (evet/hayır): ")!=="evet")return "cancelled";
    try{if(!samePlan(plan,prepareInstall()))return "dependency_setup_failed";}
    catch(error){output.write(preparationMessage(error)+"\n");return "dependency_setup_failed";}
    const verificationArgs=["--verify",plan.root,"--expect-manifest-sha256",plan.manifestHash];
    if(!await step("Önizleme manifesti doğrulaması",verifier,verificationArgs))return "dependency_verify_failed";
    try{if(!samePlan(plan,prepareInstall()))return "dependency_setup_failed";}
    catch(error){output.write(preparationMessage(error)+"\n");return "dependency_setup_failed";}
    output.write("Aşama: Kilitli bağımlılık kurulumu.\n");
    try{if(!await installPreview(plan,"inherit"))return "dependency_install_failed";}
    catch{return "dependency_install_failed";}
    if(!await step("Kurulum sonrası önizleme manifesti doğrulaması",verifier,verificationArgs))return "dependency_postcheck_failed";
    if(!await step("Hazırlık salt okunur paket ve ayar ön kontrolü",launcher,["--check-new-profile"]))return "dependency_postcheck_failed";
    output.write("Bağımlılık hazırlığı tamamlandı. Profil/token/sunucu açılmadı; bu menüden başlatma seçebilirsiniz.\n");
    return await runSetupGuide({input,output,isTTY,choose,execute,preview,dependenciesPresent:true,prepareInstall,installPreview});
  }
  if (option === "1") {
    const browser=await browserArgs();if(browser===null)return "cancelled";
    if (!await step("Geçici demo ön kontrolü", launcher, ["--check", "--temporary-owner", ...browser])) return "preflight_failed";
    return await step("Geçici demo", launcher, ["--temporary-owner", ...browser]) ? "launched_demo" : "launch_failed";
  }
  if (option === "2") {
    const profile = await choose("Mevcut profilin mutlak yerel dizini: ");
    if (profile === "q") return "cancelled";
    if (!validProfileInput(profile)) throw new Error("Açık mutlak yerel profil yolu gerekli.");
    const browser=await browserArgs();if(browser===null)return "cancelled";
    if (!await step("Mevcut profil ön kontrolü", launcher, ["--check", "--profile", profile, ...browser])) return "preflight_failed";
    return await step("Mevcut profil", launcher, ["--profile", profile, ...browser]) ? "launched_profile" : "launch_failed";
  }
  if (option === "3") {
    const profile = await choose("Yeni profil için boş, mutlak yerel dizin: ");
    if (profile === "q") return "cancelled";
    if (!validProfileInput(profile)) throw new Error("Açık mutlak yerel profil yolu gerekli.");
    if (await choose("Yeni dizini oluşturup yalnız hash saklayan profili hazırlamayı onaylıyor musunuz? (evet/hayır): ") !== "evet") return "cancelled";
    if (!await step("Yeni profil paket ve ayar ön kontrolü", launcher, ["--check-new-profile"])) {
      output.write("Yeni profil veya token oluşturulmadı. Yukarıdaki bağımlılık/derleme ya da ayar hatasını giderip sihirbazı yeniden çalıştırın.\n");
      return "preflight_failed";
    }
    if (!await step("Yeni boş profil hazırlığı", initializer, ["--init", profile])) return "init_failed";
    output.write("Profil hazırlandı. Token yalnız terminalde bir kez gösterildi; parola kasanıza kaydettiyseniz açmak için evet yazın.\n");
    if (await choose("Şimdi bu profili aç? (evet/hayır): ") !== "evet") return "prepared_only";
    const browser=await browserArgs();if(browser===null)return "prepared_only";
    if (!await step("Yeni profil ön kontrolü", launcher, ["--check", "--profile", profile, ...browser])) {
      output.write("Profil hazırlandı ancak açılmadı. Tokenınızı koruyun; hatayı düzelttikten sonra Mevcut ayrı profil (2) seçeneğiyle açın, yeni profil oluşturmayı tekrarlamayın.\n");
      return "preflight_failed";
    }
    return await step("Yeni profil", launcher, ["--profile", profile, ...browser]) ? "launched_profile" : "launch_failed";
  }
  throw new Error("Seçim geçersiz; hiçbir işlem başlatılmadı.");
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === "--help") {
    console.log("Yerel UAP sihirbazı · node scripts/local-setup-guide.mjs · yalnız etkileşimli terminalde");
    return;
  }
  if (process.argv.length !== 2) throw new Error("Başlatıcı çağrısı geçersiz.");
  if (!supportsNode(process.version)) throw new Error(NODE_MISSING);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Etkileşimli terminal gerekli.");
  // A fresh interface per prompt is closed before spawning any child; it
  // cannot consume keystrokes or keep stdin active while the child runs.
  const choose = async prompt => {
    const io = createInterface({ input: process.stdin, output: process.stdout, terminal:true });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    io.once("SIGINT", cancel); io.once("close", cancel);
    try { return await io.question(prompt, { signal:controller.signal }); }
    catch { return "q"; }
    finally { io.off("SIGINT",cancel);io.off("close",cancel);io.close();process.stdin.pause(); }
  };
  const result = await runSetupGuide({ input: process.stdin, output: process.stdout, isTTY: true, choose });
  {
    if (result === "cancelled") console.log("İptal edildi; devam eden yeni profil oluşturma yok.");
    else if (result === "prepared_only") console.log("Profil hazır. Bu çalıştırmada açılmadı.");
    else if (result === "preflight_failed") { console.error("Ön kontrol başarısız; runtime başlatılmadı."); process.exitCode=1; }
    else if (result === "init_failed") { console.error("Profil hazırlığı başarısız; var olan profil üzerine yazılmadı."); process.exitCode=1; }
    else if (result === "launch_failed") { console.error("Başlatma aşaması sona erdi veya başarısız."); process.exitCode=1; }
    else if (result === "dependency_setup_failed") { console.error("Bağımlılık hazırlık koşulları sağlanmadı; kurulum başlatılmadı."); process.exitCode=1; }
    else if (result === "dependency_verify_failed") { console.error("Önizleme manifesti doğrulanmadı; bağımlılık kurulmadı."); process.exitCode=1; }
    else if (result === "dependency_install_failed") { console.error("Kilitli kurulum başarısız veya iptal edildi. Kısmi bağımlılıklar kalabilir; otomatik tekrar yok. Güvenilir ZIP'i yeni temiz klasöre çıkarın."); process.exitCode=1; }
    else if (result === "dependency_postcheck_failed") { console.error("Kurulum sonrası doğrulama veya ön kontrol başarısız. Profil/token/sunucu açılmadı; otomatik tekrar yok."); process.exitCode=1; }
  }
}
function direct() { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } }
if (direct()) {
  try { await main(); }
  catch (error) { console.error(setupFailureMessage(error)); process.exitCode = 1; }
}
