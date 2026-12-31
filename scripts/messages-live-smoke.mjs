/** Real local Chromium UI + encrypted WebRTC + native local workerd.
 * Explicit fixture only. No real DNS, TLS, account, WAN, TURN or external fetch.
 * Playwright intercepts the synthetic HTTPS origin and dispatches into workerd. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { createSocket } from "node:dgram";
import { pathToFileURL } from "node:url";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";
const output = process.env.UAP_MESSAGES_OUTPUT;
if (!output || !isAbsolute(output))
  throw Error(
    "Set UAP_MESSAGES_OUTPUT to an isolated absolute fixture output directory.",
  );
const modulePath = process.env.PLAYWRIGHT_MODULE,
  executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (
  !modulePath ||
  !isAbsolute(modulePath) ||
  !executablePath ||
  !isAbsolute(executablePath) ||
  process.env.UAP_RTC_LOOPBACK !== "1"
)
  throw Error("Trusted absolute paths and isolated loopback opt-in required.");
const { chromium } = await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV = "test";
process.env.UAP_STORAGE = "memory";
delete process.env.UAP_LOCAL_AUTH_JSON;
const { app, acpManager, mcpManager } = await import("../dist/server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const local = "http://127.0.0.1:" + server.address().port;
let browser, fixture, stun;
let stunRequests = 0;
const contexts = [],
  posts = [],
  workerRequests = [],
  errors = [];
// A different context's already-authorized poll is independent of the
// rejected guest invitation. Keep the negative assertion strict: no guest
// request of any method, no non-poll traffic from any other context.
function assertNoBadInviteTraffic(requests, ownerContext, targetContext) {
  assert.notEqual(ownerContext,targetContext,"isolate owner and target");
  assert.ok(requests.every(({path,method,contextId}) =>
    contextId === ownerContext && method === "POST" && path === "/v1/signaling/poll"),
    "rejected invitation must not cause any request from the rejecting context or other unexpected traffic");
}
// Deterministic negative controls for the assertion itself, without keys or SDP.
const benignPoll={path:"/v1/signaling/poll",method:"POST",contextId:0};
assertNoBadInviteTraffic([],0,3);assertNoBadInviteTraffic([benignPoll],0,3);
for(const bad of [
  {...benignPoll,contextId:3}, {...benignPoll,contextId:1},
  {...benignPoll,path:"/v1/signaling/join"}, {...benignPoll,method:"GET"}
])assert.throws(()=>assertNoBadInviteTraffic([bad],0,3));
console.log("PASS malformed-invite assertion permits only independent owner POST polling, rejects target or unexpected method/path/context");
try {
  fixture = await createLocalWorkerFixture(local);
  // Disposable IPv4 loopback STUN binding fixture. Respond only to binding
  // requests from our local test socket, not external network addresses.
  stun=createSocket("udp4");
  stun.on("message", (msg, r) => {
    if (r.address!=="127.0.0.1" || msg.length<20 || msg.readUInt16BE(0)!==1 || msg.readUInt32BE(4)!==0x2112a442) return;
    stunRequests++;
    const b=Buffer.alloc(32); b.writeUInt16BE(0x0101,0);b.writeUInt16BE(12,2);msg.copy(b,4,4,20);
    b.writeUInt16BE(0x0020,20);b.writeUInt16BE(8,22);b[25]=1;
    b.writeUInt16BE(r.port^0x2112,26);b.writeUInt32BE((0x7f000001^0x2112a442)>>>0,28);stun.send(b,r.port,r.address);
  });
  await new Promise((resolve,reject)=>{stun.once("error",reject);stun.bind(0,"127.0.0.1",resolve)});
  const stunUrl="stun:127.0.0.1:"+stun.address().port;
  browser = await chromium.launch({
    headless: true,
    chromiumSandbox: process.env.UAP_ISOLATED_CHROMIUM !== "1",
    executablePath,
    args: [
      "--use-fake-device-for-media-stream",
      "--allow-loopback-in-peer-connection",
    ],
  });
  async function newPage(path, storageState) {
    const context = await browser.newContext({
      ...(storageState ? { storageState } : {}),
      permissions: ["microphone"],
      viewport: { width: 1600, height: 900 },
    });
    contexts.push(context);
    const contextId=contexts.length-1;
    context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
    if(process.env.UAP_GROUP_PATH_DIAGNOSTICS==="1")await context.addInitScript(()=>{
      if(window.__groupPathSafeDiagnostic)return;
      const Original=window.RTCPeerConnection;
      const nativeStats=Original.prototype.getStats;
      const records=[];
      const summarize=(r)=>{
        const transports=[...r.values()].filter(x=>x.type==="transport"&&typeof x.selectedCandidatePairId==="string");
        const ids=[...new Set(transports.map(x=>x.selectedCandidatePairId))];
        const pair=ids.length===1?r.get(ids[0]):undefined;
        return {selected:ids.length,pairState:pair?.state??null,
          local:pair?r.get(pair.localCandidateId)?.candidateType??null:null,
          remote:pair?r.get(pair.remoteCandidateId)?.candidateType??null:null};
      };
      window.RTCPeerConnection=class extends Original {
        constructor(config){
          super(config);
          if(records.length>=12)return;
          const record={peer:this,states:[],calls:[]};records.push(record);
          const observe=()=>{if(record.states.length<24)record.states.push([this.connectionState,this.iceConnectionState]);};
          observe();this.addEventListener("connectionstatechange",observe);this.addEventListener("iceconnectionstatechange",observe);
        }
        async getStats(...args){
          const record=records.find(x=>x.peer===this);
          const call={before:[this.connectionState,this.iceConnectionState]};
          if(record&&record.calls.length<16)record.calls.push(call);
          try{const report=await nativeStats.apply(this,args);
            call.after=[this.connectionState,this.iceConnectionState];call.selected=summarize(report);return report;
          }catch(e){call.error=e.name;throw e;}
        }
      };
      Object.defineProperty(window,"__groupPathSafeDiagnostic",{value:async()=>{
        const current=[];
        for(const record of records){
          let latest=null;
          try{latest=await Promise.race([nativeStats.call(record.peer).then(summarize),new Promise(r=>setTimeout(()=>r(null),1000))]);}catch{}
          current.push({states:record.states,calls:record.calls,latest});
        }
        return current;
      }});
    });
    // Real loopback connection, but controlled fault notification: the native
    // data channel remains established. This tests UI response to a browser
    // ICE/peer state event, not physical network failover.
    if(process.env.UAP_PAIR_OUTAGE_REGRESSION==="1")await context.addInitScript(()=>{
      if(window.__fixtureSetPairOutage)return;
      const Native=window.RTCPeerConnection;
      const peers=[];
      let forced=false;
      window.RTCPeerConnection=class extends Native{
        constructor(config){super(config);peers.push(this);}
        get connectionState(){return forced?"disconnected":super.connectionState;}
      };
      Object.defineProperty(window,"__fixtureSetPairOutage",{value:value=>{
        if(peers.length!==1)throw Error("Expected exactly one local fixture peer");
        forced=value;
        peers[0].dispatchEvent(new Event("connectionstatechange"));
      }});
    });
    const page = await context.newPage();
    await context.route("**/*", async (route) => {
      const req = route.request(),
        url = req.url();
      if (url.startsWith(local + "/")) {
        if (req.method() !== "GET" || url.startsWith(local + "/api/"))
          errors.push("Unexpected local request");
        return route.continue();
      }
      if (!url.startsWith(fixture.origin + "/v1/signaling/")) {
        errors.push("Unexpected destination");
        return route.abort();
      }
      const method = req.method();
      workerRequests.push({path:new URL(url).pathname,method,contextId});
      const headers = await req.allHeaders();
      assert.notEqual(headers.authorization, "Bearer " + fixture.operator, "master operator secret must never enter browser signaling");
      const body = req.postData();
      if (method === "POST") posts.push({ path: new URL(url).pathname, body, contextId });
      const resp = await fixture.worker.dispatchFetch(url, {
        method,
        headers,
        ...(body ? { body } : {}),
      });
      await route.fulfill({
        status: resp.status,
        headers: Object.fromEntries(resp.headers),
        body: Buffer.from(await resp.arrayBuffer()),
      });
    });
    await page.goto(local + path);
    const popup = context.waitForEvent("page");
    await page.locator("#messages-link").click();
    const chat = await popup;
    await chat.waitForURL(local + "/messages");
    await chat.locator("#create").waitFor();
    return chat;
  }
  const owner = await newPage("/"),
    guest = await newPage("/");
  const name = "Oyun Geliştirme Odası";
  console.log(
    "Chromium",
    browser.version(),
    "Node",
    process.version,
    "synthetic loopback fixture",
  );
  assert.equal(posts.length, 0);
  await owner.screenshot({ path: join(output, "messages-empty.png") });
  for (const p of [owner, guest]) p.setDefaultTimeout(15000);
  assert.ok(await owner.locator("#send").isDisabled());
  await owner.click("#create");
  await owner.fill("#label", name);
  await owner.fill("#origin", fixture.origin);
  assert.equal(await owner.inputValue("#ice-mode"),"host-only");
  await owner.selectOption("#ice-mode","direct-preferred");
  await owner.fill("#stun-url",stunUrl);
  await owner.fill("#token", await fixture.issueGrant());
  await owner.click("#start");
  await owner.locator("#code").waitFor({ state: "visible" });
  const raw = await owner.inputValue("#code");
  assert.ok(raw.length);
  await guest.click("#join");
  assert.equal(await guest.isVisible("#origin"), true, "first-time join asks for a separately selected signaling origin");
  await guest.fill("#origin", fixture.origin);
  await guest.fill("#guest-code", raw);
  await guest.locator("#remember-origin").focus();
  await guest.press("#remember-origin", "Space");
  await guest.click("#start");
  for (const p of [owner, guest]) {
    await p.waitForFunction(
      () => document.querySelector("#connection").textContent === "P2P bağlı",
      null,
      {
        timeout: 22000,
      },
    );
    assert.equal(await p.locator(".member").count(), 2);
    for (const field of ["#token", "#guest-code", "#code"])
      assert.equal(await p.inputValue(field), "");
  }
  assert.ok(stunRequests>0,"main pair explicitly selected STUN must produce a real loopback binding request");
  assert.equal(await owner.inputValue("#stun-url"),"");
  console.log("PASS main messaging opted-in local STUN actual binding; no WAN/TURN claim");
    assert.equal(await guest.evaluate(() => localStorage.getItem("uap.messaging.trusted-origin.v1")), fixture.origin);
  assert.equal(await owner.evaluate(() => localStorage.getItem("uap.messaging.trusted-origin.v1")), null,
    "trusted endpoint preference stays inside the joining device's browser profile");
  assert.deepEqual(await guest.evaluate(() => Object.keys(localStorage)), ["uap.messaging.trusted-origin.v1"],
    "only the signaling origin is persisted, never an invite or credential");
  console.log(
    "PASS dashboard -> two isolated messaging pages, owner invite and guest join, real WebRTC encrypted ready",
  );
  const messages = [
    "Bugün hangi bölümü test edelim?",
    "Önce geçiş animasyonlarını kontrol edelim.",
    "Klavye ile gezinmeyi de kontrol edeceğim.",
    "Tamam, ben de mobil görünümü incelerim.",
  ];
  for (const [index, text] of messages.entries()) {
    const [from, to] = index % 2 ? [guest, owner] : [owner, guest];
    await from.fill("#message", text);
    if (index % 2) await from.press("#message", "Enter");
    else await from.click("#send");
    await to.getByText(text, { exact: true }).first().waitFor();
  }
  await owner.locator(".pin-action").first().press("Enter");
  assert.equal(await owner.textContent("#pinned"), messages[0]);
  assert.equal(await guest.textContent("#pinned"), "");
  if(process.env.UAP_PAIR_OUTAGE_REGRESSION==="1"){
    await owner.fill("#message","outage-draft-fixture");
    await owner.waitForFunction(()=>document.querySelector("#status").textContent.includes("Doğrudan P2P yolu doğrulandı"));
    const requestCount=workerRequests.length;
    await owner.evaluate(()=>window.__fixtureSetPairOutage(true));
    await owner.waitForFunction(()=>document.querySelector("#connection").textContent.includes("toparlanma bekleniyor"));
    assert.equal(await owner.isDisabled("#send"),true);
    assert.equal(await owner.isDisabled("#message"),true);
    assert.equal(await owner.inputValue("#message"),"outage-draft-fixture");
    assert.equal(await owner.inputValue("#code"),"");
    assert.equal(await owner.textContent("#pinned"),messages[0]);
    assert.ok(!(await owner.textContent("#status")).includes("Doğrudan P2P yolu doğrulandı"));
    await owner.evaluate(()=>window.__fixtureSetPairOutage(false));
    await owner.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı");
    await owner.waitForFunction(()=>document.querySelector("#status").textContent.includes("Doğrudan P2P yolu doğrulandı"));
    assert.equal(await owner.isDisabled("#send"),false);
    assert.equal(await owner.inputValue("#message"),"outage-draft-fixture");
    assert.equal(workerRequests.length,requestCount,"No new signaling during synthetic transport state transition");
    await owner.fill("#message","");
    console.log("PASS controlled synthetic outage event on real local WebRTC: misleading ready/path removed, send disabled, draft retained, recovered fresh path without new signaling");
  }
  await owner.selectOption("#theme", "dark");
  await owner.screenshot({ path: join(output, "messages-dark.png") });
  await owner.fill("#message", "theme-draft-fixture");
  const p2pBeforeTheme = await owner.textContent("#connection"), requestsBeforeTheme = workerRequests.length;
  await owner.selectOption("#theme", "light");
  assert.equal(await owner.inputValue("#message"), "theme-draft-fixture");
  assert.equal(await owner.textContent("#connection"), p2pBeforeTheme);
  assert.equal(workerRequests.length, requestsBeforeTheme, "Appearance changes do not touch P2P/signaling");
  await owner.fill("#message", "");
  await owner.screenshot({ path: join(output, "messages-light.png") });
  await guest.fill("#message", "<img src=x> Sadece metin");
  await guest.click("#send");
  await owner.getByText("<img src=x> Sadece metin", { exact: true }).waitFor();
  assert.equal(await owner.locator("#log img").count(), 0);
  await owner.click("#preview");
  const png = await guest.locator(".chat-head").screenshot();
  await owner.setInputFiles("#file", {
    name: "private-preview.png",
    mimeType: "image/png",
    buffer: png,
  });
  await owner.locator("#image").waitFor({ state: "visible" });
  await owner.screenshot({ path: join(output, "messages-preview.png") });
  await owner.setInputFiles("#file", {
    name: "local-notes.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"title":"secret-preview-only"}'),
  });
  await owner.getByText(/secret-preview-only/).waitFor();
  assert.ok(!(await guest.textContent("body")).includes("secret-preview-only"));
  await owner.keyboard.press("Escape");
  await owner.waitForFunction(
    () => !document.querySelector("#file").files.length,
  );
  assert.equal(await owner.textContent("#snippet"), "");
  console.log(
    "PASS local PNG and JSON previews, Escape removed file and contents",
  );
  for (const width of [320, 390, 768, 1024, 1280, 1600]) {
    await owner.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    assert.equal(
      await owner.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    if (width === 390)
      await owner.screenshot({
        path: join(output, "messages-mobile.png"),
        fullPage: true,
      });
    if (width === 1600)
      assert.equal(await owner.locator('#rail a[aria-current="page"]').evaluate((el) => {
        const range = document.createRange(); range.selectNodeContents(el.lastChild);
        return range.getClientRects().length;
      }), 1, "the desktop sidebar label stays on one line at 1600 px");
  }
  console.log("PASS responsive layouts 320, 390, 768, 1024, 1280, 1600");
  const trustedState = await guest.context().storageState();
  const preferencePage = await newPage("/", trustedState);
  await preferencePage.locator("#origin-settings").focus();
  await preferencePage.press("#origin-settings", "Enter");
  assert.equal(await preferencePage.inputValue("#origin-preference-value"), fixture.origin);
  await preferencePage.fill("#origin-preference-value", "https://edited-fixture.invalid");
  await preferencePage.locator("#origin-preference-confirm").focus();
  await preferencePage.press("#origin-preference-confirm", "Space");
  await preferencePage.locator("#origin-preference-form button[type=submit]").focus();
  await preferencePage.press("#origin-preference-form button[type=submit]", "Enter");
  assert.equal(await preferencePage.evaluate(() => localStorage.getItem("uap.messaging.trusted-origin.v1")), "https://edited-fixture.invalid");
  await preferencePage.reload();
  assert.match(await preferencePage.getAttribute("#origin-settings", "title"), /edited-fixture\.invalid/);
  await preferencePage.locator("#origin-settings").focus();
  await preferencePage.press("#origin-settings", "Enter");
  await preferencePage.locator("#origin-clear").focus();
  await preferencePage.press("#origin-clear", "Enter");
  assert.equal(await preferencePage.evaluate(() => localStorage.getItem("uap.messaging.trusted-origin.v1")), null);
  await preferencePage.reload();
  await preferencePage.locator("#join").focus();
  await preferencePage.press("#join", "Enter");
  assert.equal(await preferencePage.isVisible("#origin"), true, "clearing the preference returns new joins to explicit origin entry");
  await preferencePage.click("#cancel");
  await preferencePage.evaluate((origin) => localStorage.setItem("uap.messaging.trusted-origin.v1", origin), fixture.origin);
  await preferencePage.reload();
  const sameContextTab = await preferencePage.context().newPage();
  await sameContextTab.goto(local + "/messages");
  await sameContextTab.click("#join");
  assert.equal(await sameContextTab.isVisible("#origin"), false, "same-context tab uses the explicitly saved origin");
  await sameContextTab.fill("#guest-code", "{\"origin\":\"stale-before-edit\"}");
  const postsBeforeCrossTabChange = posts.length;
  await preferencePage.click("#origin-settings");
  await preferencePage.fill("#origin-preference-value", "https://edited-fixture.invalid");
  await preferencePage.check("#origin-preference-confirm");
  await preferencePage.click('#origin-preference-form button[type="submit"]');
  await sameContextTab.locator("#origin-change-notice").waitFor({ state: "visible" });
  assert.equal(await sameContextTab.inputValue("#guest-code"), "", "a same-context origin edit clears the open invite");
  assert.equal(await sameContextTab.isVisible("#origin"), false, "an explicit new preference is shown after the edit");
  assert.match(await sameContextTab.textContent("#selected-origin"), /edited-fixture\.invalid/);
  assert.equal(posts.length, postsBeforeCrossTabChange, "editing preference in another tab sends no stale invite");
  await sameContextTab.fill("#guest-code", "{\"origin\":\"stale-before-clear\"}");
  await preferencePage.click("#origin-settings");
  await preferencePage.click("#origin-clear");
  await sameContextTab.waitForFunction(() => document.querySelector("#origin").hidden === false);
  assert.equal(await sameContextTab.inputValue("#guest-code"), "", "a same-context clear discards the open invite");
  assert.equal(await sameContextTab.isVisible("#selected-origin"), false);
  assert.equal(await sameContextTab.inputValue("#origin"), "", "clear removes the stale endpoint from the open form");
  assert.match(await sameContextTab.textContent("#origin-change-notice"), /davet kodu.*temizlendi/i);
  assert.equal(posts.length, postsBeforeCrossTabChange, "clearing preference in another tab sends no stale invite");
  console.log("PASS same-browser-context tab edit and clear reset an open connection form and its private inputs without signaling the stale origin");
  await preferencePage.evaluate(() => Object.defineProperty(window, "localStorage", {
    configurable: true, get() { throw new DOMException("Storage disabled", "SecurityError"); },
  }));
  const requestCountWithoutStorage = posts.length;
  await preferencePage.click("#join");
  await preferencePage.fill("#origin", fixture.origin);
  await preferencePage.locator("#remember-origin").focus();
  await preferencePage.press("#remember-origin", "Space");
  await preferencePage.fill("#guest-code", "{}");
  await preferencePage.click("#start");
  await preferencePage.getByText(/Adres saklanamadı/).waitFor();
  assert.equal(posts.length, requestCountWithoutStorage, "storage denial still permits one-time entry without a network request for malformed invite");
  console.log("PASS trusted-origin review, edit and clear persist on one device and are keyboard operable; storage denial remains one-time and clear");
  const guest2 = await newPage("/", trustedState);
  await guest2.click("#join");
  assert.equal(await guest2.isVisible("#origin"), false, "a saved trusted address removes the origin field from later joins");
  assert.match(await guest2.textContent("#selected-origin"), new RegExp(fixture.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await guest2.click("#cancel");
  await owner.fill("#message", "only-draft-one");
  await owner.click("#create");
  await owner.fill("#label", "Araştırma");
  await owner.fill("#origin", fixture.origin);
  await owner.fill("#token", await fixture.issueGrant());
  await owner.click("#start");
  await owner.locator("#code").waitFor({ state: "visible" });
  const raw2 = await owner.inputValue("#code");
  assert.ok(raw !== raw2);
  await guest2.click("#join");
  const expectedInvite = JSON.parse(raw2);
  const unrelatedOriginInvite = JSON.stringify({ ...expectedInvite, origin: "https://unknown.invalid" });
  const requestCountBeforeBadInvite = workerRequests.length, errorsBeforeBadInvite = errors.length;
  const targetContext=contexts.indexOf(guest2.context()), ownerContext=contexts.indexOf(owner.context());
  await guest2.fill("#guest-code", unrelatedOriginInvite);
  await guest2.click("#start");
  await guest2.getByText(/eşleşmiyor/).waitFor();
  assert.equal(await guest2.inputValue("#guest-code"), "");
  const intervening=workerRequests.slice(requestCountBeforeBadInvite);
  assertNoBadInviteTraffic(intervening,ownerContext,targetContext);
  assert.equal(errors.length,errorsBeforeBadInvite,"rejected invitation cannot select a different destination");
  if(intervening.length)console.log(JSON.stringify({independentOwnerPolls:intervening.length,rejectingGuestRequests:0}));
  assert.ok(await guest2.locator("#send").isDisabled());
  guest2.once("dialog", (dialog) => dialog.accept());
  await guest2.click("#leave");
  await guest2.click("#join");
  await guest2.fill("#guest-code", raw2);
  await guest2.click("#start");
  for (const p of [owner, guest2])
    await p.waitForFunction(
      () => document.querySelector("#connection").textContent === "P2P bağlı",
      null,
      {
        timeout: 22000,
      },
    );
  assert.equal(await owner.inputValue("#message"), "");
  assert.equal(await owner.textContent("#pinned"), "");
  await guest.fill("#message", "first-room-unread");
  await guest.press("#message", "Enter");
  await owner.locator(".unread").waitFor();
  await owner.fill("#message", "second-room-only");
  await owner.press("#message", "Enter");
  await guest2.getByText("second-room-only", { exact: true }).waitFor();
  assert.ok(!(await guest.textContent("#log")).includes("second-room-only"));
  assert.ok(!(await owner.textContent("#log")).includes("first-room-unread"));
  await owner.click("#filter");
  assert.equal(await owner.getAttribute("#filter", "aria-pressed"), "true");
  await owner.fill("#search", "Oyun");
  assert.equal(await owner.locator(".room").count(), 1);
  await owner.locator(".room").press("Enter");
  assert.equal(await owner.inputValue("#message"), "only-draft-one");
  assert.equal(await owner.textContent("#pinned"), messages[0]);
  assert.ok((await owner.textContent("#log")).includes("first-room-unread"));
  await owner.click("#mine");
  assert.equal(await owner.locator(".room").count(), 2);
  await owner.screenshot({ path: join(output, "messages-pairs.png") });
  await owner.locator(".room").last().click();
  owner.once("dialog", (dialog) => dialog.accept());
  await owner.click("#leave");
  await guest2.waitForFunction(
    () => document.querySelector("#connection").textContent === "Oda kapandı",
  );
  assert.equal(await owner.locator(".room").count(), 1);
  assert.ok(!(await owner.textContent("#log")).includes("second-room-only"));
  console.log(
    "PASS origin mismatch rejected, two independent WebRTC rooms, private transcripts, drafts, unread, filter, pins, independent close",
  );
  assert.deepEqual(errors, []);
  const descriptions = posts
    .filter((p) => p.path.endsWith("/publish"))
    .map((p) => JSON.parse(p.body).description);
  assert.equal(descriptions.length, 4);
  for (const d of descriptions) {
    const ips = [
      ...d.sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) /gm),
    ].map((m) => m[1]);
    const privateIPv4 = (value) => {
      const octets = value.split(".").map(Number);
      if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
      return octets[0] === 10 ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 192 && octets[1] === 168);
    };
    assert.ok(
      ips.length &&
        ips.every(
          (ip) =>
            ip === "127.0.0.1" ||
            ip === "::1" ||
            privateIPv4(ip) ||
            /^[a-f0-9-]+\.local$/i.test(ip),
        ),
      JSON.stringify(ips),
    );
  }
  const wire = JSON.stringify(posts);
  for (const value of [
    ...messages,
    "Sadece metin",
    "secret-preview-only",
    "private-preview.png",
    "first-room-unread",
    "only-draft-one",
    "second-room-only",
    JSON.parse(raw2).invite.invitation,
    fixture.operator,
    ...fixture.issuedGrants,
    stunUrl,
    JSON.parse(raw).invite.invitation,
    name,
  ])
    assert.ok(!wire.includes(value));
  console.log(
    "PASS bidirectional text, literal markup, local pin, no message, operator secret, local title or invitation secret in signaling POST bodies",
  );
  owner.once("dialog", (dialog) => dialog.accept());
  await owner.click("#leave");
  await guest.waitForFunction(
    () => document.querySelector("#connection").textContent === "Oda kapandı",
  );
  for (const p of [owner, guest])
    assert.equal(await p.locator(".bubble").count(), 0);
  assert.deepEqual(errors, []);
  assert.equal(await owner.textContent("#pinned"), "");
  assert.equal(await owner.inputValue("#message"), "");
  console.log("PASS close cleared both transcripts, pin and draft");
  // The pair outage validation can run independently of the group/trio
  // suites; default full smoke remains unchanged.
  if(process.env.UAP_PAIR_OUTAGE_ONLY==="1"){
    assert.equal(process.env.UAP_PAIR_OUTAGE_REGRESSION,"1","Pair-only mode requires explicit outage regression");
    console.log("PASS focused pair lifecycle smoke complete");
  }else{
  const popup = owner.context().waitForEvent("page");
  await owner.focus("#group-link");
  await owner.keyboard.press("Enter");
  const group = await popup;
  group.setDefaultTimeout(20000);
  await group.waitForURL(local + "/messages-group");
  const guests = [guest, await newPage("/")];
  for (const [i, p] of guests.entries()) {
    await group.click("#create");
    if (!i) {
      await group.fill("#origin", fixture.origin);
      await group.fill("#label", "Oyun Geliştirme Odası");
    }
    await group.fill("#token", await fixture.issueGrant());
    await group.click("#start");
    await group.waitForSelector("#code");
    const code = await group.inputValue("#code");
    await group.keyboard.press("Escape");
    await p.click("#join");
    if (await p.isVisible("#label")) await p.fill("#label", "Oyun");
    if (await p.isVisible("#origin")) await p.fill("#origin", fixture.origin);
    await p.fill("#guest-code", code);
    await p.click("#start");
    await group.waitForSelector("#select-misafir-" + (i + 1) + ":enabled");
    try {
      await group.waitForFunction(count => [...document.querySelectorAll("small")].filter(
        element => element.textContent === "Şifreli hazır · Doğrudan P2P").length === count, i + 1);
    } catch(error) {
      const diagnosis=await group.evaluate(async()=>({rows:[...document.querySelectorAll("small")].map(e=>e.textContent),
        total:document.querySelector("#total")?.textContent,connection:document.querySelector("#connection")?.textContent,
        checked:[...document.querySelectorAll('input[id^="select-misafir-"]')].map(e=>({disabled:e.disabled,checked:e.checked})),
        peers:window.__groupPathSafeDiagnostic?await window.__groupPathSafeDiagnostic():[]}));
      const guestDiagnostic=await p.evaluate(async()=>({connection:document.querySelector("#connection")?.textContent,
        peers:window.__groupPathSafeDiagnostic?await window.__groupPathSafeDiagnostic():[]}));
      console.log(JSON.stringify({groupPathFailure:true,member:i+1,diagnosis,guestDiagnostic}));
      throw error;
    }
    assert.equal((await group.getAttribute("#connection", "class")).includes("online"), true,
      "a ready group connection uses the green online status indicator");
    await p.waitForSelector("#message:enabled");
    await p.fill(
      "#message",
      i ? "Yeni bölümü test edebilirim." : "Harita tasarımı hazır.",
    );
    await p.press("#message", "Enter");
    await group.waitForSelector(".bubble:nth-child(2)");
  }
  await group
    .getByText("Yeni bölümü test edebilirim.", { exact: true })
    .waitFor();
  assert.equal(await group.textContent("#total"), "3 katılımcı");
  assert.ok(await group.isDisabled("#send"));
  await group.press("#select-misafir-1", "Space");
  const secret = "Haritayı birlikte inceleyelim.";
  await group.fill("#message", secret);
  group.once("dialog", (d) => d.dismiss());
  await group.click("#select-misafir-2");
  assert.ok(!(await group.isChecked("#select-misafir-2")));
  await group.press("#message", "Enter");
  await guest.getByText(secret, { exact: true }).waitFor();
  assert.ok(await group.isDisabled("#message"));
  await group.check("#select-misafir-1");
  await group.check("#select-misafir-2");
  for (const theme of ["dark", "light"]) {
    await group.selectOption("#theme", theme);
    await group.screenshot({ path: join(output, "group-" + theme + ".png") });
  }
  await group.setViewportSize({ width: 360, height: 800 });
  assert.ok(
    await group.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await group.screenshot({
    path: join(output, "group-mobile.png"),
    fullPage: true,
  });
  const shared = "Test planını birlikte gözden geçirelim.";
  await group.fill("#message", shared);
  await group.click("#send");
  for (const p of guests) await p.getByText(shared, { exact: true }).waitFor();
  assert.ok(!(await guests[1].textContent("#log")).includes(secret));
  assert.ok(
    !(await guests[1].textContent("#log")).includes("Harita tasarımı hazır."),
  );
  assert.ok(
    !(await guest.textContent("#log")).includes("Yeni bölümü test edebilirim."),
  );
  assert.ok(
    !JSON.stringify(posts).includes(secret) &&
      !JSON.stringify(posts).includes(shared),
  );
  console.log(
    "PASS 3 contexts, group via keyboard, private recipient, draft guard, explicit fanout, no relay, narrow and themes",
  );
  await group.check("#select-misafir-1");
  await group.fill("#message", "Geçici taslak");
  group.once("dialog", (d) => d.accept());
  await group.click("#remove-misafir-1");
  await guest.waitForFunction(
    () => document.querySelector("#connection").textContent === "Oda kapandı",
  );
  assert.equal(await group.inputValue("#message"), "");
  assert.ok(!(await group.textContent("#log")).includes(secret));
  assert.equal(await group.textContent("#total"), "2 katılımcı");
  group.once("dialog", (d) => d.accept());
  await group.click("#leave");
  await guests[1].waitForFunction(
    () => document.querySelector("#connection").textContent === "Oda kapandı",
  );
  assert.equal(await group.locator(".bubble").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS revoke cleared draft and private history, owner close disconnected remaining guest",
  );
  // Two independent suites would together exceed the default 8 provisions/minute.
  // Both use the unmodified Worker budget. All old rooms have been closed.
  await fixture.dispose();
  fixture = await createLocalWorkerFixture(local);
  await (await import("./trio-smoke.mjs")).trioSmoke({pages:[owner,...guests],fixture,posts,output});
  assert.deepEqual(errors,[]);
  }
} finally {
  await Promise.allSettled(contexts.map((c) => c.close()));
  await browser?.close();
  if (stun) await new Promise(resolve=>stun.close(resolve));
  await fixture?.dispose();
  await Promise.allSettled([acpManager.stopAll(), mcpManager.stopAll()]);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
