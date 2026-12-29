/** Optional local launcher. No installs, subprocess wrapper, external services,
 * account setup, production mode or authentication fallback. */
import { existsSync, realpathSync, statSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const usage = [
  "Universal AI Platform · yerel başlatma",
  "  node scripts/launch-local.mjs [--check] [--dev | --temporary-owner | --profile DIZIN] [--memory] [--port N]",
  "  node scripts/launch-local.mjs --help",
  "",
  "Varsayılan kimlik: önceden yapılandırılmış UAP_LOCAL_AUTH_JSON (yerel Bearer).",
  "--temporary-owner: yalnız kendi terminalinde, geçici bellek demosu için tek çalıştırmaya özel Bearer token üretir.",
  "--profile: önceden açıkça oluşturulmuş ayrı yerel sahip profili (kalıcı SQLite).",
  "--dev: yalnızca kendi cihazınızda, açıkça güvensiz geliştirme kimliği.",
  "--memory: geçici veri; çalışma tamamlanınca silinir.",
  "--check: ön kontrol; DB açmaz, sunucu/proses başlatmaz.",
  "HOST yalnız 127.0.0.1, localhost veya ::1; PORT varsayılan 3000.",
].join("\n");

class LocalLaunchError extends Error {}

export function supportsNode(version) {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!parts) return false;
  const major = Number(parts[1]), minor = Number(parts[2]);
  return major > 22 || (major === 22 && minor >= 13);
}

function bad(message) {
  throw new LocalLaunchError(message);
}

export function launchConfiguration(args, env) {
  const seen = new Set();
  let portArg, profilePath;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (!["--dev", "--temporary-owner", "--profile", "--memory", "--check", "--port"].includes(option) || seen.has(option)) {
      bad("Bilinmeyen, tekrar eden veya eksik seçenek. --help ile bakın.");
    }
    seen.add(option);
    if (option === "--profile") {
      profilePath=args[++i];
      if(!profilePath||profilePath.startsWith("--"))bad("--profile için gerçek mutlak dizin gerekli.");
    }
    if (option === "--port") {
      portArg = args[++i];
      if (portArg === undefined) bad("--port için 0–65535 arasında tam sayı verin.");
    }
  }
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== "" && env.NODE_ENV !== "development") {
    bad("Yerel başlatıcı yalnız development modu içindir. NODE_ENV production/test veya başka mod olamaz.");
  }
  const host = env.HOST || "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    bad("HOST yerel loopback olmalıdır; dış ağ adresi reddedildi.");
  }
  const portRaw = portArg ?? env.PORT ?? "3000";
  if (!/^(0|[1-9]\d{0,4})$/.test(portRaw) || Number(portRaw) > 65535) {
    bad("PORT 0–65535 arasında ondalık tam sayı olmalıdır.");
  }
  const dev = seen.has("--dev");
  const temporaryOwner = seen.has("--temporary-owner");
  const hasBearer = env.UAP_LOCAL_AUTH_JSON !== undefined;
  if (env.UAP_ENABLE_INSECURE_DEV_AUTH !== undefined &&
      !["true", "false"].includes(env.UAP_ENABLE_INSECURE_DEV_AUTH)) {
    bad("UAP_ENABLE_INSECURE_DEV_AUTH yalnız true veya false olabilir.");
  }
  if (hasBearer && (dev || env.UAP_ENABLE_INSECURE_DEV_AUTH === "true")) {
    bad("Yerel Bearer ayarı ile güvensiz geliştirme kimliği birleştirilemez. Birini bilinçli seçin.");
  }
  if (temporaryOwner && (hasBearer || dev || env.UAP_ENABLE_INSECURE_DEV_AUTH === "true")) {
    bad("Geçici yerel sahip kimliği hazır Bearer veya güvensiz geliştirme kimliğiyle birleştirilemez.");
  }
  if(profilePath && (dev || temporaryOwner || seen.has("--memory") || hasBearer || env.UAP_ENABLE_INSECURE_DEV_AUTH==="true" || env.UAP_STORAGE!==undefined || env.UAP_DB_PATH!==undefined || env.UAP_WORKSPACE_ROOT!==undefined)) {
    bad("Yerel profil ayrı kullanılmalıdır; hazır kimlik, storage, DB, workspace veya geçici mod ile birleştirilemez.");
  }
  if (!hasBearer && !dev && !temporaryOwner && !profilePath) {
    bad("UAP_LOCAL_AUTH_JSON yapılandırın veya --profile, açıkça --temporary-owner ya da izole deneme için --dev seçin.");
  }
  if (env.UAP_STORAGE !== undefined && !["memory", "sqlite", ""].includes(env.UAP_STORAGE)) {
    bad("UAP_STORAGE yalnız memory, sqlite veya boş olabilir.");
  }
  if (temporaryOwner && env.UAP_STORAGE === "sqlite") {
    bad("Geçici sahip kimliği mevcut SQLite veri dosyasını açmaz; UAP_STORAGE=memory kullanın.");
  }
  return {
    host: host === "localhost" ? "127.0.0.1" : host,
    port: portRaw,
    dev, temporaryOwner,
    ...(profilePath?{profilePath}:{}),
    check: seen.has("--check"),
    memory: temporaryOwner || seen.has("--memory") || env.UAP_STORAGE === "memory",
  };
}

