/** Deterministic CLI state-machine test: no provider, network, profile write or child process. */
import assert from "node:assert/strict";
import { runSetupGuide, setupChildSucceeded } from "./local-setup-guide.mjs";

async function scenario(answers, { isTTY = true, executeResult = true } = {}) {
  const queue = [...answers], calls = [], output = { text: "", write(value) { this.text += value; } };
  const result = await runSetupGuide({ input: {}, output, isTTY, choose: async () => queue.shift(),
    execute: async (script, args, stdio) => { calls.push({ script, args, stdio }); return executeResult; } });
  return { result, calls, output: output.text };
}
await assert.rejects(runSetupGuide({ input: {}, output: { write() {} }, isTTY: false, choose: async () => { throw new Error("must not prompt"); } }), /yalnız etkileşimli terminalde/);
const cancel = await scenario(["q"]); assert.equal(cancel.result, "cancelled"); assert.deepEqual(cancel.calls, []);
const demo = await scenario(["1"]); assert.equal(demo.result, "launched_demo"); assert.equal(demo.calls.length, 2);
assert.deepEqual(demo.calls.map(call => call.args), [["--check", "--temporary-owner"], ["--temporary-owner"]]);
assert.ok(demo.calls.every(call => call.stdio === "inherit"));
const at = n => process.platform === "win32" ? "C:\\absolute\\" + n : "/absolute/" + n;
const existing = await scenario(["2", at("profile")]); assert.equal(existing.result, "launched_profile");
assert.deepEqual(existing.calls.map(call => call.args), [["--check", "--profile", at("profile")], ["--profile", at("profile")]]);
const prepared = await scenario(["3", at("new-profile"), "evet", "hayır"]);
assert.equal(prepared.result, "prepared_only"); assert.equal(prepared.calls.length, 1);
assert.match(prepared.calls[0].script, /local-owner-profile\.mjs$/);
assert.deepEqual(prepared.calls[0].args, ["--init", at("new-profile")]);
const opened = await scenario(["3", at("new-profile-2"), "evet", "evet"]);
assert.equal(opened.result, "launched_profile"); assert.deepEqual(opened.calls.map(call => call.args), [
  ["--init", at("new-profile-2")], ["--check", "--profile", at("new-profile-2")], ["--profile", at("new-profile-2")],
]);
const denied = await scenario(["3", at("new-profile-3"), "hayır"]);
assert.equal(denied.result, "cancelled"); assert.deepEqual(denied.calls, []);
const failedCheck = await scenario(["1"], { executeResult: false }); assert.equal(failedCheck.result, "preflight_failed"); assert.equal(failedCheck.calls.length, 1);
await assert.rejects(scenario(["2","relative-path"]), /mutlak yerel/);
await assert.rejects(scenario(["3","relative-path","evet"]), /mutlak yerel/);
assert.equal(demo.output.includes("A".repeat(43)), false, "guide never prints a token value");
assert.equal(setupChildSucceeded(0, null, true, false),true);
assert.equal(setupChildSucceeded(0, null, true, true),false,"preparatory Ctrl+C cannot advance even on child exit0");
assert.equal(setupChildSucceeded(0, null, false, true),true,"graceful runtime Ctrl+C remains successful");
assert.equal(setupChildSucceeded(1, null, true, false),false);
assert.equal(setupChildSucceeded(0, "SIGTERM", true, false),false);
console.log("PASS setup guide choices, cancel, TTY gate, argv allowlist, no auto-open, preflight stop and cancellation latch");
