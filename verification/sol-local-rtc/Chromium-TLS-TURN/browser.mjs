import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { isAbsolute, resolve } from "node:path";
const root = resolve(process.env.UAP_RTC_ROOT, "dist", "collaboration");
const sdkModule = name => import(pathToFileURL(resolve(root, name)).href);
const { InMemorySignalingProvider } = await sdkModule("signaling.js");
const { relayOnlyRtcConfig } = await sdkModule("peer-ice-config.js");
const rtc = relayOnlyRtcConfig([{ url: process.env.UAP_TURN_URL, username: process.env.UAP_TURN_USER,
  credential: process.env.UAP_TURN_SECRET, expiresAt: Date.now() + 60_000 }]);

const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (executablePath && !isAbsolute(executablePath)) throw new Error("CHROMIUM_EXECUTABLE_PATH must be absolute.");
const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath || !isAbsolute(modulePath)) throw new Error("Set PLAYWRIGHT_MODULE to a trusted, installed Playwright module's absolute path.");
const { chromium } = await import(pathToFileURL(modulePath).href);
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
const workerFixture = process.env.UAP_LOCAL_WORKER === "1"
  ? await (await import(pathToFileURL(resolve(process.env.UAP_RTC_ROOT, "scripts/cloudflare-local-runtime-smoke.mjs")).href)).createLocalWorkerFixture()
  : null;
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
  browser=await chromium.launch({
    headless:true, chromiumSandbox:process.env.UAP_TURN_FIXTURE_NO_SANDBOX !== "1", executablePath:executablePath || undefined,
    env:{PATH:process.env.PATH, HOME:process.env.UAP_TURN_PROFILE},
    args:[]
  });
  const contextOptions = {};
  ownerContext=await browser.newContext(contextOptions);
  guestContext=await browser.newContext(contextOptions);
  const owner=await ownerContext.newPage(),guest=await guestContext.newPage();
  for(const page of [owner,guest]) {
    await page.exposeFunction("localSignal",(method,...args)=>signal(page===guest,method,...args));
    await page.goto(`http://127.0.0.1:${addr.port}/`);
    await page.evaluate(async rtcConfig=>{
      globalThis.sdk=await import("/lib/peer-browser-room.js");
      globalThis.received=[];
      const call=(method)=>(...args)=>globalThis.localSignal(method,...args);
      globalThis.options={signaling:{create:call("create"),join:call("join"),publish:call("publish"),poll:call("poll"),close:call("close")},
        rtcConfig,timeoutMs:15000,pollIntervalMs:100,disconnectGraceMs:2000,
        onMessage:m=>globalThis.received.push(m)};
    },rtc);
  }
  const invite=await owner.evaluate(async()=>{globalThis.room=await sdk.createBrowserOwnerPeerRoom(options);return room.invite});
  await guest.evaluate(async inv=>{globalThis.room=await sdk.joinBrowserGuestPeerRoom(inv,options)},invite);
  await Promise.all([owner.waitForFunction(()=>room.state==="ready",null,{timeout:18000}),guest.waitForFunction(()=>room.state==="ready",null,{timeout:18000})]);
  const payloadA="UAP local browser private message A",payloadB="UAP local browser private message B";
  await owner.evaluate(async text=>room.send(text),payloadA);
  await guest.evaluate(async text=>room.send(text),payloadB);
  await Promise.all([owner.waitForFunction(()=>received.length===1,null,{timeout:10000}),guest.waitForFunction(()=>received.length===1,null,{timeout:10000})]);
  assert.deepEqual(await owner.evaluate(()=>received),[{text:payloadB,sender:"guest"}]);
  assert.deepEqual(await guest.evaluate(()=>received),[{text:payloadA,sender:"owner"}]);
  assert.deepEqual(published.map(d=>d.type),["offer","answer"]);
  for (const {sdp} of published) {
    const candidates = [...sdp.matchAll(/^a=candidate:.* typ (\w+)/gm)];
    assert.ok(candidates.length && candidates.every(([,kind]) => kind === "relay"));
  }
  assert.ok(!JSON.stringify(published).includes(payloadA) && !JSON.stringify(published).includes(payloadB) && !JSON.stringify(published).includes(invite.invitation));
  if(workerFixture) for(const privateValue of [payloadA,payloadB,invite.invitation,workerFixture.operator]) assert.ok(!workerFixture.bodies.join("").includes(privateValue));
  await owner.evaluate(()=>room.close());
  await guest.waitForFunction(()=>room.state==="closed",null,{timeout:10000});
  assert.ok(closeCalls.length>0);await assert.rejects(provider.poll(ownerCapability));
  console.log("PASS real local Chromium two-context TLS TURN (relay-only) and RTC/WebCrypto, bidirectional messages, signaling-only SDP, owner closure"+(workerFixture?" through real local workerd/SQLite DO HTTP adapter":""));
} finally {
  await Promise.allSettled([ownerContext?.close(),guestContext?.close()]);
  await browser?.close();
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await workerFixture?.dispose();
}