/** A new per-run token, not a permanent account. Fingerprint-only config. */
export function createTemporaryOwnerIdentity() {
  const raw=randomBytes(32);
  try{
    const token=raw.toString("base64url");
    const fingerprint=createHash("sha256").update(token,"utf8").digest("hex");
    return {token,config:JSON.stringify([{actorId:"user_owner",sha256:fingerprint}])};
  }finally{raw.fill(0);}
}

function regularFile(path) {
  try { return statSync(path).isFile(); } catch { return false; }
}

// Explicitly required release assets mirrored from src/server.ts's static
// routes. A partial extraction can otherwise pass dependency/identity checks
// and serve an HTTP 200 shell with a missing script. Presence is not integrity.
const PUBLIC_RELEASE_FILES = [
  "index.html", "dashboard.css", "dashboard.js", "mcp-room-admin.js", "room-repositories.js",
  "trio.html", "trio.js", "trio.css", "messages.html", "messages-group.js",
  "messages.css", "messages.js", "peer-room.html", "peer-room.css",
  "peer-room-ui.js", "peer-group.html", "peer-group-ui.js", "device-setup.html", "device-setup.js", "device-setup.css",
  "file-pair.html", "file-pair.css", "file-pair-ui.js",
];
const COMPILED_PEER_FILES = [
  "peer-room-controller.js", "peer-browser-room.js", "peer-browser-session.js",
  "peer-webcrypto.js", "peer-negotiation.js", "peer-sdp.js", "http-signaling.js",
  "http-signaling-protocol.js", "peer-owner-group.js", "peer-group-controller.js",
  "peer-sdk.js", "peer-ice-config.js", "peer-ice-path.js",
  "peer-file-share-contract.js", "peer-file-wire-contract.js", "peer-file-sender.js", "experimental-file-receiver-v4.js",
  "device-proof-vault.js", "device-provisioning-proof.js", "device-grant-client.js",
];
function nonemptyFile(path) {
  try { const value = statSync(path); return value.isFile() && value.size > 0; }
  catch { return false; }
}
function validateReleaseAssets() {
  const publicMissing = PUBLIC_RELEASE_FILES.filter(name => !nonemptyFile(join(root, "public", name)));
  if (publicMissing.length) {
    bad("Arayüz kaynak dosyaları eksik veya boş: " + publicMissing.join(", ") +
      ". Kaynak ZIP'ini temiz bir klasöre yeniden çıkarın.");
  }
  const compiledMissing = COMPILED_PEER_FILES.filter(name => !nonemptyFile(join(root, "dist", "collaboration", name)));
  if (compiledMissing.length) {
    bad("Derlenmiş tarayıcı modülleri eksik veya boş: " + compiledMissing.join(", ") +
      ". Güncel kaynak kopyasında npm run build çalıştırın.");
  }
}

