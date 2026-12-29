/** Local cross-runtime device proof. No Worker enrollment, grant issuance,
 * external origin request, credentials, browser profile or user data. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { makeDeviceGrantChallenge, inspectDevicePublicIdentity, verifyDeviceGrantProof } from "../dist/collaboration/device-provisioning-proof.js";
const modulePath=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Explicit isolated loopback and trusted browser tools required.");
const {chromium}=await import(pathToFileURL(modulePath).href);
const code=await readFile(fileURLToPath(new URL("../dist/collaboration/device-provisioning-proof.js",import.meta.url)));
const server=createServer((req,res)=>{
  if(req.method!=="GET"){res.writeHead(405).end();return}
  if(req.url==="/"){res.writeHead(200,{"content-type":"text/html","content-security-policy":"default-src 'none'; script-src 'self'; connect-src 'self'","cache-control":"no-store"}).end("<!doctype html><title>Device proof fixture only</title>");return}
  if(req.url==="/device-proof.js"){res.writeHead(200,{"content-type":"text/javascript","cache-control":"no-store"}).end(code);return}
  res.writeHead(404).end();
});
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);server.listen(0,"127.0.0.1")});
const local="http://127.0.0.1:"+server.address().port,origin="https://device-proof-fixture.invalid",id="a".repeat(32);
let browser;
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({serviceWorkers:"block"}),errors=[],requests=[];
  await context.route("**/*",route=>{const r=route.request();if(!r.url().startsWith(local+"/")){errors.push("external request");return route.abort()}
    requests.push([r.method(),new URL(r.url()).pathname]);return route.continue()});
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));await page.goto(local+"/");
  const browserIdentity=await page.evaluate(async()=>{
    const module=await import("/device-proof.js");
    const keys=await module.generateDeviceProofIdentity();
    globalThis.fixtureIdentity={module,key:keys.privateKey};
    let privateExportRejected=false;
    try{await crypto.subtle.exportKey("pkcs8",keys.privateKey)}catch{privateExportRejected=true}
    return {identity:keys.identity,privateExportRejected,extractable:keys.privateKey.extractable};
  });
  assert.equal(browserIdentity.privateExportRejected,true);assert.equal(browserIdentity.extractable,false);
  const enrolled=await inspectDevicePublicIdentity(browserIdentity.identity.spki);
  assert.deepEqual(enrolled,browserIdentity.identity);
  const challenge=makeDeviceGrantChallenge(origin,id);
  const signed=await page.evaluate(async challenge=>{
    const {module,key}=fixtureIdentity;return module.signDeviceGrantProof(key,challenge,challenge.origin,challenge.deviceId);
  },challenge);
  const input={challenge,signature:signed,enrolledSpki:enrolled.spki,enrolledFingerprint:enrolled.fingerprint,expectedOrigin:origin,expectedDeviceId:id,now:Date.now()};
  assert.equal(await verifyDeviceGrantProof(input),true);
  assert.equal(await verifyDeviceGrantProof({...input,expectedDeviceId:"b".repeat(32)}),false);
  assert.equal(await verifyDeviceGrantProof({...input,challenge:{...challenge,origin:"https://another.invalid"},expectedOrigin:"https://another.invalid"}),false);
  assert.equal(await verifyDeviceGrantProof({...input,now:challenge.expiresAt}),false);
  assert.deepEqual(errors,[]);assert.ok(requests.every(([method,path])=>method==="GET"&&["/","/device-proof.js","/favicon.ico"].includes(path)));
  console.log("PASS actual Chromium nonextractable P-256 device key, browser signed canonical challenge, Node verified exact scope; wrong device/origin/expiry denied. No enrollment/nonce consumption/grant/live network.");
}finally{
  await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
