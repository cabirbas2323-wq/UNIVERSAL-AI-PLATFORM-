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

const iceExperiment = process.env.UAP_PEER_ICE_EXPERIMENT;
if (iceExperiment !== undefined && (!["direct", "mixed", "relay-only"].includes(iceExperiment) ||
  process.env.UAP_RTC_LOOPBACK !== "1")) throw new Error("ICE experiment requires a supported mode and explicit isolated loopback.");
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (executablePath && !isAbsolute(executablePath)) throw new Error("CHROMIUM_EXECUTABLE_PATH must be absolute.");
const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath || !isAbsolute(modulePath)) throw new Error("Set PLAYWRIGHT_MODULE to a trusted, installed Playwright module's absolute path.");
const { chromium } = await import(pathToFileURL(modulePath).href);
const root = fileURLToPath(new URL("../dist/collaboration/", import.meta.url));
const files = new Set(["peer-browser-room.js","peer-ice-path.js", "peer-browser-session.js", "peer-webcrypto.js", "peer-negotiation.js", "peer-sdp.js",
  "peer-sdk.js", "peer-ice-config.js", "peer-owner-group.js", "http-signaling.js", "http-signaling-protocol.js"]);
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
let ownerCapability, guestCapability;
let browser, turnFixture;
let ownerContext, guestContext;
async function signal(asGuest,method,...args) {
  const selected=asGuest?guestProvider:provider;
  switch(method) {
    case "create": { if(asGuest)throw new Error("Guest cannot provision"); const result=await selected.create();ownerCapability=result.owner;return result; }
    case "join": {const result=await selected.join(args[0]);guestCapability=result;return result;}
    case "publish": published.push(args[1]);return selected.publish(args[0],args[1]);
    case "poll": return selected.poll(args[0]);
    case "close": {await selected.close(args[0]);closeCalls.push(asGuest?"guest":"owner");return;}
    default: throw new Error("Unknown signaling route.");
  }
}
try {
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  const addr=server.address();assert.ok(addr && typeof addr !== "string");
  // Opt in only on isolated loopback-only CI. Fake media permission lets
  // Chromium gather host candidates. No media stream is requested.
  const loopback = process.env.UAP_RTC_LOOPBACK === "1";
  if (iceExperiment) turnFixture = await (await import("./peer-local-turn-fixture.mjs")).createLocalTurnFixture();
  browser=await chromium.launch({
    headless:true, chromiumSandbox:true, executablePath:executablePath || undefined,
    ...(turnFixture ? { env: { PATH: process.env.PATH, HOME: turnFixture.home } } : {}),
    args:loopback ? ["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"] : []
  });
  const contextOptions = loopback ? {permissions:["microphone"]} : {};
  ownerContext=await browser.newContext(contextOptions);
  guestContext=await browser.newContext(contextOptions);
  const owner=await ownerContext.newPage(),guest=await guestContext.newPage();
  for(const page of [owner,guest]) {
    await page.exposeFunction("localSignal",(method,...args)=>signal(page===guest,method,...args));
    await page.goto(`http://127.0.0.1:${addr.port}/`);
    const relayMode = iceExperiment === "relay-only" || (iceExperiment === "mixed" && page === guest);
    await page.evaluate(async ice => {
      globalThis.sdk=await import(ice ? "/lib/peer-sdk.js" : "/lib/peer-browser-room.js");
      globalThis.received=[];
      const call=(method)=>(...args)=>globalThis.localSignal(method,...args);
      globalThis.options={signaling:{create:call("create"),join:call("join"),publish:call("publish"),poll:call("poll"),close:call("close")},
        ...(ice ? { ice } : { rtcConfig: { iceServers: [] } }),
        timeoutMs:15000,pollIntervalMs:100,disconnectGraceMs:2000,
        onMessage:m=>globalThis.received.push(m)};
    }, turnFixture ? { mode: relayMode ? "relay-only" : "direct-preferred", relays: [turnFixture.relay] } : null);
  }
  const invite=await owner.evaluate(async()=>{globalThis.room=await sdk.createBrowserOwnerPeerRoom(options);return room.invite});
  await guest.evaluate(async inv=>{globalThis.room=await sdk.joinBrowserGuestPeerRoom(inv,options)},invite);
  await Promise.all([owner.waitForFunction(()=>room.state==="ready",null,{timeout:18000}),guest.waitForFunction(()=>room.state==="ready",null,{timeout:18000})]);
  // Verify the mailbox is retired while the live local data channel is still
  // open, before sending any application payload. Poll only the local fixture.
  let retired=false;
  const retirementDeadline=Date.now()+3000;
  while(!retired&&Date.now()<retirementDeadline){
    if(closeCalls.includes("owner")){
      try{await provider.poll(ownerCapability);}catch{retired=true;break;}
    }
    await new Promise(r=>setTimeout(r,30));
  }
  assert.equal(retired,true,"established owner must retire its local signaling mailbox");
  if(workerFixture){
    for(const cap of [ownerCapability,guestCapability]){
      const result=await workerFixture.worker.dispatchFetch(workerFixture.origin+"/v1/signaling/poll",{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+cap.token},
        body:JSON.stringify({connectionId:cap.connectionId}),
      });
      assert.equal(result.status,403);
    }
  }
  assert.equal(await owner.evaluate(()=>room.state),"ready");
  assert.equal(await guest.evaluate(()=>room.state),"ready");
  console.log("PASS local mailbox retired before application payload, both peers ready");
  if (iceExperiment) {
    const expected = iceExperiment === "direct" ? "direct" : "relay";
    await Promise.all([owner, guest].map(page => page.waitForFunction(async kind =>
      (await room.getSelectedIcePath())?.kind === kind, expected, { timeout: 8_000 })));
    const paths = await Promise.all([owner, guest].map(page => page.evaluate(() => room.getSelectedIcePath())));
    assert.ok(paths.every(path => path?.kind === expected));
    if (iceExperiment === "direct") {
      assert.ok(paths.every(path => path.local === "host" && path.remote === "host"));
      const gathered = published.map(({type,sdp}) => ({
        type, kinds:[...new Set([...sdp.matchAll(/^a=candidate:.* typ (\w+)/gm)].map(match=>match[1]))].sort(),
      }));
      // The owner gathers before the guest starts, so verify an actual relay
      // candidate was offered before the direct path was chosen. Chromium may
      // finish the guest answer with only a host candidate after direct ICE
      // succeeds; requiring a second relay candidate is not a valid guarantee.
      assert.deepEqual(gathered.map(item=>item.type),["offer","answer"]);
      assert.ok(gathered[0].kinds.includes("host")&&gathered[0].kinds.includes("relay"));
      assert.ok(gathered[1].kinds.includes("host"));
      console.log("PASS direct selected despite relay offered; observed candidate types", gathered);
    } else {
      assert.equal(paths[1]?.local, "relay");
      assert.equal(paths[1]?.localRelayProtocol, "tls");
      assert.equal(paths[0]?.remote, "relay");
      if (iceExperiment === "relay-only") assert.ok(paths.every(path => path.local === "relay" && path.localRelayProtocol === "tls"));
    }
    console.log("PASS actual selected ICE path", iceExperiment, paths);
  }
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
  for (const value of turnFixture?.privateValues ?? []) assert.ok(!JSON.stringify(published).includes(value));
  if(workerFixture){
    for(const body of workerFixture.bodies){
      const data=JSON.parse(body);
      assert.ok(Object.keys(data).every(k=>["connectionId","description"].includes(k)));
      if(data.description)assert.deepEqual(Object.keys(data.description).sort(),["sdp","type"]);
    }
    for(const privateValue of [payloadA,payloadB,invite.invitation,invite.ticket,ownerCapability.token,guestCapability.token,workerFixture.operator,...(turnFixture?.privateValues ?? [])]) {
      assert.ok(!workerFixture.bodies.join("").includes(privateValue));
    }
  }
  await owner.evaluate(()=>room.close());
  await guest.waitForFunction(()=>room.state==="closed",null,{timeout:10000});
  assert.ok(closeCalls.includes("owner"));await assert.rejects(provider.poll(ownerCapability));
  console.log("PASS real local Chromium two-context RTC/WebCrypto, bidirectional messages, signaling-only SDP, owner closure"+(workerFixture?" through real local workerd/SQLite DO HTTP adapter":""));
} finally {
  try {
    await Promise.allSettled([ownerContext?.close(),guestContext?.close()]);
    await browser?.close();
  } finally {
    try {
      server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
      await workerFixture?.dispose();
    } finally { await turnFixture?.dispose(); }
  }
}
