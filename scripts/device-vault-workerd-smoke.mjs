/** Actual disposable Chromium IndexedDB/WebCrypto + real local Worker via
 * an explicit synthetic test harness. Operator secret remains in Node.
 * Browser never contacts .invalid Worker or a user account/network. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {createDeviceWorkerFixture} from "./device-enrollment-workerd-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_DEVICE_WORKER_FIXTURE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit isolated fixture only.");
const {chromium}=await import(pathToFileURL(mod).href);
const files=new Map([["/device-proof-vault.js",new URL("../dist/collaboration/device-proof-vault.js",import.meta.url)],
  ["/device-provisioning-proof.js",new URL("../dist/collaboration/device-provisioning-proof.js",import.meta.url)]]);
const hits=new Set();
const server=createServer(async(req,res)=>{
 hits.add(req.url);if(req.method!=="GET"){res.writeHead(405).end();return;}
 if(req.url==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end("<!doctype html><title>Local synthetic device proof</title>");return;}
 if(files.has(req.url)){res.writeHead(200,{"content-type":"text/javascript","cache-control":"no-store"}).end(await readFile(files.get(req.url)));return;}
 res.writeHead(404).end();
});
let fixture,browser;
const expect=async(r,code,label)=>{assert.equal(r.status,code,label);return r;};
try{
 await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);server.listen(0,"127.0.0.1",r);});
 const appOrigin="http://127.0.0.1:"+server.address().port;
 fixture=await createDeviceWorkerFixture(true,true);
 const target=fixture.origin,operator=fixture.operator;
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const errors=[];
 async function ownContext(){
  const context=await browser.newContext({serviceWorkers:"block"});
  await context.route("**/*",r=>{if(!r.request().url().startsWith(appOrigin+"/")){errors.push("external");return r.abort();}return r.continue();});
  const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));await page.goto(appOrigin);return {page,context};
 }
 const {page,context}=await ownContext();
 const created=await page.evaluate(async origin=>{
  const {createBrowserDeviceProofVault}=await import("/device-proof-vault.js"),v=createBrowserDeviceProofVault();
  const identity=await v.create(origin);
  if(identity.deviceId!==null||Object.keys(identity).sort().join(",")!=="deviceId,fingerprint,origin,spki")throw Error("public metadata shape");
  return identity;
 },target);
 const enrolled=await(await expect(await fixture.call("enroll-device",operator,{spki:created.spki,fingerprint:created.fingerprint}),201,"operator enrollment")).json();
 const id=enrolled.deviceId;
 await page.evaluate(async ({origin,fingerprint,id})=>{
  const {createBrowserDeviceProofVault}=await import("/device-proof-vault.js"),v=createBrowserDeviceProofVault();
  await v.bind(origin,fingerprint,id);
 },{origin:target,fingerprint:created.fingerprint,id});
 await page.reload();
 const args={origin:target,fingerprint:created.fingerprint,id};
 async function browserGrant(){
  const signed=await page.evaluate(async a=>{
   const {createBrowserDeviceProofVault}=await import("/device-proof-vault.js"),v=createBrowserDeviceProofVault(),meta=await v.read(a.origin);
   if(!meta||meta.fingerprint!==a.fingerprint||meta.deviceId!==a.id||localStorage.length||sessionStorage.length)throw Error("bound identity persistence");
   const issuedAt=Date.now(),signature=await v.signChallengeRequest(a.origin,a.fingerprint,a.id,issuedAt);
   return {issuedAt,signature};
  },args);
  const challenge=await(await expect(await fixture.call("device-challenge","uapd1_"+signed.signature,{deviceId:id,issuedAt:signed.issuedAt}),201,"browser request signature accepted")).json();
  const proof=await page.evaluate(async ({a,challenge})=>{
   const {createBrowserDeviceProofVault}=await import("/device-proof-vault.js"),v=createBrowserDeviceProofVault();
   return v.sign(a.origin,a.fingerprint,a.id,challenge);
  },{a:args,challenge});
  return (await(await expect(await fixture.call("device-grant","uapd1_"+proof,challenge),201,"browser grant proof accepted")).json()).grant;
 }
 const grant=await browserGrant();
 const room=await(await expect(await fixture.call("create",grant),201,"actual Worker one-use create from browser key")).json();
 await expect(await fixture.call("create",grant),403,"grant cannot replay");
 const duplicate=await ownContext();
 const isolated=await duplicate.page.evaluate(async a=>{
  const {createBrowserDeviceProofVault}=await import("/device-proof-vault.js"),v=createBrowserDeviceProofVault();
  if(await v.read(a.origin)!==null)return false;
  try{await v.signChallengeRequest(a.origin,a.fingerprint,a.id,Date.now());return false;}catch{return true;}
 },args);
 assert.ok(isolated);await duplicate.context.close();
 await new Promise(r=>setTimeout(r,10));
 const unused=await browserGrant();
 const forgotten=await page.evaluate(async a=>{
  const {createBrowserDeviceProofVault}=await import("/device-proof-vault.js"),v=createBrowserDeviceProofVault();
  const invalidTime=[Date.now()-31_000,Date.now()+2000];
  for(const n of invalidTime){try{await v.signChallengeRequest(a.origin,a.fingerprint,a.id,n);return false;}catch{}}
  const real=crypto.subtle.sign.bind(crypto.subtle);let enter,release;
  const gate=new Promise(r=>release=r),seen=new Promise(r=>enter=r);
  Object.defineProperty(crypto.subtle,"sign",{configurable:true,value:async(...args)=>{
    const sig=await real(...args);enter();await gate;return sig;
  }});
  const pending=v.signChallengeRequest(a.origin,a.fingerprint,a.id,Date.now()).then(()=>false,()=>true);
  try{
   await seen;
   if(!await v.forget(a.origin,a.fingerprint))return false;
   release();return (await pending)&&await v.read(a.origin)===null;
  }finally{release();delete crypto.subtle.sign;}
 },args);
 assert.ok(forgotten,"local forgotten key and late request signature suppressed");
 // Local key deletion is not a server revoke. Explicit operator revoke must
 // invalidate the still unused grant; an already open room is unaffected.
 await expect(await fixture.call("revoke-device",operator,{deviceId:id}),200,"explicit server revoke");
 await expect(await fixture.call("create",unused),403,"unused grant invalidated");
 await expect(await fixture.call("close",room.owner.token,{connectionId:room.owner.connectionId}),200,"previous room owner unaffected");
 await context.close();assert.deepEqual(errors,[]);
 assert.ok([...hits].every(x=>["/","/favicon.ico",...files.keys()].includes(x)));
 console.log("PASS real browser nonextractable IndexedDB key → local Worker SQLite device enrollment/challenge/grant, reload, scoped create/replay, isolated context, late request signature forget fence and explicit remote revoke; synthetic harness, no app UI or WAN");
}finally{
 if(browser)await browser.close();if(fixture)await fixture.dispose();
 if(server.listening)await new Promise(r=>{server.closeAllConnections();server.close(r);});
}
