/** Interactive local setup guide. Delegates all checks and profile writes to the existing hardened tools. */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { supportsNode } from "./launch-local.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const launcher = join(root, "scripts", "launch-local.mjs");
const initializer = join(root, "scripts", "local-owner-profile.mjs");
/** Preparatory success must not advance to launch after an observed cancel,
 * even if the preparatory subprocess itself exits zero. Runtime shutdown
 * may still be a successful graceful exit. */
export const setupChildSucceeded = (code, signal, preparatory, interrupted) =>
  code === 0 && !signal && !(preparatory && interrupted);
const SAFE_SETUP_FAILURES = new Set([
  "Node.js 22.13+ ve açık geçerli çağrı gerekli.",
  "Etkileşimli terminal gerekli.",
  "Açık mutlak yerel profil yolu gerekli.",
  "Seçim geçersiz; hiçbir işlem başlatılmadı.",
]);
export function setupFailureMessage(error) {
  const message = error instanceof Error ? error.message : "";
  return SAFE_SETUP_FAILURES.has(message) ? message :
    "Sihirbaz beklenmeyen bir hatayla durdu. Güvenlik kontrollerini atlamayın; yeniden denemeden önce son aşamayı kontrol edin.";
}
const runChild = (script, args, io) => new Promise((resolve, reject) => {
  const posix = process.platform !== "win32";
  // On POSIX isolate the child process group, retain inherited terminal
  // handles and forward exactly one signal to the launcher, not its tools.
  // Windows keeps the same console, which delivers Ctrl+C itself.
  const child = spawn(process.execPath, [script, ...args], { cwd: root, stdio: io, shell: false, windowsHide: false, detached: posix });
  const preparatory = script === initializer || args.includes("--check") || args.includes("--check-new-profile");
  let forwarded = false, interrupted = false;
  const forward = signal => {
    interrupted = true;
    if (posix && !forwarded && child.exitCode === null && child.signalCode === null) {
      forwarded = true;
      try { child.kill(signal); } catch {}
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

const validProfileInput = value => typeof value === "string" && value.trim() === value &&
  value.length > 0 && value.length <= 4096 && isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value);
export async function runSetupGuide({ input, output, isTTY, choose, execute = runChild }) {
  if (!isTTY) throw new Error("Sihirbaz yalnız etkileşimli terminalde çalışır; hiçbir işlem başlatılmadı.");
  const step = async (label, script, args) => {
    output.write(`Aşama: ${label}.\n`);
    try { return await execute(script, args, "inherit"); }
    catch { output.write(`${label} başlatılamadı; devam edilmedi.\n`); return false; }
  };
  output.write("UAP yerel kurulum · mevcut veriler silinmez veya sıfırlanmaz.\n");
  output.write("1) Geçici demo (RAM, tek çalıştırmalık terminal tokenı)\n");
  output.write("2) Var olan ayrı profili aç\n");
  output.write("3) Yeni ayrı boş profil hazırla\n");
  const option = await choose("Seçim (1/2/3, iptal için q): ");
  if (option === "q") return "cancelled";
  if (option === "1") {
    if (!await step("Geçici demo ön kontrolü", launcher, ["--check", "--temporary-owner"])) return "preflight_failed";
    return await step("Geçici demo", launcher, ["--temporary-owner"]) ? "launched_demo" : "launch_failed";
  }
  if (option === "2") {
    const profile = await choose("Mevcut profilin mutlak yerel dizini: ");
    if (profile === "q") return "cancelled";
    if (!validProfileInput(profile)) throw new Error("Açık mutlak yerel profil yolu gerekli.");
    if (!await step("Mevcut profil ön kontrolü", launcher, ["--check", "--profile", profile])) return "preflight_failed";
    return await step("Mevcut profil", launcher, ["--profile", profile]) ? "launched_profile" : "launch_failed";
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
    if (!await step("Yeni profil ön kontrolü", launcher, ["--check", "--profile", profile])) {
      output.write("Profil hazırlandı ancak açılmadı. Tokenınızı koruyun; hatayı düzelttikten sonra Mevcut ayrı profil (2) seçeneğiyle açın, yeni profil oluşturmayı tekrarlamayın.\n");
      return "preflight_failed";
    }
    return await step("Yeni profil", launcher, ["--profile", profile]) ? "launched_profile" : "launch_failed";
  }
  throw new Error("Seçim geçersiz; hiçbir işlem başlatılmadı.");
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === "--help") {
    console.log("Yerel UAP sihirbazı · node scripts/local-setup-guide.mjs · yalnız etkileşimli terminalde");
    return;
  }
  if (process.argv.length !== 2 || !supportsNode(process.version)) throw new Error("Node.js 22.13+ ve açık geçerli çağrı gerekli.");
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
  }
}
function direct() { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } }
if (direct()) {
  try { await main(); }
  catch (error) { console.error(setupFailureMessage(error)); process.exitCode = 1; }
}
