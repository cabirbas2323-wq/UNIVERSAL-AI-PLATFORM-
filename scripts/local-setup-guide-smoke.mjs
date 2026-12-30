/** Deterministic CLI state-machine test: no provider, network, profile write or child process. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runSetupGuide, setupChildSucceeded, setupFailureMessage } from "./local-setup-guide.mjs";

async function scenario(answers, { isTTY = true, executeResult = true } = {}) {
  const queue = [...answers], calls = [], output = { text: "", write(value) { this.text += value; } };
  const result = await runSetupGuide({ input: {}, output, isTTY, choose: async () => queue.shift(),
    execute: async (script, args, stdio) => { calls.push({ script, args, stdio }); return Array.isArray(executeResult) ? executeResult[calls.length-1] : executeResult; } });
  return { result, calls, output: output.text };
}
await assert.rejects(runSetupGuide({ input: {}, output: { write() {} }, isTTY: false, choose: async () => { throw new Error("must not prompt"); } }), /yalnız etkileşimli terminalde/);
assert.match(setupFailureMessage(new Error("Node.js 22.13 veya yenisi gerekli. Resmi kurulum: https://nodejs.org/en/download. Kurulumdan sonra yeni bir terminal açıp bu başlatıcıyı yeniden çalıştırın.")), /https:\/\/nodejs\.org\/en\/download/);
assert.equal(setupFailureMessage(new Error("Etkileşimli terminal gerekli.")), "Etkileşimli terminal gerekli.");
assert.equal(setupFailureMessage(new Error("Açık mutlak yerel profil yolu gerekli.")), "Açık mutlak yerel profil yolu gerekli.");
assert.equal(setupFailureMessage(new Error("Seçim geçersiz; hiçbir işlem başlatılmadı.")), "Seçim geçersiz; hiçbir işlem başlatılmadı.");
assert.equal(setupFailureMessage(new Error("private path or other unexpected detail")), "Sihirbaz beklenmeyen bir hatayla durdu. Güvenlik kontrollerini atlamayın; yeniden denemeden önce son aşamayı kontrol edin.");
const entry = spawnSync(process.execPath, [fileURLToPath(new URL("./local-setup-guide.mjs", import.meta.url))], { encoding: "utf8" });
assert.equal(entry.status, 1);
assert.match(entry.stderr, /Etkileşimli terminal gerekli\./, "actual CLI entry keeps its actionable TTY diagnosis");
const cancel = await scenario(["q"]); assert.equal(cancel.result, "cancelled"); assert.deepEqual(cancel.calls, []);
const demo = await scenario(["1","hayır"]); assert.equal(demo.result, "launched_demo"); assert.equal(demo.calls.length, 2);
assert.deepEqual(demo.calls.map(call => call.args), [["--check", "--temporary-owner"], ["--temporary-owner"]]);
const demoBrowser = await scenario(["1","evet"]); assert.deepEqual(demoBrowser.calls.map(call => call.args), [["--check","--temporary-owner","--open-browser"],["--temporary-owner","--open-browser"]]);
assert.ok(demo.calls.every(call => call.stdio === "inherit"));
const at = n => process.platform === "win32" ? "C:\\absolute\\" + n : "/absolute/" + n;
const existing = await scenario(["2", at("profile"),"hayır"]); assert.equal(existing.result, "launched_profile");
assert.deepEqual(existing.calls.map(call => call.args), [["--check", "--profile", at("profile")], ["--profile", at("profile")]]);
const prepared = await scenario(["3", at("new-profile"), "evet", "hayır"]);
assert.equal(prepared.result, "prepared_only"); assert.equal(prepared.calls.length, 2);
assert.deepEqual(prepared.calls[0].args, ["--check-new-profile"]);
assert.match(prepared.calls[1].script, /local-owner-profile\.mjs$/);
assert.deepEqual(prepared.calls[1].args, ["--init", at("new-profile")]);
const opened = await scenario(["3", at("new-profile-2"), "evet", "evet", "evet"]);
assert.equal(opened.result, "launched_profile"); assert.deepEqual(opened.calls.map(call => call.args), [
  ["--check-new-profile"], ["--init", at("new-profile-2")], ["--check", "--profile", at("new-profile-2"),"--open-browser"], ["--profile", at("new-profile-2"),"--open-browser"],
]);
const denied = await scenario(["3", at("new-profile-3"), "hayır"]);
assert.equal(denied.result, "cancelled"); assert.deepEqual(denied.calls, []);
const failedCheck = await scenario(["1","hayır"], { executeResult: false }); assert.equal(failedCheck.result, "preflight_failed"); assert.equal(failedCheck.calls.length, 1);
const failedNew = await scenario(["3", at("new-profile"), "evet"], {executeResult:false});
assert.equal(failedNew.result,"preflight_failed");
assert.deepEqual(failedNew.calls.map(call=>call.args),[["--check-new-profile"]]);
assert.match(failedNew.output,/Yeni profil veya token oluşturulmadı/);
const failedAfterInit=await scenario(["3",at("new-profile"),"evet","evet","hayır"],{executeResult:[true,true,false]});
assert.equal(failedAfterInit.result,"preflight_failed");
assert.deepEqual(failedAfterInit.calls.map(call=>call.args),[["--check-new-profile"],["--init",at("new-profile")],["--check","--profile",at("new-profile")]]);
assert.match(failedAfterInit.output,/Mevcut ayrı profil \(2\)/);
await assert.rejects(scenario(["2","relative-path"]), /mutlak yerel/);
await assert.rejects(scenario(["3","relative-path","evet"]), /mutlak yerel/);
assert.equal(demo.output.includes("A".repeat(43)), false, "guide never prints a token value");
assert.equal(setupChildSucceeded(0, null, true, false),true);
assert.equal(setupChildSucceeded(0, null, true, true),false,"preparatory Ctrl+C cannot advance even on child exit0");
assert.equal(setupChildSucceeded(0, null, false, true),true,"graceful runtime Ctrl+C remains successful");
assert.equal(setupChildSucceeded(1, null, true, false),false);
assert.equal(setupChildSucceeded(0, "SIGTERM", true, false),false);
console.log("PASS setup guide choices, cancel, TTY gate, argv allowlist, no auto-open, preflight stop and cancellation latch");

const previewPlan=Object.freeze({root:at("verified preview"),bun:at("installed bun"),manifestHash:"a".repeat(64),bunIdentity:[1,2,3,4]});
async function previewScenario(answers,{preview=true,dependenciesPresent=false,executeResult=[true,true,true],installResult=true,prepareResult=[previewPlan]}={}){
  const queue=[...answers],calls=[],installs=[],output={text:"",write(value){this.text+=value;}};
  let prepares=0;
  const result=await runSetupGuide({input:{},output,isTTY:true,preview,dependenciesPresent,choose:async()=>queue.shift(),
    prepareInstall:()=>prepareResult[Math.min(prepares++,prepareResult.length-1)],
    execute:async(script,args,stdio)=>{calls.push({script,args,stdio});return executeResult[calls.length-1];},
    installPreview:async(plan,stdio)=>{installs.push({plan,stdio});return installResult;}});
  return {result,calls,installs,output:output.text,prepares};
}
const previewRejected=await previewScenario(["4","hayır"]);
assert.equal(previewRejected.result,"cancelled");assert.deepEqual(previewRejected.calls,[]);assert.deepEqual(previewRejected.installs,[]);
assert.match(previewRejected.output,/bun install --frozen-lockfile/);assert.match(previewRejected.output,/Ağdan kilitli paketleri/);
assert.match(previewRejected.output,/yerleşik|yayıncı imzası/);assert.match(previewRejected.output,/node_modules/);
const verifyFailed=await previewScenario(["4","evet"],{executeResult:[false]});
assert.equal(verifyFailed.result,"dependency_verify_failed");assert.equal(verifyFailed.calls.length,1);assert.deepEqual(verifyFailed.installs,[]);
const installFailed=await previewScenario(["4","evet"],{installResult:false});
assert.equal(installFailed.result,"dependency_install_failed");assert.equal(installFailed.calls.length,1);assert.equal(installFailed.installs.length,1);
const postVerifyFailed=await previewScenario(["4","evet"],{executeResult:[true,false]});
assert.equal(postVerifyFailed.result,"dependency_postcheck_failed");assert.equal(postVerifyFailed.calls.length,2);
const checkFailed=await previewScenario(["4","evet"],{executeResult:[true,true,false]});
assert.equal(checkFailed.result,"dependency_postcheck_failed");assert.equal(checkFailed.calls.length,3);
const verifyArgs=["--verify",previewPlan.root,"--expect-manifest-sha256",previewPlan.manifestHash];
const previewSuccess=await previewScenario(["4","evet","q"]);
assert.equal(previewSuccess.result,"cancelled");assert.deepEqual(previewSuccess.calls.map(c=>c.args),[verifyArgs,verifyArgs,["--check-new-profile"]]);
assert.ok(previewSuccess.calls.slice(0,2).every(c=>c.script.endsWith("stage-local-preview.mjs")));
assert.ok(previewSuccess.calls.at(-1).script.endsWith("launch-local.mjs"));
assert.deepEqual(previewSuccess.installs,[{plan:previewPlan,stdio:"inherit"}]);
assert.match(previewSuccess.output,/bu menüden başlatma seçebilirsiniz/);
assert.equal(previewSuccess.output.split("UAP yerel kurulum").length-1,2,"successful install returns to same menu");
assert.equal(previewSuccess.output.split("UAP yerel kurulum")[2].includes("4) Temiz önizleme"),false,"install option is not repeated");
const alreadyInstalled=await previewScenario(["1"],{dependenciesPresent:true,prepareResult:[previewPlan],executeResult:[true,true]});
assert.equal(alreadyInstalled.result,"cancelled");
assert.equal(alreadyInstalled.output.includes("Seçim (1/2/3/4"),false);
assert.match(alreadyInstalled.output,/zaten var; yeniden kurulum önerilmiyor/);
assert.deepEqual(alreadyInstalled.installs,[]);
const changedAfterConsent=await previewScenario(["4","evet"],{prepareResult:[previewPlan,{...previewPlan,manifestHash:"b".repeat(64)}]});
assert.equal(changedAfterConsent.result,"dependency_setup_failed");assert.deepEqual(changedAfterConsent.calls,[]);assert.deepEqual(changedAfterConsent.installs,[]);
const changedAfterVerify=await previewScenario(["4","evet"],{prepareResult:[previewPlan,previewPlan,{...previewPlan,bun:at("other bun")}]});
assert.equal(changedAfterVerify.result,"dependency_setup_failed");assert.equal(changedAfterVerify.calls.length,1);assert.deepEqual(changedAfterVerify.installs,[]);
await assert.rejects(previewScenario(["4","evet"],{preview:false}),/Seçim geçersiz/);
console.log("PASS explicit prebuilt-only dependency menu, consent/no subprocess on deny, exact pinned verification, no install on verify failure, no launch/profile on install/check failure, changed plan blocked, success readiness only");
