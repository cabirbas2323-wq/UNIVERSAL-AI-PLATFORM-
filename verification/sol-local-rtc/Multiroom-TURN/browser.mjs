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
const ownerCapabilities = [];
let browser;
const contexts = [];
async function signal(asGuest,method,...args) {
  const selected=asGuest?guestProvider:provider;
  switch(method) {
    case "create": { if(asGuest)throw new Error("Guest cannot provision"); const result=await selected.create();ownerCapabilities.push(result.owner);return result; }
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
  browser=await chromium.launch({
    headless:true, chromiumSandbox:process.env.UAP_TURN_FIXTURE_NO_SANDBOX !== "1", executablePath:executablePath || undefined,
    env:{PATH:process.env.PATH, HOME:process.env.UAP_TURN_PROFILE}
  });
  async function newPeer(asGuest) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await page.exposeFunction("localSignal",(method,...args)=>signal(asGuest,method,...args));
    await page.goto(`http://127.0.0.1:${addr.port}/`);
    await page.evaluate(async rtcConfig=>{
      globalThis.sdk=await import("/lib/peer-browser-room.js");
      globalThis.received=[];
      const call=(method)=>(...args)=>globalThis.localSignal(method,...args);
      globalThis.options={signaling:{create:call("create"),join:call("join"),publish:call("publish"),poll:call("poll"),close:call("close")},
        rtcConfig,timeoutMs:15000,pollIntervalMs:100,disconnectGraceMs:2000,
        onMessage:m=>globalThis.received.push(m)};
    },rtc);
    return page;
  }
  async function openRoom() {
    const owner = await newPeer(false);
    const guest = await newPeer(true);
    const invite = await owner.evaluate(async () => {
      globalThis.room = await sdk.createBrowserOwnerPeerRoom(options);
      return room.invite;
    });
    await guest.evaluate(async value => { globalThis.room = await sdk.joinBrowserGuestPeerRoom(value, options); }, invite);
    for (const page of [owner, guest]) await page.waitForFunction(() => room.state === "ready");
    return { owner, guest, invite };
  }
  const first = await openRoom();
  const second = await openRoom();
  assert.notEqual(first.invite.connectionId, second.invite.connectionId);
  // A consumed ticket and a valid capability paired with another room ID must both fail.
  const { connectionId, ticket } = first.invite;
  await assert.rejects(guestProvider.join({ connectionId, ticket }));
  await assert.rejects(provider.poll({ ...ownerCapabilities[0], connectionId: second.invite.connectionId }));
  const send = (page, value) => page.evaluate(text => room.send(text), value);
  const read = page => page.evaluate(() => received);
  const payloads = ["fixture-a-out", "fixture-a-in", "fixture-b-out", "fixture-b-in", "fixture-b-after-close"];
  await Promise.all([
    send(first.owner, payloads[0]), send(first.guest, payloads[1]),
    send(second.owner, payloads[2]), send(second.guest, payloads[3]),
  ]);
  const pages = [first.owner, first.guest, second.owner, second.guest];
  await Promise.all(pages.map(page => page.waitForFunction(() => received.length === 1)));
  assert.deepEqual((await Promise.all(pages.map(read))).map(messages => messages.map(message => message.text)),
    [[payloads[1]], [payloads[0]], [payloads[3]], [payloads[2]]]);
  assert.equal(published.length, 4);
  for (const {sdp} of published) {
    const candidates = [...sdp.matchAll(/^a=candidate:.* typ (\w+)/gm)];
    assert.ok(candidates.length && candidates.every(([,kind]) => kind === "relay"));
  }
  const privateValues = [...payloads, first.invite.invitation, second.invite.invitation];
  assert.ok(privateValues.every(value => !JSON.stringify(published).includes(value)));
  if (workerFixture) for (const value of [...privateValues, workerFixture.operator]) {
    assert.ok(!workerFixture.bodies.join("").includes(value));
  }
  await first.owner.evaluate(() => room.close());
  await first.guest.waitForFunction(() => room.state === "closed");
  assert.ok(closeCalls.length > 0);
  await assert.rejects(provider.poll(ownerCapabilities[0]));
  await send(second.owner, payloads[4]);
  await second.guest.waitForFunction(() => received.length === 2);
  assert.deepEqual((await read(second.guest)).map(message => message.text), [payloads[2], payloads[4]]);
  assert.equal((await read(first.guest)).length, 1);
  console.log("PASS Chromium TLS TURN: two concurrent rooms, four contexts, cross-room isolation, consumed invitation rejected, owner closure scoped to one room" +
    (workerFixture ? " with real local workerd/SQLite DO" : " with local in-memory signaling"));
} finally {
  await Promise.allSettled(contexts.map(context => context.close()));
  await browser?.close();
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await workerFixture?.dispose();
}
