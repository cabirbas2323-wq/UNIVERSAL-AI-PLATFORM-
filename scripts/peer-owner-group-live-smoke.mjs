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
const files=new Set(["peer-owner-group.js","peer-browser-room.js","peer-ice-config.js","peer-ice-path.js","peer-browser-session.js","peer-webcrypto.js","peer-negotiation.js","peer-sdp.js"]);
const server=createServer(async(req,res)=>{
 try{
  if(req.method!=="GET"){res.writeHead(405).end();return;}
  if(req.url==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end("<!doctype html><title>Local owner group RTC test</title>");return;}
  const match=/^\/lib\/([a-z-]+\.js)$/.exec(req.url??"");
  if(!match||!files.has(match[1])){res.writeHead(404).end();return;}
  res.writeHead(200,{"content-type":"text/javascript; charset=utf-8","cache-control":"no-store"}).end(await readFile(resolve(root,match[1])));
 }catch{res.writeHead(500).end();}
});
let provider=new InMemorySignalingProvider(),guestProvider=provider,workerFixture;
const published=[],ownerCapabilities=[],guestCapabilities=[],retiredOwners=new Set();
async function signal(asGuest,method,...args){
 const selected=asGuest?guestProvider:provider;
 switch(method){
  case "create":{
   if(asGuest)throw Error("Guest cannot provision");
   const result=await selected.create();ownerCapabilities.push(result.owner);return result;
  }
  case "join":{const result=await selected.join(args[0]);guestCapabilities.push(result);return result;}
  case "publish":published.push(args[1]);return selected.publish(args[0],args[1]);
  case "poll":return selected.poll(args[0]);
  case "close":{
   await selected.close(args[0]);
   if(!asGuest)retiredOwners.add(args[0].connectionId);
   return;
  }
  default:throw Error("Unknown signaling method");
 }
}
let browser,turnFixture;const contexts=[];
try{
 await new Promise((res,rej)=>{server.once("error",rej);server.listen(0,"127.0.0.1",res);});
 const port=server.address().port;
 if(process.env.UAP_LOCAL_WORKER==="1"){
  workerFixture=await(await import("./cloudflare-local-runtime-smoke.mjs")).createLocalWorkerFixture("http://127.0.0.1:"+port);
  provider=workerFixture.host;guestProvider=workerFixture.guest;
 }
 if(process.env.UAP_LOCAL_TURN==="1")turnFixture=await(await import("./peer-local-turn-fixture.mjs")).createLocalTurnFixture();
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:executablePath||undefined,
  ...(turnFixture?{env:{PATH:process.env.PATH,HOME:turnFixture.home}}:{}),
  args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 const pages=[];
 for(let i=0;i<4;i++){
  const context=await browser.newContext({permissions:["microphone"]});contexts.push(context);
  const page=await context.newPage();pages.push(page);
  await page.exposeFunction("localSignal",(method,...args)=>signal(i!==0,method,...args));
  await page.goto("http://127.0.0.1:"+port+"/");
  await page.evaluate(async ({rtcConfig,relayExpiresAt,outageRegression})=>{
   globalThis.sdk=await import("/lib/peer-browser-room.js");
   globalThis.messages=[];
   const call=method=>(...args)=>globalThis.localSignal(method,...args);
   globalThis.signaling={create:call("create"),join:call("join"),publish:call("publish"),poll:call("poll"),close:call("close")};
   globalThis.peers=[];
   // Controlled browser state notification on a real local peer. Native
   // channel stays open during the temporary outage, so this is NOT WAN failover.
   const Native=RTCPeerConnection,forced=new WeakSet();
   const Peer=outageRegression?class extends Native{
     get connectionState(){return forced.has(this)?"disconnected":super.connectionState;}
   }:Native;
   if(outageRegression)globalThis.fixtureGroupOutage=(index,active)=>{
     const peer=peers[index];if(!peer)throw Error("Missing local peer fixture");
     if(active)forced.add(peer);else forced.delete(peer);
     peer.dispatchEvent(new Event("connectionstatechange"));
   };
   globalThis.roomOptions={rtcConfig,relayExpiresAt,rtcFactory:config=>{const peer=new Peer(config);peers.push(peer);return peer;},
    timeoutMs:15000,disconnectGraceMs:outageRegression?5000:2000};
  },{rtcConfig:turnFixture?.rtcConfig??{iceServers:[]},relayExpiresAt:turnFixture?.relay.expiresAt,outageRegression:process.env.UAP_GROUP_OUTAGE_REGRESSION==="1"});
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
 // Owner retirement is asynchronous. Wait for confirmed local close rather
 // than interpreting any generic poll error as successful mailbox retirement.
 const retirementDeadline=Date.now()+5000;
 while(retiredOwners.size!==3&&Date.now()<retirementDeadline)await new Promise(r=>setTimeout(r,30));
 assert.equal(retiredOwners.size,3,"all established owner mailboxes must retire before application traffic");
 assert.equal(ownerCapabilities.length,3);assert.equal(guestCapabilities.length,3);
 for(const cap of ownerCapabilities)await assert.rejects(()=>provider.poll(cap));
 for(const cap of guestCapabilities)await assert.rejects(()=>guestProvider.poll(cap));
 for(const {invite} of invites)await assert.rejects(()=>guestProvider.join({connectionId:invite.connectionId,ticket:invite.ticket}));
 if(workerFixture){
  // In real local Workerd, check the exact denial code, not just client error.
  for(const cap of [...ownerCapabilities,...guestCapabilities]){
   const response=await workerFixture.worker.dispatchFetch(workerFixture.origin+"/v1/signaling/poll",{method:"POST",
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+cap.token},body:JSON.stringify({connectionId:cap.connectionId})});
   assert.equal(response.status,403);
  }
 }
 assert.equal(await owner.evaluate(()=>group.list().every(m=>m.state==="ready")),true);
 assert.ok((await Promise.all(guests.map(p=>p.evaluate(()=>room.state)))).every(s=>s==="ready"));
 console.log("PASS 3 signaling mailboxes retired and old capabilities rejected before local application traffic");
 if(turnFixture){
  // SDP relay candidates alone are not proof of actual usage: inspect the
  // selected successful pair on all six live RTCPeerConnections.
  const selected=await Promise.all(pages.map(page=>page.evaluate(async()=>Promise.all(peers.map(async peer=>{
   const stats=await peer.getStats();
   const transport=[...stats.values()].find(s=>s.type==="transport"&&s.selectedCandidatePairId);
   const pair=stats.get(transport?.selectedCandidatePairId);
   const local=stats.get(pair?.localCandidateId),remote=stats.get(pair?.remoteCandidateId);
   return {state:pair?.state,local:local?.candidateType,remote:remote?.candidateType,relayProtocol:local?.relayProtocol};
  })))));
  assert.deepEqual(selected.map(list=>list.length),[3,1,1,1]);
  for(const pair of selected.flat())assert.deepEqual(pair,{state:"succeeded",local:"relay",remote:"relay",relayProtocol:"tls"});
  console.log("PASS all six selected ICE pairs are successful relay-to-relay, actual local TLS TURN transport");
 }

 assert.deepEqual(await owner.evaluate(()=>group.send(["c"],"guest-c-only")),[{memberId:"c",status:"transport_accepted"}]);
 await guests[2].waitForFunction(()=>messages.length===1,null,{timeout:10000});
 assert.deepEqual(await guests[0].evaluate(()=>messages),[]);
 assert.deepEqual(await guests[1].evaluate(()=>messages),[]);
 assert.deepEqual(await owner.evaluate(()=>group.send(["a","b","c"],"group-broadcast")),ids.map(memberId=>({memberId,status:"transport_accepted"})));
 await Promise.all(guests.map((p,i)=>p.waitForFunction(n=>messages.length===n,i===2?2:1,{timeout:10000})));
 await guests[1].evaluate(()=>room.send("guest-b-private"));
 await owner.waitForFunction(()=>messages.length===1,null,{timeout:10000});
 assert.deepEqual(await owner.evaluate(()=>messages),[{memberId:"b",text:"guest-b-private"}]);
 await owner.evaluate(()=>group.remove("b"));await guests[1].waitForFunction(()=>room.state==="closed",null,{timeout:10000});
 assert.deepEqual(await owner.evaluate(()=>group.list().map(m=>m.memberId)),["a","c"]);
 const next=await owner.evaluate(()=>group.send(["a","b","c"],"after-revoke"));
 assert.deepEqual(next,[{memberId:"a",status:"transport_accepted"},{memberId:"b",status:"not_ready"},{memberId:"c",status:"transport_accepted"}]);
 await Promise.all([guests[0].waitForFunction(()=>messages.length===2,null,{timeout:10000}),guests[2].waitForFunction(()=>messages.length===3,null,{timeout:10000})]);
 assert.deepEqual(await guests[1].evaluate(()=>messages),[{text:"group-broadcast",sender:"owner"}]);
 const expected=[{text:"group-broadcast",sender:"owner"},{text:"after-revoke",sender:"owner"}];
 assert.deepEqual(await guests[0].evaluate(()=>messages),expected);
 assert.deepEqual(await guests[2].evaluate(()=>messages),[{text:"guest-c-only",sender:"owner"},...expected]);
 if(process.env.UAP_GROUP_OUTAGE_REGRESSION==="1"){
   // a and c remain after explicit b revocation. Both actual channels are
   // established and signaling mailboxes already retired.
   await owner.waitForFunction(async()=>!!await group.getSelectedIcePath("a"),null,{timeout:5000});
   const bodyCount=workerFixture?.bodies.length;
   await owner.evaluate(()=>fixtureGroupOutage(0,true));
   await owner.waitForFunction(()=>group.list().some(m=>m.memberId==="a"&&m.state==="reconnecting"),null,{timeout:3000});
   assert.deepEqual(await owner.evaluate(()=>group.list()),[{memberId:"a",state:"reconnecting"},{memberId:"c",state:"ready"}]);
   assert.equal(await owner.evaluate(()=>group.getSelectedIcePath("a")),null);
   assert.deepEqual(await owner.evaluate(()=>group.send(["a","c"],"outage-c-only")),
     [{memberId:"a",status:"not_ready"},{memberId:"c",status:"transport_accepted"}]);
   await guests[2].waitForFunction(()=>messages.length===4,null,{timeout:2000});
   assert.equal(await guests[0].evaluate(()=>messages.length),2,"unavailable peer received no application payload");
   await owner.evaluate(()=>fixtureGroupOutage(0,false));
   await owner.waitForFunction(()=>group.list().some(m=>m.memberId==="a"&&m.state==="ready"),null,{timeout:3000});
   await owner.waitForFunction(async()=>!!await group.getSelectedIcePath("a"),null,{timeout:5000});
   assert.deepEqual(await owner.evaluate(()=>group.send(["a"],"after-recover-a")),[{memberId:"a",status:"transport_accepted"}]);
   await guests[0].waitForFunction(()=>messages.length===3,null,{timeout:3000});
   assert.equal(await guests[0].evaluate(()=>messages.at(-1).text),"after-recover-a");
   assert.equal(await guests[2].evaluate(()=>messages.length),4);
   if(workerFixture)assert.equal(workerFixture.bodies.length,bodyCount,"no new signaling during temporary outage/recovery or application traffic");
   assert.equal(ownerCapabilities.length,3,"same room pair, no new invite");
   // Persistent synthetic outage now runs past the actual negotiation grace
   // timer. Only that pair closes; remaining guest retains a real channel.
   await owner.evaluate(()=>fixtureGroupOutage(0,true));
   await owner.waitForFunction(()=>group.list().some(m=>m.memberId==="a"&&m.state==="reconnecting"),null,{timeout:3000});
   await owner.waitForFunction(()=>!group.list().some(m=>m.memberId==="a"),null,{timeout:12000});
   await guests[0].waitForFunction(()=>room.state==="closed",null,{timeout:12000});
   assert.deepEqual(await owner.evaluate(()=>group.list()),[{memberId:"c",state:"ready"}]);
   assert.deepEqual(await owner.evaluate(()=>group.send(["a","c"],"after-expiry-c")),
     [{memberId:"a",status:"not_ready"},{memberId:"c",status:"transport_accepted"}]);
   await guests[2].waitForFunction(()=>messages.length===5,null,{timeout:3000});
   assert.equal(await guests[2].evaluate(()=>messages.at(-1).text),"after-expiry-c");
   assert.equal(ownerCapabilities.length,3);
   console.log("PASS synthetic browser outage on real local group: unavailable peer blocked/path null, other peer live, recovery same pair without signaling, grace expiry closes only affected guest");
 }
 assert.equal(published.length,6);
 for(const d of published){
  const candidates=[...d.sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\w+)/gm)];
  assert.ok(candidates.length&&candidates.every(([,host,kind])=>(host==="127.0.0.1"||host==="::1")&&(!turnFixture||kind==="relay")));
 }
 const wire=JSON.stringify(published);
 const privateValues=["group-broadcast","after-revoke","guest-b-private","guest-c-only","outage-c-only","after-recover-a","after-expiry-c",...invites.map(i=>i.invite.invitation),...(turnFixture?.privateValues??[])];
 for(const value of privateValues)assert.ok(!wire.includes(value));
 if(workerFixture){
  for(const body of workerFixture.bodies){
   const data=JSON.parse(body);assert.ok(Object.keys(data).every(k=>["connectionId","description"].includes(k)));
   if(data.description)assert.deepEqual(Object.keys(data.description).sort(),["sdp","type"]);
  }
  const bodyWire=workerFixture.bodies.join("");
  for(const value of [...privateValues,workerFixture.operator,...ownerCapabilities.map(c=>c.token),...guestCapabilities.map(c=>c.token),...invites.map(i=>i.invite.ticket)]){
   assert.ok(!bodyWire.includes(value));
  }
 }
 await owner.evaluate(()=>group.close());
 await Promise.all([guests[0],guests[2]].map(p=>p.waitForFunction(()=>room.state==="closed",null,{timeout:10000})));
 for(const cap of ownerCapabilities)await assert.rejects(()=>provider.poll(cap));
 assert.equal(ownerCapabilities.length,3);
 console.log("PASS real local Chromium 4 contexts, 3 independent encrypted pairs, default adaptive polling, explicit owner fanout, selected guest payload isolation, private guest message, one-peer revoke and owner-all-close; signaling SDP only, loopback ICE"+(workerFixture?" via actual local workerd/SQLite DO":" via in-memory signaling")+(turnFixture?" + TLS TURN relay-only":""));
}finally{
 try{
  await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();
 }finally{
  try{
   server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
   await workerFixture?.dispose();
  }finally{await turnFixture?.dispose();}
 }
}
