/** Real synthetic loopback WebRTC with local Workerd. Test-only module serving
 * and host callbacks; no public UAP endpoint or model/account integration. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import {isAbsolute,resolve} from "node:path";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const root=fileURLToPath(new URL("../dist/collaboration/",import.meta.url));
const assets=new Set(["peer-text-send-tool.js","peer-owner-group.js","peer-browser-room.js","peer-ice-config.js","peer-browser-session.js","peer-webcrypto.js","peer-negotiation.js","peer-ice-path.js","peer-sdp.js"]);
const server=createServer(async(req,res)=>{
  try{
    if(req.method!=="GET")return res.writeHead(405).end();
    if(req.url==="/")return res.writeHead(200,{"content-type":"text/html","cache-control":"no-store"}).end("<!doctype html><title>Isolated selected peer tool fixture</title>");
    const m=/^\/lib\/([a-z-]+\.js)$/.exec(req.url??"");
    if(!m||!assets.has(m[1]))return res.writeHead(404).end();
    res.writeHead(200,{"content-type":"text/javascript","cache-control":"no-store"}).end(await readFile(resolve(root,m[1])));
  }catch{res.writeHead(500).end();}
});
await new Promise((r,j)=>{server.once("error",j);server.listen(0,"127.0.0.1",r);});
const local="http://127.0.0.1:"+server.address().port;
const contexts=[],errors=[],owners=[],guests=[],retiredOwners=new Set();let browser,fixture;
try{
 fixture=await createLocalWorkerFixture(local);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,args:["--allow-loopback-in-peer-connection","--use-fake-device-for-media-stream"]});
 async function makePage(asGuest){
   const c=await browser.newContext({serviceWorkers:"block",permissions:["microphone"]});contexts.push(c);
   await c.route("**/*",r=>{if(!r.request().url().startsWith(local+"/")){errors.push("external request");return r.abort();}return r.continue();});
   const p=await c.newPage();p.on("pageerror",()=>errors.push("page error"));p.setDefaultTimeout(20_000);
   await p.exposeFunction("localSignal",async(method,...args)=>{
     const provider=asGuest?fixture.guest:fixture.host;
     if(method==="create"){if(asGuest)throw Error("Guest cannot provision");const v=await provider.create();owners.push(v.owner);return v;}
     if(method==="join"){if(!asGuest)throw Error("Owner cannot join");const v=await provider.join(args[0]);guests.push(v);return v;}
     if(!["poll","publish","close"].includes(method))throw Error("Unknown fixture call");
     const result=await provider[method](...args);
     if(method==="close"&&!asGuest)retiredOwners.add(args[0].connectionId);
     return result;
   });
   await p.goto(local+"/");
   await p.evaluate(async()=>{
     globalThis.sdk=await import("/lib/peer-browser-room.js");
     globalThis.makeTool=(await import("/lib/peer-text-send-tool.js")).createPeerTextSendTool;
     globalThis.messages=[];
     const call=method=>(...args)=>localSignal(method,...args);
     globalThis.signaling={create:call("create"),join:call("join"),poll:call("poll"),publish:call("publish"),close:call("close")};
     globalThis.roomOptions={rtcConfig:{iceServers:[]},timeoutMs:15_000};
   });
   return p;
 }
 const owner=await makePage(false),a=await makePage(true),b=await makePage(true);
 await owner.evaluate(async()=>{
   const {BrowserOwnerPeerGroup}=await import("/lib/peer-owner-group.js");
   globalThis.group=new BrowserOwnerPeerGroup({maxMembers:2,roomOptions,onGuestMessage:m=>messages.push(m)});
   globalThis.permit=true;
   globalThis.makeFor=id=>makeTool({kind:"group-member",group,actorId:"local-owner",recipientId:id,
     authorize:(binding,text,phase)=>permit&&binding.recipientId===id&&binding.actorId==="local-owner"&&text.startsWith("fixture authorized ")&&
       !(text.endsWith("revoked after dispatch")&&phase==="after_dispatch")});
 });
 async function join(id,page){
   const inv=await owner.evaluate(id=>group.invite(id,signaling),id);
   await page.evaluate(async inv=>{globalThis.room=await sdk.joinBrowserGuestPeerRoom(inv,{...roomOptions,signaling,onMessage:m=>messages.push(m)});},inv.invite);
   await page.waitForFunction(()=>room.state==="ready");
   await owner.waitForFunction(id=>group.list().some(m=>m.memberId===id&&m.state==="ready"),id);
 }
 async function waitRetired(count){
   const until=Date.now()+5000;
   while(retiredOwners.size!==count&&Date.now()<until)await new Promise(r=>setTimeout(r,30));
   assert.equal(retiredOwners.size,count,"owner signaling mailbox retired before application payload");
 }
 await join("a",a);await join("b",b);await waitRetired(2);
 const receipt=status=>({schemaVersion:1,status,deliveryConfirmed:false});
 const bodyCount=fixture.bodies.length;
 await owner.evaluate(()=>{globalThis.selected=makeFor("a");globalThis.stale=makeFor("a");});
 assert.deepEqual(await owner.evaluate(()=>selected.invoke({text:"fixture authorized private",recipientId:"b"})),receipt("invalid_input"));
 assert.deepEqual(await owner.evaluate(()=>selected.invoke({text:"not approved"})),receipt("denied"));
 assert.deepEqual(await owner.evaluate(()=>selected.invoke({text:"fixture authorized to A only"})),receipt("transport_accepted"));
 await a.waitForFunction(()=>messages.length===1);
 assert.deepEqual(await b.evaluate(()=>messages),[]);
 assert.deepEqual(await owner.evaluate(()=>selected.invoke({text:"fixture authorized retry"})),receipt("consumed"));
 assert.deepEqual(await a.evaluate(()=>messages),[{text:"fixture authorized to A only",sender:"owner"}]);
 // Separate guest-side explicit pair capability sends only towards its owner.
 const guest=await b.evaluate(async()=>{
   const tool=makeTool({kind:"pair",room,actorId:"local-guest-b",recipientId:"owner-peer",
     authorize:(binding,text)=>binding.recipientId==="owner-peer"&&text==="fixture authorized guest B"});
   return tool.invoke({text:"fixture authorized guest B"});
 });
 assert.deepEqual(guest,receipt("transport_accepted"));
 await owner.waitForFunction(()=>messages.length===1);
 assert.deepEqual(await owner.evaluate(()=>messages),[{memberId:"b",text:"fixture authorized guest B"}]);
 assert.deepEqual(await a.evaluate(()=>messages),[{text:"fixture authorized to A only",sender:"owner"}]);
 assert.equal(fixture.bodies.length,bodyCount,"no signaling during established application traffic");
 // Revoke the exact A incarnation, then reuse the same host-visible ID.
 await owner.evaluate(()=>group.remove("a"));await a.waitForFunction(()=>room.state==="closed");
 const replacement=await makePage(true);await join("a",replacement);await waitRetired(3);
 assert.deepEqual(await owner.evaluate(()=>stale.invoke({text:"fixture authorized stale A"})),receipt("not_ready"));
 assert.deepEqual(await replacement.evaluate(()=>messages),[]);
 assert.deepEqual(await owner.evaluate(()=>makeFor("a").invoke({text:"fixture authorized newly selected A"})),receipt("transport_accepted"));
 await replacement.waitForFunction(()=>messages.length===1);
 // Real transport may have accepted before permission was revoked; the tool
 // cannot retract the message and must not claim success/retry.
 await owner.evaluate(()=>{globalThis.revoked=makeFor("a");});
 assert.deepEqual(await owner.evaluate(()=>revoked.invoke({text:"fixture authorized revoked after dispatch"})),receipt("outcome_unknown"));
 await replacement.waitForFunction(()=>messages.length===2);
 assert.deepEqual(await owner.evaluate(()=>revoked.invoke({text:"fixture authorized retry"})),receipt("consumed"));
 assert.deepEqual(await replacement.evaluate(()=>messages.map(m=>m.text)),["fixture authorized newly selected A","fixture authorized revoked after dispatch"]);
 assert.deepEqual(await a.evaluate(()=>messages.map(m=>m.text)),["fixture authorized to A only"]);
 assert.deepEqual(await b.evaluate(()=>messages),[]);
 assert.equal(owners.length,3);assert.equal(guests.length,3);
 for(const value of ["fixture authorized","not approved",fixture.operator,...owners.map(c=>c.token),...guests.map(c=>c.token)])
   assert.ok(!fixture.bodies.join("").includes(value));
 assert.deepEqual(errors,[]);
 await owner.evaluate(()=>group.close());
 await Promise.all([b,replacement].map(p=>p.waitForFunction(()=>room.state==="closed")));
 console.log("PASS actual local Workerd+Chromium: selected group and guest pair text only, no fanout, distinct one-shot acceptance, exact old incarnation blocked after re-invite, revoked post-dispatch receipt unknown (real single receive), no signaling application payload or replay");
}finally{await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await fixture?.dispose();server.closeAllConnections();await new Promise(r=>server.close(r));}
