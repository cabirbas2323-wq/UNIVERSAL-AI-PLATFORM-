/** Real four-Chromium-context test, isolated local signaling only.
 * Explicit loopback-only test config, no personal profile or network traversal. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import {isAbsolute,resolve} from "node:path";
import {InMemorySignalingProvider} from "../dist/collaboration/signaling.js";
const executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
const modulePath=process.env.PLAYWRIGHT_MODULE;
if(!modulePath||!isAbsolute(modulePath)||executablePath&&!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")throw new Error("Isolated loopback opt-in and trusted absolute paths required");
const {chromium}=await import(pathToFileURL(modulePath).href);
const root=fileURLToPath(new URL("../dist/collaboration/",import.meta.url));
const files=new Set(["peer-owner-group.js","peer-browser-room.js","peer-browser-session.js","peer-webcrypto.js","peer-negotiation.js","peer-sdp.js"]);
const server=createServer(async(req,res)=>{
 try{
  if(req.method!=="GET"){res.writeHead(405).end();return;}
  if(req.url==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end("<!doctype html><title>Local owner group RTC test</title>");return;}
  const match=/^\/lib\/([a-z-]+\.js)$/.exec(req.url??"");
  if(!match||!files.has(match[1])){res.writeHead(404).end();return;}
  res.writeHead(200,{"content-type":"text/javascript; charset=utf-8","cache-control":"no-store"}).end(await readFile(resolve(root,match[1])));
 }catch{res.writeHead(500).end();}
});
const provider=new InMemorySignalingProvider(),published=[],ownerCapabilities=[];
async function signal(method,...args){
 switch(method){
  case "create":{const result=await provider.create();ownerCapabilities.push(result.owner);return result;}
  case "join":return provider.join(args[0]);
  case "publish":published.push(args[1]);return provider.publish(args[0],args[1]);
  case "poll":return provider.poll(args[0]);
  case "close":return provider.close(args[0]);
  default:throw Error("Unknown signaling method");
 }
}
let browser;const contexts=[];
try{
 await new Promise((res,rej)=>{server.once("error",rej);server.listen(0,"127.0.0.1",res);});
 const port=server.address().port;
 browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:executablePath||undefined,
  args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 const pages=[];
 for(let i=0;i<4;i++){
  const context=await browser.newContext({permissions:["microphone"]});contexts.push(context);
  const page=await context.newPage();pages.push(page);
  await page.exposeFunction("localSignal",signal);
  await page.goto("http://127.0.0.1:"+port+"/");
  await page.evaluate(async()=>{
   globalThis.sdk=await import("/lib/peer-browser-room.js");
   globalThis.messages=[];
   const call=method=>(...args)=>globalThis.localSignal(method,...args);
   globalThis.signaling={create:call("create"),join:call("join"),publish:call("publish"),poll:call("poll"),close:call("close")};
   globalThis.roomOptions={rtcConfig:{iceServers:[]},timeoutMs:15000,pollIntervalMs:100,disconnectGraceMs:2000};
  });
 }
 const [owner,...guests]=pages;
 await owner.evaluate(async()=>{
   const {BrowserOwnerPeerGroup}=await import("/lib/peer-owner-group.js");
   globalThis.group=new BrowserOwnerPeerGroup({maxMembers:3,roomOptions,onGuestMessage:m=>messages.push(m)});
 });
 const ids=["a","b","c"];
 const invites=[];
 for(let i=0;i<3;i++){
   const invitation=await owner.evaluate(id=>group.invite(id,signaling),ids[i]);invites.push(invitation);
   await guests[i].evaluate(inv=>{return sdk.joinBrowserGuestPeerRoom(inv,{...roomOptions,signaling,onMessage:m=>messages.push(m)}).then(r=>{globalThis.room=r;});},invitation.invite);
 }
 assert.equal(new Set(invites.map(i=>i.invite.connectionId)).size,3);
 assert.equal(new Set(invites.map(i=>i.invite.invitation)).size,3);
 await owner.waitForFunction(()=>group.list().length===3&&group.list().every(m=>m.state==="ready"),null,{timeout:18000});
 await Promise.all(guests.map(p=>p.waitForFunction(()=>room.state==="ready",null,{timeout:18000})));
 assert.deepEqual(await owner.evaluate(()=>group.send(["a","b","c"],"group-broadcast")),ids.map(memberId=>({memberId,status:"transport_accepted"})));
 await Promise.all(guests.map(p=>p.waitForFunction(()=>messages.length===1,null,{timeout:10000})));
 await guests[1].evaluate(()=>room.send("guest-b-private"));
 await owner.waitForFunction(()=>messages.length===1,null,{timeout:10000});
 assert.deepEqual(await owner.evaluate(()=>messages),[{memberId:"b",text:"guest-b-private"}]);
 await owner.evaluate(()=>group.remove("b"));await guests[1].waitForFunction(()=>room.state==="closed",null,{timeout:10000});
 assert.deepEqual(await owner.evaluate(()=>group.list().map(m=>m.memberId)),["a","c"]);
 const next=await owner.evaluate(()=>group.send(["a","b","c"],"after-revoke"));
 assert.deepEqual(next,[{memberId:"a",status:"transport_accepted"},{memberId:"b",status:"not_ready"},{memberId:"c",status:"transport_accepted"}]);
 await Promise.all([guests[0],guests[2]].map(p=>p.waitForFunction(()=>messages.length===2,null,{timeout:10000})));
 assert.deepEqual(await guests[1].evaluate(()=>messages),[{text:"group-broadcast",sender:"owner"}]);
 for(const p of [guests[0],guests[2]])assert.deepEqual(await p.evaluate(()=>messages),[{text:"group-broadcast",sender:"owner"},{text:"after-revoke",sender:"owner"}]);
 assert.equal(published.length,6);
 for(const d of published){const hosts=[...d.sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) /gm)].map(m=>m[1]);assert.ok(hosts.length&&hosts.every(h=>h==="127.0.0.1"||h==="::1"));}
 const wire=JSON.stringify(published);
 for(const value of ["group-broadcast","after-revoke","guest-b-private",...invites.map(i=>i.invite.invitation)])assert.ok(!wire.includes(value));
 await owner.evaluate(()=>group.close());
 await Promise.all([guests[0],guests[2]].map(p=>p.waitForFunction(()=>room.state==="closed",null,{timeout:10000})));
 for(const cap of ownerCapabilities)await assert.rejects(()=>provider.poll(cap));
 assert.equal(ownerCapabilities.length,3);
 console.log("PASS real local Chromium 4 contexts, 3 independent encrypted pairs, explicit owner fanout, private guest message, one-peer revoke and owner-all-close; signaling SDP only, loopback ICE");
}finally{
 await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
