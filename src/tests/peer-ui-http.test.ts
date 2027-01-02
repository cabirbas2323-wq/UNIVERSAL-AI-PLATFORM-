import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validDistinctCreateGrants } from "../collaboration/http-signaling-protocol.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const modules = [
  "peer-room-controller.js", "peer-browser-room.js", "peer-browser-session.js", "peer-webcrypto.js",
  "peer-negotiation.js", "peer-sdp.js", "http-signaling.js", "http-signaling-protocol.js",
  "peer-sdk.js", "peer-ice-config.js", "peer-ice-path.js", "peer-owner-group.js",
];
const modulePaths = new Set(modules.map(name => "/peer-sdk/" + name));
const experimentalModules = ["peer-file-share-contract.js", "peer-file-wire-contract.js", "peer-file-sender.js", "experimental-file-receiver-v4.js"];
const allModules = [...modules, ...experimentalModules];
// The ordinary CI runs tests before build; compile the dependency closure using
// the same project command if no dist exists, without downloading anything.
if (!allModules.every(name => existsSync(fileURLToPath(new URL("../../dist/collaboration/" + name, import.meta.url)))) ||
  !existsSync(fileURLToPath(new URL("../../dist/server.js", import.meta.url)))) {
  const compile = spawnSync(process.execPath, [fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url))],
    { cwd: root, encoding: "utf8", timeout: 60_000 });
  assert.equal(compile.status, 0, compile.stderr || compile.stdout || "SDK compile failed");
}
process.env.NODE_ENV = "test";
delete process.env.UAP_LOCAL_AUTH_JSON;
const source = await import("../server.js");
const compiled = await import(new URL("../../dist/server.js", import.meta.url).href);

