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
const provider = new InMemorySignalingProvider();
const published = [];
const closeCalls = [];
let ownerCapability;
let browser;
let ownerContext, guestContext;
async function signal(method,...args) {
  switch(method) {
    case "create": { const result=await provider.create();ownerCapability=result.owner;return result; }
    case "join": return provider.join(args[0]);
    case "publish": published.push(args[1]);return provider.publish(args[0],args[1]);
    case "poll": return provider.poll(args[0]);
    case "close": closeCalls.push(true);return provider.close(args[0]);
    default: throw new Error("Unknown signaling route.");
  }
}
try {
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  const addr=server.address();assert.ok(addr && typeof addr !== "string");
  browser=await chromium.launch({headless:true,chromiumSandbox:true});
  ownerContext=await browser.newContext();guestContext=await browser.newContext();
  const owner=await ownerContext.newPage(),guest=await guestContext.newPage();
  for(const page of [owner,guest]) {
    await page.exposeFunction("localSignal",signal);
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
  const payloadA="UAP local browser private message A",payloadB="UAP local browser private message B";
  await owner.evaluate(async text=>room.send(text),payloadA);
  await guest.evaluate(async text=>room.send(text),payloadB);
  await Promise.all([owner.waitForFunction(()=>received.length===1,null,{timeout:10000}),guest.waitForFunction(()=>received.length===1,null,{timeout:10000})]);
  assert.deepEqual(await owner.evaluate(()=>received),[{text:payloadB,sender:"guest"}]);
  assert.deepEqual(await guest.evaluate(()=>received),[{text:payloadA,sender:"owner"}]);
  assert.deepEqual(published.map(d=>d.type),["offer","answer"]);
  assert.ok(!JSON.stringify(published).includes(payloadA) && !JSON.stringify(published).includes(payloadB) && !JSON.stringify(published).includes(invite.invitation));
  await owner.evaluate(()=>room.close());
  await guest.waitForFunction(()=>room.state==="closed",null,{timeout:10000});
  assert.ok(closeCalls.length>0);await assert.rejects(provider.poll(ownerCapability));
  console.log("PASS real local Chromium two-context RTC/WebCrypto, bidirectional messages, signaling-only SDP, owner closure");
} finally {
  await Promise.allSettled([ownerContext?.close(),guestContext?.close()]);
  await browser?.close();
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
