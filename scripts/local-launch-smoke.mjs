/** After frozen install + build: node scripts/local-launch-smoke.mjs.
 * Exercises the actual launcher/server only on disposable loopback fixtures. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, symlinkSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join,dirname,relative } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { supportsNode, launchConfiguration } from "./launch-local.mjs";
import { initializeLocalOwnerProfile, readLocalOwnerProfile } from "./local-owner-profile.mjs";
import { copyPortableFixtureTree, verifyPortableExpress } from "./portable-fixture-copy.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const entry = join(repo, "scripts", "launch-local.mjs");
const fixture = mkdtempSync(join(tmpdir(), "uap-local-launch-"));
const marker = "fixture-private-input-must-not-be-printed";
const env = (name, extra = {}) => ({
  PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
  TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP,
  SystemRoot: process.env.SystemRoot, NODE_ENV: "development", HOST: "127.0.0.1",
  PORT: "0", UAP_DB_PATH: join(fixture, name, "data.sqlite"),
  UAP_WORKSPACE_ROOT: join(fixture, name, "workspaces"), ...extra,
});
// Surface fixed failure categories in hosted CI, never raw child stderr,
// paths, environment values, credentials or arbitrary exception messages.
const launcherCategories=new Set(["CONFIGURATION","NODE_VERSION","PROFILE","DEPENDENCY_MANIFEST",
  "DEPENDENCY_RESOLUTION","DEPENDENCY_ENTRY_SCOPE","COMPILED_ENTRY","PUBLIC_ASSETS","PEER_ASSETS",
  "NODE_SQLITE","IDENTITY_IMPORT","IDENTITY_CONFIGURATION","RUNTIME"]);
const safeErrnos=new Set(["ENOENT","EACCES","EPERM","EBUSY","ENOTDIR","EISDIR","ENAMETOOLONG","ETIMEDOUT","ENOBUFS",
  "MODULE_NOT_FOUND","ERR_MODULE_NOT_FOUND","ERR_INVALID_PACKAGE_CONFIG","ERR_INVALID_PACKAGE_TARGET",
  "ERR_PACKAGE_PATH_NOT_EXPORTED","ERR_UNSUPPORTED_ESM_URL_SCHEME","ERR_INVALID_URL","ERR_INVALID_ARG_VALUE","OTHER"]);
function fixedErrno(error) {
  try{const code=error?.code;return safeErrnos.has(code)?code:"OTHER";}catch{return "OTHER";}
}
function launchDiagnostic(result) {
  const stderr=typeof result.stderr==="string"?result.stderr:"";
  const matches=stderr.split(/\r?\n/).map(line=>/^UAP-LAUNCH:([A-Z_]+)(?::([A-Z_]+))?$/.exec(line))
    .filter(match=>match&&launcherCategories.has(match[1])&&(!match[2]||safeErrnos.has(match[2])));
  if(matches.length===1)return "launcher="+matches[0][1]+(matches[0][2]?":"+matches[0][2]:"");
  if(matches.length>1)return "launcher=AMBIGUOUS";
  if(result.error)return "spawn="+fixedErrno(result.error);
  // Node may fail before the launcher executes. Identify only fixed codes.
  const nodeCode=/(?:code:\s*['"]|Error \[)(ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_UNSUPPORTED_ESM_URL_SCHEME|ERR_INVALID_URL|ERR_INVALID_ARG_VALUE|ERR_INVALID_PACKAGE_CONFIG)(?:['"]|\])/.exec(stderr);
  return nodeCode?"node="+nodeCode[1]:"launcher=UNCLASSIFIED";
}
function run(name, args, extra, expected, pattern, script = entry) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: fixture, env: env(name, extra), encoding: "utf8", timeout: 10_000,
  });
  const output=(result.stdout||"")+(result.stderr||"");
  const diagnostic=launchDiagnostic(result);
  assert.equal(output.includes(marker),false,"private fixture marker exposed");
  assert.equal(result.status, expected, "unexpected launcher exit: " + name+"; "+diagnostic);
  assert.ok(pattern.test(output),"unexpected launcher message: "+name+"; "+diagnostic);
  assert.equal(existsSync(join(fixture, name)), false, "preflight must not create the store/workspace");
  return result;
}
function start(name, args, extra, script = entry) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: fixture, env: env(name, extra), stdio: ["ignore", "pipe", "pipe"], shell: false,
  });
  let out = "", err = "";
  child.stdout.on("data", part => { out += String(part); });
  child.stderr.on("data", part => { err += String(part); });
  const done = once(child, "exit");
  return { child, done, stdout: () => out, stderr: () => err };
}
async function waitForPort(run) {
  const timeout = Date.now() + 10_000;
  while (Date.now() < timeout) {
    const port = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(run.stdout())?.[1];
    if (port) return Number(port);
    if (run.child.exitCode !== null || run.child.signalCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw Error("launcher did not start an isolated listener; "+launchDiagnostic({stderr:run.stderr()}));
}
async function stop(run) {
  if (run.child.exitCode !== null || run.child.signalCode !== null) return await run.done;
  run.child.kill("SIGTERM");
  const force = setTimeout(() => run.child.kill("SIGKILL"), 5000);
  try { return await run.done; } finally { clearTimeout(force); }
}
async function get(base, path, status, headers = {}) {
  const resp = await fetch(base + path, { headers, signal: AbortSignal.timeout(5000) });
  assert.equal(resp.status, status);
  return resp.json();
}

try {
  for (const version of ["v22.13.0", "22.99.1", "v24.24.0"]) assert.ok(supportsNode(version));
  for (const version of ["v22.12.0", "v20.99.1", "v22.13.0-pre", "invalid"]) {
    assert.equal(supportsNode(version), false);
  }
  assert.deepEqual(launchConfiguration(["--dev", "--port", "3001"], {
    HOST: "localhost",
  }), { host: "127.0.0.1", port: "3001", dev: true, temporaryOwner:false, check: false, memory: false });
  assert.equal(launchConfiguration(["--dev", "--memory", "--check"], { HOST: "::1" }).host, "::1");

  run("help", ["--help"], {}, 0, /yerel başlatma/);
  run("absent-mode", ["--check"], {}, 1, /UAP_LOCAL_AUTH_JSON/);
  const temporaryCheck=run("temporary-owner-check",["--check","--temporary-owner"],{},0,/geçici veri/);
  assert.equal(/[A-Za-z0-9_-]{43}/.test(temporaryCheck.stdout+temporaryCheck.stderr),false,"temporary-owner check must not log token");
  const profileEnv={UAP_DB_PATH:undefined,UAP_WORKSPACE_ROOT:undefined};
  const profilePath=join(fixture,"synthetic-profile-for-preflight");
  initializeLocalOwnerProfile(profilePath);
  const profile=readLocalOwnerProfile(profilePath),sentinel=Buffer.from("synthetic invalid sqlite; preflight must not inspect this file");
  writeFileSync(profile.databasePath,sentinel);
  const profileCheck=run("profile-check",["--check","--profile",profilePath],profileEnv,0,/SQLite DB açılmadı, bütünlük\/şema doğrulanmadı/);
  assert.deepEqual(readFileSync(profile.databasePath),sentinel,"profile preflight must not open or rewrite the synthetic SQLite file");
  assert.equal(existsSync(profile.workspaceRoot),false,"profile preflight must not create its workspaces directory");
  const newCheck=run("new-profile-check",["--check-new-profile"],profileEnv,0,/profil veya token oluşturulmadı/);
  assert.equal(/[A-Za-z0-9_-]{43}/.test(newCheck.stdout+newCheck.stderr),false);
  for(const extra of ["--check","--dev","--temporary-owner","--memory","--open-browser","--check-new-profile"]){
    run("new-profile-check-exclusive",["--check-new-profile",extra],profileEnv,1,/seçenek/);
  }
  for(const env of [{UAP_STORAGE:"memory"},{UAP_DB_PATH:"unused"},{UAP_WORKSPACE_ROOT:"unused"},{UAP_LOCAL_AUTH_JSON:"[]"},
      {UAP_ENABLE_INSECURE_DEV_AUTH:"true"}]){
    run("new-profile-settings-conflict",["--check-new-profile"],{...profileEnv,...env},1,/Yerel profil ayrı/);
  }
  run("temporary-owner-noninteractive",["--temporary-owner"],{},1,/etkileşimli yerel terminalde/);
  run("temporary-owner-persistent",["--temporary-owner"],{UAP_STORAGE:"sqlite"},1,/mevcut SQLite/);

  run("implicit-dev", ["--check"], { UAP_ENABLE_INSECURE_DEV_AUTH: "true" }, 1, /--dev/);
  run("wrong-host", ["--dev"], { HOST: "0.0.0.0" }, 1, /loopback/);
  run("wrong-hostname", ["--dev"], { HOST: "example.test" }, 1, /loopback/);
  run("production", ["--dev"], { NODE_ENV: "production" }, 1, /development/);
  run("test-mode", ["--dev"], { NODE_ENV: "test" }, 1, /development/);
  for (const port of ["-1", "65536", "1e3", "01", " 3000", ""]) {
    run("invalid-port", ["--dev", "--port", port], {}, 1, /PORT/);
  }
  run("invalid-env-port", ["--dev"], { PORT: "1e3" }, 1, /PORT/);
  run("duplicate", ["--dev", "--dev"], {}, 1, /tekrar/);
  run("extra", ["--dev", marker], {}, 1, /seçenek/);
  run("missing-port", ["--dev", "--port"], {}, 1, /--port/);
  run("bad-bool", ["--dev"], { UAP_ENABLE_INSECURE_DEV_AUTH: marker }, 1, /true veya false/);
  run("bad-storage", ["--dev"], { UAP_STORAGE: marker }, 1, /UAP_STORAGE/);
  run("conflict", ["--dev"], { UAP_LOCAL_AUTH_JSON: marker }, 1, /birleştirilemez/);
  run("conflict-env", ["--check"], {
    UAP_LOCAL_AUTH_JSON: marker, UAP_ENABLE_INSECURE_DEV_AUTH: "true",
  }, 1, /birleştirilemez/);
  run("empty-bearer", ["--check"], { UAP_LOCAL_AUTH_JSON: "" }, 1, /geçersiz/);
  run("bad-bearer", ["--check"], { UAP_LOCAL_AUTH_JSON: marker }, 1, /geçersiz/);

  assert.equal(launchDiagnostic({stderr:"UAP-LAUNCH:DEPENDENCY_RESOLUTION:MODULE_NOT_FOUND\n"+marker}),"launcher=DEPENDENCY_RESOLUTION:MODULE_NOT_FOUND");
  assert.equal(launchDiagnostic({stderr:"UAP-LAUNCH:"+marker}),"launcher=UNCLASSIFIED");
  assert.equal(launchDiagnostic({error:{code:"ETIMEDOUT",message:marker}}),"spawn=ETIMEDOUT");
  assert.equal(launchDiagnostic({error:{code:marker,message:marker}}),"spawn=OTHER");
  assert.equal(launchDiagnostic({error:{get code(){throw Error(marker)}}}),"spawn=OTHER");
  assert.equal(launchDiagnostic({stderr:"Error [ERR_MODULE_NOT_FOUND]: "+marker}),"node=ERR_MODULE_NOT_FOUND");
  const incomplete = join(fixture, "incomplete");
  mkdirSync(join(incomplete, "scripts"), { recursive: true });
  const copy = join(incomplete, "scripts", "launch-local.mjs");
  copyFileSync(entry, copy);
  assert.match(launchDiagnostic(run("missing-deps", ["--check", "--dev"], {}, 1, /bağımlılıklar eksik/, copy)),/^launcher=DEPENDENCY_MANIFEST(?:[:][A-Z_]+)?$/);
  // The marker changes only actionable wording for prebuilt packages.
  // No installation, compilation, server start, or acceptance of a partial
  // package occurs as a consequence of this marker.
  const previewManifest=join(incomplete, "PREVIEW-MANIFEST.json");
  writeFileSync(previewManifest, "{}");
  const missingPreviewDeps=run("preview-missing-deps", ["--check","--dev"], {}, 1, /Önizleme klasöründe bun install --frozen-lockfile/ ,copy);
  assert.equal(launchDiagnostic(missingPreviewDeps),"launcher=DEPENDENCY_MANIFEST:ENOENT");
  assert.doesNotMatch(missingPreviewDeps.stderr+missingPreviewDeps.stdout,/npm run build/);
  rmSync(previewManifest);
  // Minimal fixture metadata only for testing the missing-build branch.
  // The launcher resolves but does not execute this synthetic package.
  const syntheticExpress = join(incomplete, "node_modules", "express");
  mkdirSync(syntheticExpress, { recursive: true });
  writeFileSync(join(syntheticExpress, "package.json"), JSON.stringify({ name: "express", main: "missing-entry.js" }));
  run("missing-resolution", ["--check","--dev"], {},1,/UAP-LAUNCH:DEPENDENCY_RESOLUTION/,copy);
  // A seemingly valid package main pointing at a sibling is not portable.
  writeFileSync(join(syntheticExpress,"package.json"),JSON.stringify({name:"express",main:"../outside.js"}));
  writeFileSync(join(incomplete,"node_modules","outside.js"),"throw Error('"+marker+"');");
  run("escaped-resolution",["--check","--dev"],{},1,/UAP-LAUNCH:DEPENDENCY_ENTRY_SCOPE/,copy);
  writeFileSync(join(syntheticExpress, "package.json"), JSON.stringify({ name: "express", main: "index.js" }));
  writeFileSync(join(syntheticExpress, "index.js"), "throw Error('fixture package must not be imported');");
  assert.equal(launchDiagnostic(run("missing-build", ["--check", "--dev"], {}, 1, /Derlenmiş uygulama eksik/, copy)),"launcher=COMPILED_ENTRY");
  writeFileSync(previewManifest, "{}");
  const missingPreviewBuild=run("preview-missing-build", ["--check","--dev"], {},1,/önceden derlenmiş ZIP.*manifesti doğrulayın/,copy);
  assert.equal(launchDiagnostic(missingPreviewBuild),"launcher=COMPILED_ENTRY");
  assert.doesNotMatch(missingPreviewBuild.stderr+missingPreviewBuild.stdout,/npm run build/);
  // Source tree wins the wording decision even if a stale marker was copied.
  mkdirSync(join(incomplete,"src"));
  writeFileSync(join(incomplete,"src","server.ts"),"// fixture only");
  run("source-with-marker",["--check","--dev"],{},1,/npm run build/,copy);
  rmSync(previewManifest);
  console.log("PASS Node version, strict args, explicit auth, unsafe host/port/mode, incomplete install, external dependency entry rejected, source/preview recovery, fixed diagnostic categories; no preflight stores");

  const token = randomBytes(32).toString("base64url");
  const fingerprint = createHash("sha256").update(token, "utf8").digest("hex");
  const auth = JSON.stringify([{ actorId: "user_owner", sha256: fingerprint }]);
  const preflight = run("check-bearer", ["--check"], { UAP_LOCAL_AUTH_JSON: auth }, 0, /ön kontrol geçti/);
  assert.equal((preflight.stdout + preflight.stderr).includes(fingerprint), false);
  run("check-dev", ["--check", "--dev", "--memory"], {}, 0, /Sunucu başlatılmadı/);
  console.log("PASS actual built identity preflight without DB, listener or secret logs");

  // Simulate a package manager's internal directory aliases. A package whose
  // dependency is adjacent to its real path must retain that resolution after
  // moving the tree, not resolve from the original installation.
  const linkedRoot=join(fixture,"linked source"),linkedCopy=join(fixture,"Bağlantılı Kopya");
  mkdirSync(linkedRoot);mkdirSync(linkedCopy);
  const linkedModules=join(linkedRoot,"node_modules"),copyModules=join(linkedCopy,"node_modules");
  const aBase=join(linkedModules,".store","a","node_modules"),bBase=join(linkedModules,".store","b","node_modules");
  const a=join(aBase,"fixture-a"),b=join(bBase,"fixture-b");
  for(const [folder,name,code] of [[a,"fixture-a","module.exports=require('fixture-b');"],[b,"fixture-b","module.exports='linked-transitive-ok';"]]){
    mkdirSync(folder,{recursive:true});writeFileSync(join(folder,"package.json"),JSON.stringify({name,main:"index.cjs"}));
    writeFileSync(join(folder,"index.cjs"),code);
  }
  const directoryLink=(target,alias)=>symlinkSync(process.platform==="win32"?target:relative(dirname(alias),target),alias,process.platform==="win32"?"junction":"dir");
  directoryLink(a,join(linkedModules,"fixture-a"));directoryLink(b,join(aBase,"fixture-b"));
  writeFileSync(join(linkedRoot,"package.json"),"{}");writeFileSync(join(linkedCopy,"package.json"),"{}");
  assert.ok(relative(realpathSync(join(a,"index.cjs")),createRequire(join(linkedRoot,"package.json")).resolve("fixture-a"))==="","source fixture alias must resolve inside physical package");
  const linkedStats=copyPortableFixtureTree(linkedModules,copyModules);
  assert.equal(linkedStats.links,2);
  const copiedRequire=createRequire(join(linkedCopy,"package.json"));
  const copiedA=realpathSync(join(copyModules,".store","a","node_modules","fixture-a","index.cjs"));
  assert.ok(relative(copiedA,copiedRequire.resolve("fixture-a"))==="","copied package must resolve to its own physical entry");
  // The original installed root is temporarily absent while requiring the
  // copied fixture, proving no original-source resolution is needed.
  const unavailableSource=join(fixture,"linked source unavailable");
  renameSync(linkedRoot,unavailableSource);
  try{assert.equal(copiedRequire("fixture-a"),"linked-transitive-ok");}
  finally{renameSync(unavailableSource,linkedRoot);}
  assert.equal(readFileSync(join(copyModules,"fixture-a","package.json"),"utf8"),readFileSync(join(a,"package.json"),"utf8"));
  // Refuse to copy a private/outside directory even when a package link points
  // there; keep fixture-local failure diagnostics fixed.
  const outside=join(fixture,"outside");mkdirSync(outside);writeFileSync(join(outside,"private.txt"),marker);
  directoryLink(outside,join(linkedModules,"escape"));
  assert.throws(()=>copyPortableFixtureTree(linkedModules,join(linkedCopy,"escape-copy")),error=>error.message==="portable fixture copy: LINK_SCOPE");
  console.log("PASS copied internal directory links preserve isolated transitive module resolution; escaping link rejected");
  // Real compiled release copied to a path containing spaces and Turkish
  // letters. Only its own isolated files are removed/emptied below.
  const release = join(fixture, "Dağıtım Kopyası");
  mkdirSync(join(release, "scripts"), { recursive: true });
  copyFileSync(entry, join(release, "scripts", "launch-local.mjs"));
  for (const [source, target] of [
    [join(repo, "scripts", "local-setup-guide.mjs"), join(release, "scripts", "local-setup-guide.mjs")],
    [join(repo, "scripts", "local-owner-profile.mjs"), join(release, "scripts", "local-owner-profile.mjs")],
    [join(repo, "Start-UAP-Setup.cmd"), join(release, "Start-UAP-Setup.cmd")],
    [join(repo, "Start-UAP-Setup.sh"), join(release, "Start-UAP-Setup.sh")],
  ]) copyFileSync(source, target);
  for (const asset of ["scripts/local-setup-guide.mjs", "scripts/local-owner-profile.mjs", "Start-UAP-Setup.cmd", "Start-UAP-Setup.sh"])
    assert.ok(existsSync(join(release, asset)), "portable setup asset missing: " + asset);
  copyFileSync(join(repo, "package.json"), join(release, "package.json"));
  for(const dir of ["dist","public","node_modules"]){
    const counts=copyPortableFixtureTree(join(repo,dir),join(release,dir));
    console.log("PASS portable "+dir+" copy: "+counts.files+" files, "+counts.directories+" directories, "+counts.links+" internal aliases");
  }
  // Check exact copied Express manifest and physical entry before launching.
  // This would have localized the observed Windows22 missing-manifest failure
  // immediately instead of only surfacing the child launcher exit code.
  verifyPortableExpress(repo,release);
  // Reproduce the observed missing-manifest symptom in the copy, before any
  // child launch; make sure the next diagnostic never accepts a partial tree.
  const copiedManifest=join(release,"node_modules","express","package.json");
  const manifestBytes=readFileSync(copiedManifest);
  rmSync(copiedManifest);
  assert.throws(()=>verifyPortableExpress(repo,release),error=>error.message==="portable fixture copy: DEPENDENCY_MANIFEST:ENOENT");
  writeFileSync(copiedManifest,Buffer.concat([manifestBytes,Buffer.from(" ")]));
  assert.throws(()=>verifyPortableExpress(repo,release),error=>error.message==="portable fixture copy: DEPENDENCY_MANIFEST");
  writeFileSync(copiedManifest,manifestBytes);
  verifyPortableExpress(repo,release);
  console.log("PASS copied actual Express manifest and physical entry match installed bytes and local resolution; missing/altered copied manifest rejected");
  const releaseEntry = join(release, "scripts", "launch-local.mjs");
  const stagedGuide = spawnSync(process.execPath, [join(release, "scripts", "local-setup-guide.mjs"), "--help"], {
    cwd: fixture, env: env("staged-guide-help"), encoding: "utf8", timeout: 5000, windowsHide: true,
  });
  assert.equal(stagedGuide.status, 0, "staged setup guide must run from packaged files");
  assert.match(stagedGuide.stdout, /etkileşimli terminalde/);
  console.log("PASS portable setup guide entry and dependencies included in staged release");
  run("portable-complete", ["--check", "--dev", "--memory"], {}, 0, /ön kontrol geçti/, releaseEntry);
  writeFileSync(join(release,"PREVIEW-MANIFEST.json"),"{}");
  rmSync(join(release, "public", "dashboard.js"));
  assert.equal(launchDiagnostic(run("portable-ui-missing", ["--check", "--dev", "--memory"], {}, 1, /Arayüz kaynak dosyaları eksik.*dashboard\.js/, releaseEntry)),"launcher=PUBLIC_ASSETS");
  // Normal launch must stop before importing the server as well.
  run("portable-no-start", ["--dev"], {}, 1, /Arayüz kaynak dosyaları eksik.*dashboard\.js/, releaseEntry);
  copyFileSync(join(repo, "public", "dashboard.js"), join(release, "public", "dashboard.js"));
  writeFileSync(join(release, "public", "messages.css"), "");
  run("portable-ui-empty", ["--check", "--dev", "--memory"], {}, 1, /Arayüz kaynak dosyaları eksik.*messages\.css/, releaseEntry);
  copyFileSync(join(repo, "public", "messages.css"), join(release, "public", "messages.css"));
  rmSync(join(release, "dist", "collaboration", "peer-sdk.js"));
  const missingPeer=run("portable-peer-missing", ["--check", "--dev", "--memory"], {}, 1, /Derlenmiş tarayıcı modülleri eksik.*peer-sdk\.js.*önceden derlenmiş ZIP/, releaseEntry);
  assert.equal(launchDiagnostic(missingPeer),"launcher=PEER_ASSETS");
  assert.doesNotMatch(missingPeer.stderr+missingPeer.stdout,/npm run build/);
  copyFileSync(join(repo, "dist", "collaboration", "peer-sdk.js"), join(release, "dist", "collaboration", "peer-sdk.js"));
  run("portable-restored", ["--check", "--dev", "--memory"], {}, 0, /ön kontrol geçti/, releaseEntry);
  console.log("PASS portable release path with spaces/Unicode, partial or empty UI and compiled peer assets rejected before server or DB");

  for (const [name, args, extra, isBearer] of [
    ["dev-runtime", ["--dev", "--port", "0"], {}, false],
    ["bearer-runtime", ["--memory"], { UAP_LOCAL_AUTH_JSON: auth }, true],
  ]) {
    const proc = start(name, args, extra, isBearer ? releaseEntry : entry);
    let base, outcome;
    try {
      base = "http://127.0.0.1:" + await waitForPort(proc);
      for (const [asset, mime] of [
        ["/", /text\/html/], ["/ui/dashboard.js", /javascript/],
        ["/ui/dashboard.css", /text\/css/], ["/peer-sdk/peer-sdk.js", /javascript/],
      ]) {
        const response = await fetch(base + asset, { headers: { Accept: "text/html" }, signal: AbortSignal.timeout(5000) });
        assert.equal(response.status, 200, asset);
        assert.match(response.headers.get("content-type"), mime);
        assert.ok((await response.text()).length > 0, "empty asset: " + asset);
      }
      const actorHeaders = { "x-actor-user-id": "user_owner" };
      const bearerHeaders = { Authorization: "Bearer " + token };
      await get(base, "/api/identity", 401);
      if (isBearer) {
        await get(base, "/api/identity", 401, actorHeaders);
        assert.deepEqual(await get(base, "/api/identity", 200, bearerHeaders), {
          actorId: "user_owner", mode: "local-bearer",
        });
        assert.equal(existsSync(join(fixture, name, "data.sqlite")), false);
      } else {
        assert.equal((await get(base, "/api/identity", 200, actorHeaders)).actorId, "user_owner");
        assert.ok(existsSync(join(fixture, name, "data.sqlite")), "SQLite fixture was not created");
      }
      await get(base, "/api/identity", 403, {
        ...(isBearer ? bearerHeaders : actorHeaders), Origin: "https://outside.invalid",
      });
    } finally {
      outcome = await stop(proc);
      for (const secret of [token, fingerprint, marker]) {
        assert.equal((proc.stdout() + proc.stderr()).includes(secret), false, "credential/log marker exposed");
      }
    }
    // Windows kill(signal) is not POSIX signal delivery; don't assert an
    // untested graceful shutdown there. The Linux test does require exit 0.
    if (process.platform !== "win32") assert.deepEqual(outcome, [0, null]);
    assert.equal(proc.child.exitCode === null && proc.child.signalCode === null, false);
    if (base) await assert.rejects(fetch(base + "/api/identity", { signal: AbortSignal.timeout(1000) }));
    console.log("PASS real loopback HTTP " + name + " auth, static UI assets, cross-origin denial, shutdown and closed listener");
  }
  console.log("PASS local launcher smoke; no real user data, accounts, remote services, package installation or .exe.");
} finally {
  rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
