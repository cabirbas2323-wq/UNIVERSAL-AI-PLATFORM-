/** Two independent live peer rooms, exactly four disposable Chromium contexts,
 * local Workerd/SQLite signaling and loopback TLS coturn. No remote account,
 * deployment, user profile or public endpoint. Requires explicit opt-in. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import {isAbsolute,resolve} from "node:path";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
import {createLocalTurnFixture} from "./peer-local-turn-fixture.mjs";

const executablePath=process.env.CHROMIUM_EXECUTABLE_PATH,modulePath=process.env.PLAYWRIGHT_MODULE;
if(process.env.UAP_RTC_LOOPBACK!=="1"||!modulePath||!isAbsolute(modulePath)||!executablePath||!isAbsolute(executablePath)){
 throw Error("Explicit isolated loopback and trusted absolute Playwright/Chromium paths required.");
}
const {chromium}=await import(pathToFileURL(modulePath).href);
const root=fileURLToPath(new URL("../dist/collaboration/",import.meta.url));
const files=new Set(["peer-sdk.js","peer-browser-room.js","peer-ice-path.js","peer-browser-session.js","peer-webcrypto.js","peer-negotiation.js",
 "peer-sdp.js","peer-ice-config.js","peer-owner-group.js","http-signaling.js","http-signaling-protocol.js"]);
const server=createServer(async(req,res)=>{
 try{
  if(req.method!=="GET"){res.writeHead(405).end();return;}
  if(req.url==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end("<!doctype html><title>Local independent peer rooms</title>");return;}
  const match=/^\/lib\/([a-z-]+\.js)$/.exec(req.url??"");
  if(!match||!files.has(match[1])){res.writeHead(404).end();return;}
  res.writeHead(200,{"content-type":"text/javascript; charset=utf-8","cache-control":"no-store"}).end(await readFile(resolve(root,match[1])));
 }catch{res.writeHead(500).end();}
});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const rooms=[{id:"a",published:[]},{id:"b",published:[]}];
const contexts=[];
let browser,worker,turn;
function signal(record,asGuest,method,...args){
 const provider=asGuest?worker.guest:worker.host;
 switch(method){
  case "create": {
   if(asGuest||record.ownerCap)throw Error("Unexpected provisioning request.");
   return provider.create().then(result=>{record.ownerCap=result.owner;return result;});
  }
  case "join": {
   if(!asGuest||record.guestCap)throw Error("Unexpected join request.");
   return provider.join(args[0]).then(result=>{record.guestCap=result;return result;});
  }
  case "publish":record.published.push(args[1]);return provider.publish(args[0],args[1]);
  case "poll":return provider.poll(args[0]);
  case "close":return provider.close(args[0]).then(()=>{if(!asGuest)record.retired=true;});
  default:throw Error("Unexpected signaling route.");
 }
}
async function assertDenied(route,connectionId,token){
 const result=await worker.worker.dispatchFetch(worker.origin+"/v1/signaling/"+route,{
  method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
  body:JSON.stringify({connectionId}),
 });
 assert.equal(result.status,403,"Invalid room capability must be rejected.");
}
async function newPeer(record,asGuest,origin){
 const context=await browser.newContext({permissions:["microphone"],serviceWorkers:"block"});contexts.push(context);
 // Only our exact local page origin can be fetched by the test pages.
 await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const page=await context.newPage();
 await page.exposeFunction("localSignal",(method,...args)=>signal(record,asGuest,method,...args));
 await page.goto(origin+"/");
 await page.evaluate(async relay=>{
  globalThis.sdk=await import("/lib/peer-sdk.js");
  globalThis.received=[];
  const call=method=>(...args)=>globalThis.localSignal(method,...args);
  globalThis.options={signaling:{create:call("create"),join:call("join"),publish:call("publish"),poll:call("poll"),close:call("close")},
   ice:{mode:"relay-only",relays:[relay]},timeoutMs:15000,disconnectGraceMs:2000,onMessage:m=>received.push(m)};
 },turn.relay);
 return page;
}
async function checkSelected(page){
 await page.waitForFunction(async()=>{
  const p=await room.getSelectedIcePath();
  return p?.kind==="relay"&&p.local==="relay"&&p.remote==="relay"&&p.localRelayProtocol==="tls";
 },null,{timeout:8000});
 const value=await page.evaluate(()=>room.getSelectedIcePath());
 assert.deepEqual(value,{kind:"relay",local:"relay",remote:"relay",localRelayProtocol:"tls"});
}
async function waitCount(page,n){await page.waitForFunction(n=>received.length===n,n,{timeout:10000});}
try{
 await new Promise((res,rej)=>{server.once("error",rej);server.listen(0,"127.0.0.1",res);});
 const origin="http://127.0.0.1:"+server.address().port;
 worker=await createLocalWorkerFixture(origin);
 turn=await createLocalTurnFixture();
 browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath,
  env:{PATH:process.env.PATH,HOME:turn.home},args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 await Promise.all(rooms.map(async record=>{
  [record.owner,record.guest]=await Promise.all([newPeer(record,false,origin),newPeer(record,true,origin)]);
 }));
 // Both providers allocate independent slots before either guest joins.
 await Promise.all(rooms.map(async record=>{
  record.invite=await record.owner.evaluate(async()=>{
   globalThis.room=await sdk.createBrowserOwnerPeerRoom(options);return room.invite;
  });
 }));
 assert.ok(rooms[0].invite.connectionId!==rooms[1].invite.connectionId,"Independent room identifiers required.");
 assert.ok(rooms[0].invite.invitation!==rooms[1].invite.invitation,"Independent encryption invitations required.");
 for(const [one,other] of [[rooms[0],rooms[1]],[rooms[1],rooms[0]]]){
  await assertDenied("poll",other.invite.connectionId,one.ownerCap.token);
  await assertDenied("join",other.invite.connectionId,one.invite.ticket);
 }
 console.log("PASS independent mailbox IDs and cross-room capability/ticket denial (403) before join");
 await Promise.all(rooms.map(record=>record.guest.evaluate(async invite=>{
  globalThis.room=await sdk.joinBrowserGuestPeerRoom(invite,options);
 },record.invite)));
 const allPages=rooms.flatMap(record=>[record.owner,record.guest]);
 await Promise.all(allPages.map(page=>page.waitForFunction(()=>room.state==="ready",null,{timeout:18000})));
 const retirementDeadline=Date.now()+5000;
 while(!rooms.every(record=>record.retired)&&Date.now()<retirementDeadline)await delay(30);
 assert.ok(rooms.every(record=>record.retired),"Both owner mailbox deletions must be confirmed.");
 for(const record of rooms){
  await assertDenied("poll",record.invite.connectionId,record.ownerCap.token);
  await assertDenied("poll",record.invite.connectionId,record.guestCap.token);
  await assertDenied("join",record.invite.connectionId,record.invite.ticket);
 }
 await Promise.all(allPages.map(checkSelected));
 console.log("PASS two active rooms with retired signaling mailboxes, four actual selected relay-to-relay TLS paths");
 const beforeMessages=worker.bodies.length;
 const payloads=["owner-a-only","guest-a-only","owner-b-only","guest-b-only","room-b-survives-a-close"];
 await Promise.all(rooms.flatMap((record,i)=>[
  record.owner.evaluate(text=>room.send(text),payloads[2*i]),
  record.guest.evaluate(text=>room.send(text),payloads[2*i+1]),
 ]));
 await Promise.all(allPages.map(page=>waitCount(page,1)));
 for(const [i,record] of rooms.entries()){
  assert.deepEqual(await record.owner.evaluate(()=>received),[{text:payloads[2*i+1],sender:"guest"}]);
  assert.deepEqual(await record.guest.evaluate(()=>received),[{text:payloads[2*i],sender:"owner"}]);
 }
 assert.equal(worker.bodies.length,beforeMessages,"Application traffic must not use the signaling HTTP provider.");
 console.log("PASS bidirectional encrypted payloads stay in their own room; no signaling HTTP calls during application sends");
 await rooms[0].owner.evaluate(()=>room.close());
 await rooms[0].guest.waitForFunction(()=>room.state==="closed",null,{timeout:10000});
 for(const page of [rooms[0].owner,rooms[0].guest]){
  assert.equal(await page.evaluate(()=>room.state),"closed");
  assert.equal(await page.evaluate(()=>room.getSelectedIcePath()),null);
 }
 for(const page of [rooms[1].owner,rooms[1].guest]){
  assert.equal(await page.evaluate(()=>room.state),"ready");await checkSelected(page);
 }
 await rooms[1].owner.evaluate(text=>room.send(text),payloads[4]);
 await waitCount(rooms[1].guest,2);
 assert.deepEqual(await rooms[1].guest.evaluate(()=>received),[{text:payloads[2],sender:"owner"},{text:payloads[4],sender:"owner"}]);
 assert.deepEqual(await rooms[1].owner.evaluate(()=>received),[{text:payloads[3],sender:"guest"}]);
 assert.deepEqual(await rooms[0].guest.evaluate(()=>received),[{text:payloads[0],sender:"owner"}]);
 assert.deepEqual(await rooms[0].owner.evaluate(()=>received),[{text:payloads[1],sender:"guest"}]);
 console.log("PASS closing room A closes only its guest; room B stays ready on TLS relay and receives another message");
 await rooms[1].owner.evaluate(()=>room.close());
 await rooms[1].guest.waitForFunction(()=>room.state==="closed",null,{timeout:10000});
 for(const record of rooms){
  assert.deepEqual(record.published.map(d=>d.type),["offer","answer"]);
  for(const {sdp} of record.published){
   const candidates=[...sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\w+)/gm)];
   assert.ok(candidates.length&&candidates.every(([,host,kind])=>(host==="127.0.0.1"||host==="::1")&&kind==="relay"));
  }
  await assertDenied("poll",record.invite.connectionId,record.ownerCap.token);
 }
 for(const body of worker.bodies){
  const data=JSON.parse(body);
  assert.ok(Object.keys(data).every(k=>["connectionId","description"].includes(k)));
  if(data.description)assert.deepEqual(Object.keys(data.description).sort(),["sdp","type"]);
 }
 const wire=worker.bodies.join("");
 for(const privateValue of [...payloads,worker.operator,...turn.privateValues,...rooms.flatMap(record=>[
  record.invite.invitation,record.invite.ticket,record.ownerCap.token,record.guestCap.token])]){
  assert.ok(!wire.includes(privateValue),"Signaling body must not expose private values.");
 }
 console.log("PASS real local Chromium four contexts, two independent TLS TURN encrypted rooms, local Workerd SQLite SDP-only signaling");
}finally{
 try{await Promise.allSettled(contexts.map(context=>context.close()));await browser?.close();}
 finally{
  try{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await worker?.dispose();}
  finally{await turn?.dispose();}
 }
}
console.log("PASS local browser, worker and TURN fixture cleanup");
