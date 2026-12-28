/** Opt-in real browser test; no cloud deployment, remote ICE, real account or
 * user profile. Requires locally installed Playwright and sandboxed Chromium.
 * Run after build: PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node scripts/peer-browser-live-smoke.mjs
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isAbsolute, resolve } from "node:path";
import { InMemorySignalingProvider } from "../dist/collaboration/signaling.js";

const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (executablePath && !isAbsolute(executablePath)) throw new Error("CHROMIUM_EXECUTABLE_PATH must be absolute.");
const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath || !isAbsolute(modulePath)) throw new Error("Set PLAYWRIGHT_MODULE to a trusted, installed Playwright module's absolute path.");
const { chromium } = await import(pathToFileURL(modulePath).href);
const root = fileURLToPath(new URL("../dist/collaboration/", import.meta.url));
const files = new Set(["peer-browser-room.js", "peer-browser-session.js", "peer-webcrypto.js", "peer-negotiation.js", "peer-sdp.js"]);
const server = createServer(async (req,res)=>{
  try {
    if (req.method !== "GET") {res.writeHead(405).end();return;}
    if(req.url === "/") {res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end("<!doctype html><title>Local RTC test</title>");return;}
    const match = /^\/lib\/([a-z-]+\.js)$/.exec(req.url ?? "");
    if(!match || !files.has(match[1])){res.writeHead(404).end();return;}
    res.writeHead(200,{"content-type":"text/javascript; charset=utf-8","cache-control":"no-store"}).end(await readFile(resolve(root,match[1])));
  } catch {res.writeHead(500).end();}
});
const workerFixture = process.env.UAP_LOCAL_WORKER === "1" ? await (await import("./cloudflare-local-runtime-smoke.mjs")).createLocalWorkerFixture() : null;
const provider = workerFixture?.host ?? new InMemorySignalingProvider();
const guestProvider = workerFixture?.guest ?? provider;
const published = [];
const closeCalls = [];
let ownerCapability;
let browser;
let ownerContext, guestContext;
async function signal(asGuest,method,...args) {
  const selected=asGuest?guestProvider:provider;
  switch(method) {
    case "create": { if(asGuest)throw new Error("Guest cannot provision"); const result=await selected.create();ownerCapability=result.owner;return result; }
    case "join": return selected.join(args[0]);
    case "publish": published.push(args[1]);return selected.publish(args[0],args[1]);
    case "poll": return selected.poll(args[0]);
    case "close": closeCalls.push(true);return selected.close(args[0]);
    default: throw new Error("Unknown signaling route.");
  }
}
try {
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  const addr=server.address();assert.ok(addr && typeof addr !== "string");
  // Opt in only on isolated loopback-only CI. Fake media permission lets
  // Chromium gather host candidates. No media stream is requested.
  const loopback = process.env.UAP_RTC_LOOPBACK === "1";
  browser=await chromium.launch({
    headless:true, chromiumSandbox:true, executablePath:executablePath || undefined,
    args:loopback ? ["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"] : []
  });
  const contextOptions = loopback ? {permissions:["microphone"]} : {};
  ownerContext=await browser.newContext(contextOptions);
  guestContext=await browser.newContext(contextOptions);
  const owner=await ownerContext.newPage(),guest=await guestContext.newPage();
  for(const page of [owner,guest]) {
    await page.exposeFunction("localSignal",(method,...args)=>signal(page===guest,method,...args));
    await page.goto(`http://127.0.0.1:${addr.port}/`);
    await page.evaluate(async()=>{
      globalThis.sdk=await import("/lib/peer-browser-room.js");
      globalThis.received=[];
      const call=(method)=>(...args)=>globalThis.localSignal(method,...args);
      globalThis.options={signaling:{create:call("create"),join:call("join"),publish:call("publish"),poll:call("poll"),close:call("close")},
        rtcConfig:{iceServers:[]},timeoutMs:15000,pollIntervalMs:100,disconnectGraceMs:2000,
        onMessage:m=>globalThis.received.push(m)};
    });
  }
  const invite=await owner.evaluate(async()=>{globalThis.room=await sdk.createBrowserOwnerPeerRoom(options);return room.invite});
  await guest.evaluate(async inv=>{globalThis.room=await sdk.joinBrowserGuestPeerRoom(inv,options)},invite);
  await Promise.all([owner.waitForFunction(()=>room.state==="ready",null,{timeout:18000}),guest.waitForFunction(()=>room.state==="ready",null,{timeout:18000})]);
  // Verify the mailbox is retired while the live local data channel is still
  // open, before sending any application payload. Poll only the local fixture.
  let retired=false;
  const retirementDeadline=Date.now()+3000;
  while(!retired&&Date.now()<retirementDeadline){
    if(closeCalls.length>0){
      try{await provider.poll(ownerCapability);}catch{retired=true;break;}
    }
    await new Promise(r=>setTimeout(r,30));
  }
  assert.equal(retired,true,"established owner must retire its local signaling mailbox");
  assert.equal(await owner.evaluate(()=>room.state),"ready");
  assert.equal(await guest.evaluate(()=>room.state),"ready");
  console.log("PASS local mailbox retired before application payload, both peers ready");
  const payloadA="UAP local browser private message A",payloadB="UAP local browser private message B";
  await owner.evaluate(async text=>room.send(text),payloadA);
  await guest.evaluate(async text=>room.send(text),payloadB);
  await Promise.all([owner.waitForFunction(()=>received.length===1,null,{timeout:10000}),guest.waitForFunction(()=>received.length===1,null,{timeout:10000})]);
  assert.deepEqual(await owner.evaluate(()=>received),[{text:payloadB,sender:"guest"}]);
  assert.deepEqual(await guest.evaluate(()=>received),[{text:payloadA,sender:"owner"}]);
  assert.deepEqual(published.map(d=>d.type),["offer","answer"]);
  if (loopback) {
    for (const {sdp} of published) {
      const hosts = [...sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) /gm)].map(m=>m[1]);
      assert.ok(hosts.length && hosts.every(h=>h==="127.0.0.1" || h==="::1"), "Expected only loopback ICE candidates");
    }
    console.log("PASS both descriptions contain only loopback ICE candidates");
  }
  assert.ok(!JSON.stringify(published).includes(payloadA) && !JSON.stringify(published).includes(payloadB) && !JSON.stringify(published).includes(invite.invitation));
  if(workerFixture) for(const privateValue of [payloadA,payloadB,invite.invitation,workerFixture.operator]) assert.ok(!workerFixture.bodies.join("").includes(privateValue));
  await owner.evaluate(()=>room.close());
  await guest.waitForFunction(()=>room.state==="closed",null,{timeout:10000});
  assert.ok(closeCalls.length>0);await assert.rejects(provider.poll(ownerCapability));
  console.log("PASS real local Chromium two-context RTC/WebCrypto, bidirectional messages, signaling-only SDP, owner closure"+(workerFixture?" through real local workerd/SQLite DO HTTP adapter":""));
} finally {
  await Promise.allSettled([ownerContext?.close(),guestContext?.close()]);
  await browser?.close();
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await workerFixture?.dispose();
}
