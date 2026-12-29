/** Real disposable Chromium, actual IndexedDB and WebCrypto; local fixture only. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const executable = process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable?.startsWith("/")&&process.env.UAP_RTC_LOOPBACK==="1", "explicit trusted local Chromium executable and isolated loopback fixture required");
const files = new Map([
  ["/device-proof-vault.js", new URL("../dist/collaboration/device-proof-vault.js", import.meta.url)],
  ["/device-provisioning-proof.js", new URL("../dist/collaboration/device-provisioning-proof.js", import.meta.url)],
]);
const listen = async server => {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return server.address().port;
};
const close = async server => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); };
const reserve = createServer(), debugPort = await listen(reserve); await close(reserve);
const hits = new Set();
const pageServer = createServer(async (req, res) => {
  hits.add(req.url);
  if (req.url === "/") {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end("<!doctype html><title>Local device proof vault fixture</title><p>Own browser fixture</p>");
  } else if (files.has(req.url)) {
    res.setHeader("content-type", "text/javascript");
    res.end(await readFile(files.get(req.url)));
  } else { res.statusCode = 404; res.end(); }
});
const origin = "http://127.0.0.1:" + await listen(pageServer);
const profile = await mkdtemp(join(tmpdir(), "uap-vault-browser-"));
const browser = spawn(executable, ["--headless=new", ...(process.env.UAP_ISOLATED_CHROMIUM==="1"?["--no-sandbox"]:[]), "--disable-gpu", "--no-first-run",
  "--disable-background-networking", "--disable-sync", "--disable-component-update",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  "--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, origin + "/"],
  { stdio: "ignore" });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let browserCdp, firstCdp, secondCdp, isolatedContext;
async function connect(url, kind) {
  const parsed = new URL(url);
  assert.equal(parsed.protocol, "ws:");
  assert.equal(parsed.host, "127.0.0.1:" + debugPort);
  assert.match(parsed.pathname, new RegExp("^/devtools/" + kind + "/[A-Za-z0-9_-]+$"));
  assert.equal(parsed.search + parsed.hash + parsed.username + parsed.password, "");
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer=setTimeout(()=>reject(new Error("fixture CDP startup timeout")),5000);
    socket.addEventListener("open",()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener("error",()=>{clearTimeout(timer);reject(new Error("fixture CDP startup failure"));},{once:true});
  });
  let id=0;
  return {
    send(method, params={}) {
      const next=++id;
      return new Promise((resolve,reject)=>{
        const cleanup=()=>{clearTimeout(timer);socket.removeEventListener("message",message);};
        const message=e=>{const response=JSON.parse(e.data);if(response.id!==next)return;cleanup();
          if(response.error)reject(new Error("fixture CDP command failed: "+method));else resolve(response.result);};
        const timer=setTimeout(()=>{cleanup();reject(new Error("fixture CDP timeout: "+method));},30000);
        socket.addEventListener("message",message);
        socket.send(JSON.stringify({id:next,method,params}));
      });
    },
    close() { socket.close(); },
  };
}
async function evaluate(cdp, expression) {
  const reply=await cdp.send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
  if(reply.exceptionDetails) throw new Error("fixture browser assertion: "+(reply.exceptionDetails.exception?.description??reply.exceptionDetails.text));
  return reply.result?.value;
}
async function ready(cdp) {
  for(let i=0;i<40;i++){
    try{if(await evaluate(cdp,'location.origin==='+JSON.stringify(origin)+' && document.readyState === "complete" && isSecureContext'))return;}catch{}
    await delay(100);
  }
  throw new Error("own loopback secure page unavailable");
}
const setup = `
  const {createBrowserDeviceProofVault}=await import("/device-proof-vault.js");
  const {makeDeviceGrantChallenge,verifyDeviceGrantProof}=await import("/device-provisioning-proof.js");
  const v=createBrowserDeviceProofVault(), scope="https://fixture-signaling.invalid", other="https://other-signaling.invalid", dup="https://duplicate-signaling.invalid";
  const id="a".repeat(32), id2="b".repeat(32), wrong="f".repeat(64);
  const ok=(condition,message)=>{if(!condition)throw new Error(message);};
  const deny=async work=>{let denied=false;try{await work();}catch{denied=true;}ok(denied,"expected denial");};
  const verify=(challenge,signature,identity,expectedDeviceId=id)=>verifyDeviceGrantProof({challenge,signature,enrolledSpki:identity.spki,enrolledFingerprint:identity.fingerprint,expectedOrigin:identity.origin,expectedDeviceId,now:Date.now()});
`;
try {
  let version;
  for(let i=0;i<80&&!version;i++){try{const r=await fetch("http://127.0.0.1:"+debugPort+"/json/version");if(r.ok)version=await r.json();}catch{} if(!version)await delay(100);}
  assert.ok(version?.webSocketDebuggerUrl);
  browserCdp=await connect(version.webSocketDebuggerUrl,"browser");
  let target;
  for(let i=0;i<60&&!target;i++){const all=await browserCdp.send("Target.getTargets");target=all.targetInfos.find(t=>t.type==="page"&&t.url===origin+"/");if(!target)await delay(100);}
  assert.ok(target?.targetId);
  firstCdp=await connect("ws://127.0.0.1:"+debugPort+"/devtools/page/"+target.targetId,"page");
  await ready(firstCdp);
  const initial=await evaluate(firstCdp,`(async()=>{${setup}
    ok(await v.read(scope)===null,"absent record");
    const created=await v.create(scope);
    ok(created.deviceId===null&&Object.isFrozen(created),"explicit create unbound metadata");
    ok(Object.keys(created).sort().join(",")==="deviceId,fingerprint,origin,spki","no private field");
    ok(/^[a-f0-9]{64}$/.test(created.fingerprint),"fingerprint");
    await deny(()=>v.sign(scope,created.fingerprint,id,makeDeviceGrantChallenge(scope,id)));
    await deny(()=>v.bind(scope,wrong,id));
    const bound=await v.bind(scope,created.fingerprint,id);
    await deny(()=>v.bind(scope,created.fingerprint,id));
    await deny(()=>v.bind(scope,created.fingerprint,id2));
    await deny(()=>v.sign(scope,bound.fingerprint,id,makeDeviceGrantChallenge(other,id)));
    await deny(()=>v.sign(scope,bound.fingerprint,id,makeDeviceGrantChallenge(scope,id2)));
    await deny(()=>v.sign(scope,wrong,id,makeDeviceGrantChallenge(scope,id)));
    await deny(()=>v.create(scope+"/"));
    await deny(()=>v.forget(scope,wrong));
    const approved=makeDeviceGrantChallenge(scope,id);
    const mutable={...approved}, proof=v.sign(scope,bound.fingerprint,id,mutable);
    mutable.nonce=makeDeviceGrantChallenge(scope,id).nonce;
    const signature=await proof;
    ok(await verify(approved,signature,bound),"exact captured approved challenge proof");
    ok(!(await verify(mutable,signature,bound)),"mutated challenge not signed");
    const raced=await Promise.allSettled([v.create(dup),createBrowserDeviceProofVault().create(dup)]);
    ok(raced.filter(x=>x.status==="fulfilled").length===1,"duplicate create atomic winner");
    const d=await v.read(dup);
    const binds=await Promise.allSettled([v.bind(dup,d.fingerprint,id),createBrowserDeviceProofVault().bind(dup,d.fingerprint,id2)]);
    ok(binds.filter(x=>x.status==="fulfilled").length===1,"bind once race");
    ok(localStorage.length===0,"no localStorage keys");
    return {bound, duplicate:await v.read(dup)};
  })()`);
  assert.ok(initial.bound?.fingerprint);
  await firstCdp.send("Page.reload");
  await delay(150);await ready(firstCdp);
  const reloaded=await evaluate(firstCdp,`(async()=>{${setup}
    const old=${JSON.stringify(initial.bound)};
    const current=await v.read(scope);
    ok(JSON.stringify(current)===JSON.stringify(old),"same origin profile reload persistence");
    const ch=makeDeviceGrantChallenge(scope,id);
    ok(await verify(ch,await v.sign(scope,current.fingerprint,id,ch),current),"proof after reload");
    ok(localStorage.length===0,"reload no localStorage keys");
    return true;
  })()`);
  assert.equal(reloaded,true);

  isolatedContext=(await browserCdp.send("Target.createBrowserContext",{disposeOnDetach:true})).browserContextId;
  const secondTarget=(await browserCdp.send("Target.createTarget",{url:origin+"/",browserContextId:isolatedContext})).targetId;
  secondCdp=await connect("ws://127.0.0.1:"+debugPort+"/devtools/page/"+secondTarget,"page");
  await ready(secondCdp);
  const separate=await evaluate(secondCdp,`(async()=>{${setup}
    ok(await v.read(scope)===null&&await v.read(dup)===null,"separate context no shared key");
    const independent=await v.create(scope);
    ok(independent.fingerprint!==${JSON.stringify(initial.bound.fingerprint)},"separate identity");
    ok(localStorage.length===0,"separate no localStorage keys");
    return true;
  })()`);
  assert.equal(separate,true);

  const lifecycle=await evaluate(firstCdp,`(async()=>{${setup}
    const original=await v.read(scope), ch=makeDeviceGrantChallenge(scope,id);
    const real=crypto.subtle.sign.bind(crypto.subtle);
    const oldDescriptor=Object.getOwnPropertyDescriptor(crypto.subtle,"sign");
    let release, announce, nonextractable=false, exportRejected=false;
    const gate=new Promise(r=>release=r), entered=new Promise(r=>announce=r);
    Object.defineProperty(crypto.subtle,"sign",{configurable:true,value:async(...args)=>{
      const key=args[1];nonextractable=key.extractable===false&&key.type==="private"&&key.algorithm.namedCurve==="P-256";
      try{await crypto.subtle.exportKey("pkcs8",key);}catch{exportRejected=true;}
      const signature=await real(...args);announce();await gate;return signature;
    }});
    const pending=v.sign(scope,original.fingerprint,id,ch).then(()=>false,()=>true);
    try{
      await entered;
      const forgetting=v.forget(scope,original.fingerprint);
      await deny(()=>v.sign(scope,original.fingerprint,id,ch));
      ok(await forgetting===true,"explicit local forget");
      ok(await v.read(scope)===null,"record removed");
      const replacement=await v.create(scope);
      ok(replacement.fingerprint!==original.fingerprint&&replacement.deviceId===null,"new independent key");
      release();
      ok(await pending,"late signed result suppressed");
      ok(nonextractable&&exportRejected,"actual stored P256 key nonextractable");
      await deny(()=>v.forget(scope,original.fingerprint));
      ok((await v.read(scope)).fingerprint===replacement.fingerprint,"stale forget cannot remove new key");
    }finally{
      release();
      if(oldDescriptor)Object.defineProperty(crypto.subtle,"sign",oldDescriptor);else delete crypto.subtle.sign;
    }
    // There are now two records (replacement and dup); fill the fixed 16 cap.
    for(let i=0;i<14;i++)await v.create("https://cap-"+i+".invalid");
    await deny(()=>v.create("https://cap-over.invalid"));
    const one=await v.read("https://cap-0.invalid");
    ok(await v.forget(one.origin,one.fingerprint),"explicitly free one record");
    ok((await v.create("https://cap-over.invalid")).deviceId===null,"capacity reusable");
    ok(localStorage.length===0,"no localStorage keys");
    return {lateProofRejected:true,nonextractable:true,privateExportRejected:true,boundedRecords:16};
  })()`);
  assert.deepEqual(lifecycle,{lateProofRejected:true,nonextractable:true,privateExportRejected:true,boundedRecords:16});
  assert.ok([...hits].every(path=>["/","/favicon.ico","/device-proof-vault.js","/device-provisioning-proof.js"].includes(path)));
  console.log(JSON.stringify({passed:true,realChromium:true,realIndexedDB:true,realWebCrypto:true,provider:"synthetic-only",
    reloadPersistence:true,separateContextIsolation:true,metadataOnly:true,noLocalStorage:true,
    exactChallengeBinding:true,duplicateCreateRace:true,duplicateBindRace:true,wrongOriginIdFingerprintDenied:true,
    localForgetFencedLateProof:true,staleForgetDenied:true,nonextractablePrivateKey:true,privateExportRejected:true,
    boundedRecords:16,fixtureOnlyRouteHits:[...hits].length,networkGrantIssued:false,remoteEnrollment:false}));
} finally {
  secondCdp?.close();
  if(isolatedContext)await browserCdp?.send("Target.disposeBrowserContext",{browserContextId:isolatedContext}).catch(()=>{});
  firstCdp?.close();browserCdp?.close();
  if(browser.exitCode===null){const exited=once(browser,"exit");browser.kill("SIGTERM");await exited.catch(()=>{});}
  await close(pageServer);
  await rm(profile,{recursive:true,force:true});
}