async function dependenciesAndIdentity(config, env) {
  const entry = join(root, "dist", "server.js");
  const identityPath = join(root, "dist", "platform", "local-identity.js");
  const requireLocal = createRequire(join(root, "package.json"));
  let missingExpress = !existsSync(join(root, "node_modules", "express", "package.json"));
  try { requireLocal.resolve("express"); } catch { missingExpress = true; }
  if (missingExpress) {
    bad("Yerel bağımlılıklar eksik. Güvenilir kaynak kopyasında bun install --frozen-lockfile, ardından npm run build çalıştırın.");
  }
  if (!regularFile(entry) || !regularFile(identityPath)) {
    bad("Derlenmiş uygulama eksik. Güncel kaynak kopyasında npm run build çalıştırın.");
  }
  validateReleaseAssets();
  try { await import("node:sqlite"); } catch {
    bad("Bu Node.js kurulumunda node:sqlite kullanılabilir değil. Node.js 22.13+ kurulumunu doğrulayın.");
  }
  let loadLocalIdentity;
  try { ({ loadLocalIdentity } = await import(pathToFileURL(identityPath).href)); } catch {
    bad("Derlenmiş yerel kimlik modülü açılamadı. Bağımlılıkları ve npm run build sonucunu kontrol edin.");
  }
  try {
    const identity = loadLocalIdentity({
      ...env, HOST: config.host, PORT: config.port, NODE_ENV: "development",
      UAP_ENABLE_INSECURE_DEV_AUTH: config.dev ? "true" : "false",
    });
    if (config.dev ? identity !== undefined : identity === undefined) throw new Error();
  } catch {
    bad("UAP_LOCAL_AUTH_JSON geçersiz. Gerçek token değil, yerel aktör ve SHA-256 fingerprint dizisi gerekir. Güvensiz moda dönülmedi.");
  }
  return entry;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") { console.log(usage); return; }
  if (!supportsNode(process.version)) {
    bad("Node.js 22.13.0 veya daha yeni sürüm gerekli. node --version ile kontrol edin.");
  }
  const config = launchConfiguration(args, process.env);
  // Never emit a new token into redirected logs, build pipelines or a nonlocal
  // checkout task. A user must explicitly opt in and see it in their terminal.
  if (config.temporaryOwner && !config.check && !process.stdout.isTTY) {
    bad("Geçici sahip tokenı yalnız etkileşimli yerel terminalde gösterilir; yönlendirilmiş çıktı reddedildi.");
  }
  let temporary = config.temporaryOwner ? createTemporaryOwnerIdentity() : undefined;
  let profile;
  if(config.profilePath) {
    try {profile=(await import("./local-owner-profile.mjs")).readLocalOwnerProfile(config.profilePath);}
    catch {bad("Yerel profil okunamadı. Doğru, güvenilen profil dizini ve kimlik dosyası gerekir; güvensiz moda dönülmedi.");}
  }
  const envForCheck = (temporary||profile) ? {...process.env,UAP_LOCAL_AUTH_JSON:(temporary||profile).config} : process.env;
  const entry = await dependenciesAndIdentity(config, envForCheck);
  const hostText = config.host === "::1" ? "[::1]" : config.host;
  console.log("Yerel ön kontrol geçti · Node " + process.version +
    " · " + (config.dev ? "açık güvensiz geliştirme kimliği" : "yapılandırılmış yerel Bearer kimliği") +
    " · " + (config.memory ? "geçici veri" : "yerel SQLite"));
  if (config.dev) console.log("DİKKAT: --dev gerçek kimlik doğrulama değildir. Yalnız izole yerel denemede kullanın.");
  if (config.check) {
    temporary=undefined;
    console.log("Sunucu başlatılmadı; ağ adresi veya portun kullanılabilirliği sınanmadı.");
    return;
  }
  // Process is the original server, not a shell/child supervisor. Existing
  // SIGINT/SIGTERM listeners retain authority to drain provider sessions.
  process.chdir(root);
  process.env.NODE_ENV = "development";
  process.env.HOST = config.host;
  process.env.PORT = config.port;
  process.env.UAP_ENABLE_INSECURE_DEV_AUTH = config.dev ? "true" : "false";
  if (temporary) {
    process.env.UAP_LOCAL_AUTH_JSON=temporary.config;
    console.log("Yerel Bearer · user_owner · tek çalıştırmaya özel token (aygıtınızdaki terminal; paylaşmayın):");
    console.log(temporary.token);
    console.log("Tarayıcıda Yerel Bearer modunu seçin. Bu token kalıcı Cloudflare/AI hesabı değildir; sonraki çalıştırmada yenilenir.");
    temporary=undefined;
  }
  if(profile){
    process.env.UAP_LOCAL_AUTH_JSON=profile.config;
    process.env.UAP_STORAGE="sqlite";
    process.env.UAP_DB_PATH=profile.databasePath;
    process.env.UAP_WORKSPACE_ROOT=profile.workspaceRoot;
    console.log("Ayrı yerel SQLite profiliniz seçildi. Tokenı yerel parola kasanızdan girin; tekrar gösterilmez.");
  }
  if (config.memory) process.env.UAP_STORAGE = "memory";
  console.log("Yalnız loopback: http://" + hostText + ":" +
    (config.port === "0" ? "otomatik-port" : config.port) +
    " · gerçek dinleyici adresini sonraki sunucu satırından alın.");
  await import(pathToFileURL(entry).href);
}

function invokedDirectly() {
  try {
    return !!process.argv[1] &&
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
}

if (invokedDirectly()) {
  try { await main(); } catch (error) {
    // Only local, fixed validation messages may be printed. Runtime failures
    // can include arbitrary file/input data, so do not dump errors/env here.
    console.error(error instanceof LocalLaunchError ? error.message :
      "Yerel uygulama açılamadı. Derlemeyi, yerel veri dizinini ve portu kontrol edin.");
    process.exitCode = 1;
  }
}
