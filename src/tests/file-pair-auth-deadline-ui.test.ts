/** Static timing boundary regression. Actual wall-clock delayed invite and
 * missing-hello timeout use scripts/file-pair-auth-deadline-smoke.mjs. */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const ui=readFileSync(new URL("../../public/file-pair-ui.js",import.meta.url),"utf8");
test("dedicated file authentication timer starts only in a live native open hello, not while invitation is pending",()=>{
  const attach=ui.slice(ui.indexOf("function attachChannel("),ui.indexOf("let ownerConnectionId"));
  const start=attach.indexOf("const startHello = () =>");
  const arm=attach.indexOf("handshakeTimer = setTimeout(cancelHandshake, authTimeoutMs)");
  const listener=attach.indexOf('channel.addEventListener("open"');
  assert.ok(start>=0&&arm>start&&listener>arm);
  assert.match(attach,/const authTimeoutMs = 20000/);
  assert.match(attach,/channel\.readyState !== "open"/);
  assert.match(attach,/if \(!helloStarted\) await startHello\(\)/);
  assert.match(attach,/if \(channel\.readyState === "open"\) void startHello\(\)/);
  assert.equal((attach.match(/setTimeout\(/g)||[]).length,1,"single authentication deadline");
});
test("file authentication cancellation and monotonic expiry fence late crypto and stale generation before ready",()=>{
  for (const source of [ui.replace(/\r\n/g, "\n"), ui.replace(/\r?\n/g, "\r\n")]) {
    assert.match(source,/authDeadline = performance\.now\(\) \+ authTimeoutMs/);
    assert.match(source,/performance\.now\(\) >= authDeadline/);
    assert.match(source,/assertRun\(run\);\r?\n    if \(authSettled \|\| authDeadline === null/);
    assert.match(source,/authSettled = true; clearAuthDeadline\(\); handshake\.abort\(\)/);
    assert.match(source,/clearTimeout\(handshakeTimer\); handshakeTimer = undefined; authDeadline = null/);
    assert.match(source,/const completed = await handshake\.complete\(envelope\.value, Date\.now\(\)\);[\s\S]*?try \{ assertAuthLive\(\); \} catch \(error\) \{ completed\.close\(\); throw error; \}/);
    assert.match(source,/authSettled = true; clearAuthDeadline\(\);\r?\n        cryptoChannel = completed/);
    assert.match(source,/abortHandshake\?\.\(\); abortHandshake = undefined/);
  }
});