async function withServer(runtime: typeof source, run: (url: string, port: number) => Promise<void>) {
  const server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local address");
  try { await run("http://127.0.0.1:" + address.port, address.port); }
  finally {
    await runtime.mcpManager.stopAll();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
function rawStatus(port: number, path: string, headers: Record<string,string> = {}): Promise<number> {
  return new Promise((resolve,reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, res => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject); req.end();
  });
}
function checkHeaders(res: Response, type: RegExp) {
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", type);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(res.headers.get("access-control-allow-origin"), null);
}
test("source and compiled server serve only the exact browser SDK allowlist with isolated CSP", async () => {
  for (const runtime of [source, compiled as typeof source]) await withServer(runtime, async (base, port) => {
    const page = await fetch(base + "/peer-room");
    checkHeaders(page, /text\/html/);
    const csp = page.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /connect-src 'self' https:/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    const html = await page.text();
    assert.match(html, /<script type="module" src="\/peer-room-ui.js"><\/script>/);
    assert.match(html, /<input id="provision" type="password"/);
    assert.doesNotMatch(html, /<script>|<script[^>]*src="https:|<input[^>]*id="provision"[^>]*name=/);
    checkHeaders(await fetch(base + "/peer-room.css"), /text\/css/);
    checkHeaders(await fetch(base + "/peer-room-ui.js"), /javascript/);
    const devicePage=await fetch(base+"/device-setup");checkHeaders(devicePage,/text\/html/);
    assert.equal(devicePage.headers.get("content-security-policy"),csp);
    const deviceHtml=await devicePage.text();
    assert.match(deviceHtml,/script type="module" src="\/device-setup.js"/);
    assert.match(deviceHtml,/input id="short-grant" type="password" readonly/);
    assert.doesNotMatch(deviceHtml,/SIGNALING_OPERATOR_TOKEN|<script>|src="https:/);
    checkHeaders(await fetch(base+"/device-setup.css"),/text\/css/);
    checkHeaders(await fetch(base+"/device-setup.js"),/javascript/);
    for(const name of ["device-proof-vault.js","device-provisioning-proof.js","device-grant-client.js"])checkHeaders(await fetch(base+"/peer-sdk/"+name),/javascript/);
    assert.equal(await rawStatus(port,"/device-setup?token=ignored"),404);

    for (const name of allModules) checkHeaders(await fetch(base + "/peer-sdk/" + name), /javascript/);
    const groupPage=await fetch(base+"/peer-group");
    checkHeaders(groupPage,/text\/html/);
    assert.equal(groupPage.headers.get("content-security-policy"),csp);
    const groupHtml=await groupPage.text();
    assert.match(groupHtml,/<script type="module" src="\/peer-group-ui.js"><\/script>/);
    assert.match(groupHtml,/<input id="provision" type="password"/);
    assert.doesNotMatch(groupHtml,/<script>|<input[^>]*id="provision"[^>]*name=/);
    checkHeaders(await fetch(base+"/peer-group-ui.js"),/javascript/);
    assert.equal(await rawStatus(port,"/peer-group?token=ignored"),404);
    assert.equal(await rawStatus(port,"/peer-group-ui.js",{"Sec-Fetch-Site":"cross-site"}),403);
    const filePage=await fetch(base+"/file-pair");checkHeaders(filePage,/text\/html/);
    assert.equal(filePage.headers.get("content-security-policy"),csp);
    const fileHtml=await filePage.text();
    assert.match(fileHtml,/<script type="module" src="\/file-pair-ui.js"><\/script>/);
    assert.match(fileHtml,/id="offer-card"/);assert.match(fileHtml,/id="download" type="button" hidden/);
    checkHeaders(await fetch(base+"/file-pair.css"),/text\/css/);
    const fileUiResponse=await fetch(base+"/file-pair-ui.js");checkHeaders(fileUiResponse,/javascript/);
    const fileUi=await fileUiResponse.text();
    assert.match(fileUi,/experimentalFile/);assert.match(fileUi,/application\/octet-stream/);
    assert.match(fileUi,/receiver\.accept\(offer,\s*accepted\)/);
    assert.match(fileUi,/createBrowserPeerInvitation\(context\.connectionId/);
    assert.match(fileUi,/ownerConnectionId !== room\.join\.connectionId/);
    assert.match(fileUi,/Object\.freeze\(\{ role, pair, state \}\)/);
    assert.match(fileUi,/oneTimeGrant/);
    assert.match(fileUi,/receiveChain = receiveChain\.then/);
    assert.doesNotMatch(fileUi,/peer\.role\s*=(?!=)/);
    // The localized status must keep the same uncertainty, not imply delivery.
    assert.match(fileUi,/karşı cihazın alım sonucu bilinmiyor/);
    assert.match(fileUi,/karşı cihazın durumu bilinmiyor/);
    assert.doesNotMatch(fileUi,/localStorage|sessionStorage|indexedDB|sendBeacon|innerHTML|window\.open/);
    assert.equal(await rawStatus(port,"/file-pair?invite=secret"),404);
    assert.equal(await rawStatus(port,"/file-pair-ui.js",{"Sec-Fetch-Site":"cross-site"}),403);
    for (const path of ["/peer-sdk/server.js", "/peer-sdk/peer-data-channel.js", "/peer-sdk/peer-room.js",
      "/peer-sdk/peer-messages.js", "/peer-sdk/signaling.js", "/peer-sdk/cloudflare-signaling.js",
      "/peer-sdk/peer-text-send-tool.js", "/peer-sdk/local-game-context-tool.js",
      "/dist/server.js", "/peer-sdk/../server.js", "/peer-sdk/%2e%2e/server.js",
      "/peer-sdk/peer-browser-room.js?token=ignored", "/peer-sdk/peer-browser-room.js/"]) {
      assert.equal(await rawStatus(port, path), 404, path);
    }
    assert.equal(await rawStatus(port, "/peer-room", { Origin: "https://other.example" }), 403);
    assert.equal(await rawStatus(port, "/peer-sdk/peer-browser-room.js", { "Sec-Fetch-Site": "cross-site" }), 403);
    for (const name of experimentalModules) assert.equal(await rawStatus(port,"/peer-sdk/"+name,{"Sec-Fetch-Site":"cross-site"}),403);
    assert.equal(await rawStatus(port, "/peer-room-ui.js", { "Sec-Fetch-Site": "same-site" }), 403);
    assert.equal(await rawStatus(port, "/peer-room.css", { Host: "attacker.example:" + port }), 403);
    const dashboard = await fetch(base + "/", { headers: { Accept: "text/html" } });
    assert.match(dashboard.headers.get("content-security-policy") ?? "", /connect-src 'self'(?:;|$)/);
    assert.doesNotMatch(dashboard.headers.get("content-security-policy") ?? "", /connect-src[^;]*https:/);
  });
});

test("served browser module graph is self-contained and initializes without any remote requests or stored credentials", async () => {
  await withServer(source, async base => {
    const fetched = new Map<string,string>();
    const dataUrls = new Map<string,string>();
    // Resolve the actual browser ESM imports through the server allowlist.
    // Data URLs let Node execute the graph using a tiny DOM contract harness;
    // this is not a real browser/RTC test.
    async function load(path: string): Promise<string> {
      const already = dataUrls.get(path); if (already) return already;
      const res = await fetch(base + path); checkHeaders(res, /javascript/);
      const code = await res.text(); fetched.set(path, code);
      const imports = [...code.matchAll(/(?:^|\n)(?:import|export)\s+[^;]*?\s+from\s+["']([^"']+)["']\s*;/g)];
      let replaced = code;
      for (const match of imports) {
        const specifier = match[1];
        assert.ok(specifier.startsWith("./") || specifier.startsWith("/peer-sdk/"), "Unexpected runtime import: " + specifier);
        const dep = new URL(specifier, base + path).pathname;
        assert.ok(modulePaths.has(dep), dep);
        const data = await load(dep);
        replaced = replaced.replace(match[0], match[0].replace(specifier, data));
      }
      const data = "data:text/javascript;base64," + Buffer.from(replaced).toString("base64");
      dataUrls.set(path, data);
      return data;
    }
    const entry = await load("/peer-room-ui.js");
    assert.deepEqual([...fetched.keys()].sort(), ["/peer-room-ui.js", ...modulePaths].sort());
    assert.ok(experimentalModules.every(name=>!fetched.has("/peer-sdk/"+name)));
    const roomUi=fetched.get("/peer-room-ui.js")!;
    assert.match(roomUi,/stun-url/);assert.match(roomUi,/capturePeerIcePolicy/);assert.match(fetched.get("/peer-sdk/peer-ice-config.js")!,/stunUrls/);
    assert.doesNotMatch(roomUi,/localStorage|sessionStorage|indexedDB|sendBeacon/);
    const groupPage=await fetch(base+"/peer-group"),groupUi=await fetch(base+"/peer-group-ui.js");
    const groupCode=await groupUi.text();
    checkHeaders(groupPage,/text\/html/);checkHeaders(groupUi,/javascript/);
    assert.match(groupCode,/capturePeerIcePolicy/);assert.match(groupCode,/groupIcePolicy/);
    assert.doesNotMatch(groupCode,/localStorage|sessionStorage|indexedDB|sendBeacon/);
    class Element {
      value = ""; checked = false; textContent = ""; hidden = false; disabled = false; required = false;
      scrollTop = 0; scrollHeight = 0;
      addEventListener() {}
      replaceChildren() {}
      querySelectorAll(): Element[] { return roles; }
      append() {}
    }
    const roles: Element[] = [Object.assign(new Element(), { value: "owner", checked: true }), Object.assign(new Element(), { value: "guest" })];
    const elements = new Map<string, Element>();
    const doc = {
      getElementById: (id: string) => { if (!elements.has(id)) elements.set(id, Object.assign(new Element(),id==="ice-mode"?{value:"host-only"}:{})); return elements.get(id)!; },
      createElement: () => new Element(),
    };
    const globals = globalThis as unknown as Record<string,unknown>;
    const oldDocument = globals.document, oldWindow = globals.window, oldFetch = globalThis.fetch;
    let attempted = 0;
    try {
      globals.document = doc;
      globals.window = { addEventListener() {} };
      globalThis.fetch = async () => { attempted++; throw new Error("Unexpected fetch during page load"); };
      await import(entry);
      assert.equal(attempted, 0);
      assert.equal(elements.get("provision")?.value, "");
      assert.equal(elements.get("guest-invite")?.value, "");
      assert.equal(elements.get("owner-invite")?.value, "");
      assert.equal(elements.get("status")?.textContent, "Bağlantı bekleniyor");
      assert.equal(elements.get("send")?.disabled, true);
      assert.equal(elements.get("ice-mode")?.value,"host-only");
    } finally {
      if (oldDocument === undefined) delete globals.document; else globals.document = oldDocument;
      if (oldWindow === undefined) delete globals.window; else globals.window = oldWindow;
      globalThis.fetch = oldFetch;
    }
  });
});

test("messaging page uses isolated peer headers and the existing controller in source and build", async () => {
  for (const runtime of [source, compiled as typeof source]) await withServer(runtime, async (base, port) => {
    const page = await fetch(base + "/messages");
    checkHeaders(page,/text\/html/);
    const isolatedCsp = (await fetch(base+"/peer-room")).headers.get("content-security-policy");
    assert.equal(page.headers.get("content-security-policy"), isolatedCsp + "; frame-src 'self'");
    assert.equal((await fetch(base+"/messages-group")).headers.get("content-security-policy"), isolatedCsp + "; frame-src 'self'");
    assert.equal(await rawStatus(port, "/ui/dashboard-frame"), 403);
    assert.equal(await rawStatus(port, "/ui/dashboard-frame", {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Dest": "iframe"}), 403);
    assert.equal(await rawStatus(port, "/ui/dashboard-frame?unexpected=1", {"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "iframe"}), 404);
    const frame = await fetch(base+"/ui/dashboard-frame", { headers: {"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "iframe"} });
    checkHeaders(frame, /text\/html/);
    assert.match(frame.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'; frame-src 'none'/);
    assert.doesNotMatch(frame.headers.get("content-security-policy") ?? "", /connect-src[^;]*https:/);
    assert.match((await fetch(base+"/")).headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.match(page.headers.get("permissions-policy") || "", /camera=\(\), microphone=\(\)/);
    const html = await page.text();
    assert.match(html,/href="\/" data-icon="home"/);
    assert.match(html,/href="\/#rooms" data-icon="rooms"/);
    assert.match(html,/href="\/#settings" data-icon="settings"/);
    assert.doesNotMatch(html,/<a href="(?:\/|\/#rooms|\/#settings)" target="_blank"/);
    assert.match(html,/ayrı sekme/);
    assert.match(html,/type="module" src="\/messages.js"/);
    assert.match(html,/id="send"[^>]*disabled/);
    assert.match(html,/id="ice-mode"[\s\S]*<option value="host-only" selected>/);
    assert.match(html,/id="turn-secret" type="password"/);
    assert.doesNotMatch(html,/onclick=|<iframe|<script>/i);
    const script=await fetch(base+"/messages.js");
    checkHeaders(script,/javascript/);
    checkHeaders(await fetch(base+"/internal-navigation-guard.js"),/javascript/);
    checkHeaders(await fetch(base+"/messages.css"),/text\/css/);
    const code=await script.text();
    assert.match(code,/from "\/peer-sdk\/peer-room-controller.js"/);
    assert.match(code,/from "\/peer-sdk\/peer-sdk.js"/);
    assert.doesNotMatch(code,/from "\/peer-sdk\/peer-browser-room.js"/);
    assert.match(code,/createOwner: createBrowserOwnerPeerRoom/);
    assert.match(code,/uap\.messaging\.trusted-origin\.v1/);
    assert.match(code,/localStorage\.setItem\(TRUSTED_ORIGIN_KEY, normalized\)/);
    assert.doesNotMatch(code,/sessionStorage|sendBeacon|\/api\/|\bfetch\s*\(/);
    assert.doesNotMatch(code,/\.setItem\([^,]*(?:token|invite|message|credential)/i);
    assert.match(html,/href="\/messages-group"/);
    checkHeaders(await fetch(base+"/messages-group"),/text\/html/);
    const groupScript=await fetch(base+"/messages-group.js");
    checkHeaders(groupScript,/javascript/);
    const groupCode=await groupScript.text();
    const groupController=await (await fetch(base+"/peer-sdk/peer-group-controller.js")).text();
    assert.match(html,/id="ice-mode"[\s\S]*<option value="host-only" selected>/);
    // The group must use the same validated explicit grant boundary as the
    // pair dialog, then make exactly one deliberate controller add call.
    assert.match(groupCode,/const grant=groupDeviceGrant\.take\(\);\s*if\(!grant\)return;/);
    assert.match(groupCode,/controller\.add\(grant\.origin,grant\.token,ice\)/);
    assert.equal((groupCode.match(/controller\.add\(/g)??[]).length,1);
    assert.match(groupCode,/groupDeviceGrant\.finish\(grant\.attempted,id\)/);
    assert.match(code,/startGroup\(\{[^}]*groupDeviceGrant[^}]*\}\)/);
    assert.match(groupController,/httpSignalingGuidance\(error\)/);
    assert.match(groupCode,/icePath\(m\.icePath\)/);
    assert.match(groupController,/Promise\.race/);
    assert.match(groupController,/1000/);
    assert.match(await (await fetch(base+"/peer-sdk/peer-ice-path.js")).text(),/candidate-pair/);
    assert.doesNotMatch(groupCode,/innerHTML|localStorage|sessionStorage|sendBeacon|\/api\/|\bfetch\s*\(/);
    assert.match(groupCode,/classList\.toggle\("online", ready\.length > 0\)/);
    assert.match(html,/id="origin-preference-form"/);
    assert.match(html,/id="selected-origin"/);
    assert.match(html,/id="origin-change-notice"/);
    assert.match(code,/addEventListener\("storage"/);
    assert.match(code,/const latestTrustedOrigin = readTrustedOrigin\(\)/);
    assert.match(code,/latestTrustedOrigin !== connectOriginSnapshot/);
    assert.match(code,/function refreshOpenConnectDialog\(latest\)/);
    assert.match(code,/function readIcePolicy\(\)/);
    assert.match(code,/room\.controller\.create\(origin, input, ice\)/);
    assert.match(code,/room\.controller\.join\(origin, input, ice\)/);
    assert.match(code,/selectedIcePathSummary\(path\)/);
    assert.match(code,/selectedIceSummary\(view\)/);
    const controllerCode=await (await fetch(base+"/peer-sdk/peer-room-controller.js")).text();
    assert.match(controllerCode,/httpSignalingGuidance\(error\)/);
    assert.match(await (await fetch(base+"/messages.css")).text(),/white-space:\s*nowrap/);
    for(const path of ["/messages","/messages.js","/messages.css","/messages-group","/messages-group.js","/internal-navigation-guard.js"]){
      assert.equal(await rawStatus(port,path,{"Sec-Fetch-Site":"cross-site"}),403);
      assert.equal(await rawStatus(port,path+"?invite=blocked",{}),404);
    }
  });
});

test("trio entry is isolated, opt-in and uses only the SDK in source and build",async()=>{
  for(const runtime of [source, compiled as typeof source]) await withServer(runtime,async(base,port)=>{
    const page=await fetch(base+"/messages-trio");
    checkHeaders(page,/text\/html/);
    assert.equal(page.headers.get("content-security-policy"),(await fetch(base+"/peer-room")).headers.get("content-security-policy"));
    assert.match(page.headers.get("permissions-policy")||"",/camera=\(\), microphone=\(\)/);
    const html=await page.text();
    assert.match(html,/href="\/">Ana Ekran/);
    assert.match(html,/href="\/#rooms">Odalar/);
    assert.match(html,/href="\/messages">Mesajlaşma/);
    assert.doesNotMatch(html,/<a href="(?:\/|\/#rooms|\/messages)" target="_blank"/);
    assert.match(html,/id="send"[^>]*disabled/);
    assert.match(html,/id="accept"[^>]*hidden/);
    assert.match(html,/id="token1"/);
    assert.match(html,/id="token2"/);
    assert.match(html,/id="ice-mode"[\s\S]*<option value="host-only" selected>/);
    const script=await fetch(base+"/trio.js");
    checkHeaders(script,/javascript/);
    const code=await script.text();
    assert.doesNotMatch(code,/innerHTML|localStorage|sessionStorage|sendBeacon|\/api\/|\bfetch\s*\(/);
    assert.match(code,/from "\/peer-sdk\/peer-ice-config\.js"/);
    assert.match(code,/from "\/peer-sdk\/peer-sdk\.js"/);
    assert.match(code,/readSelectedPeerIcePath\(connection\)/);
    assert.match(code,/setTimeout\(\(\) => resolve\(null\), 1000\)/);
    assert.match(code,/Doğrudan P2P/);
    assert.match(code,/TURN rölesi \(TLS\)/);
    assert.match(code,/Bağlantı yolu doğrulanamadı/);
    assert.match(code,/from "\/peer-sdk\/http-signaling-protocol\.js"/);
    assert.match(code,/ice = readIcePolicy\(\); peerRtcConfig\(ice\)/);assert.match(code,/capturePeerRtcConfig\(ice\)/);
    assert.match(code,/provision\(id, tokens\[index\]\)/);
    assert.match(code,/validDistinctCreateGrants\(tokens\)/);
    assert.match(code,/peers\[0\]\?\.transportReady !== true/);
    assert.match(code,/l\.status === "accepted" && l\.transportReady === true/);
    assert.match(code,/check\(l\?\.transportReady === true\)/);
    assert.match(code,/l\.status === "approved" && l\.transportReady === true/);
    assert.match(code,/httpSignalingGuidance\(error\)/);
    checkHeaders(await fetch(base+"/trio.css"),/text\/css/);
    for(const path of ["/messages-trio","/trio.js","/trio.css"]){
      assert.equal(await rawStatus(port,path,{"Sec-Fetch-Site":"cross-site"}),403);
      assert.equal(await rawStatus(port,path+"?invite=blocked",{}),404);
    }
  });
});

test("trio create requires two distinct scoped grants before either room is provisioned",()=>{
  const a="uapg1_"+Buffer.alloc(32,1).toString("base64url"), b="uapg1_"+Buffer.alloc(32,2).toString("base64url");
  assert.equal(validDistinctCreateGrants([a,b]),true);
  assert.equal(validDistinctCreateGrants([a,a]),false);
  assert.equal(validDistinctCreateGrants([a,"operator-secret"]),false);
  assert.equal(validDistinctCreateGrants([a,b,b]),false);
});
