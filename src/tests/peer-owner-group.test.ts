import assert from "node:assert/strict";
import {test} from "node:test";
import {BrowserOwnerPeerGroup} from "../collaboration/peer-owner-group.js";
import type {BrowserOwnerPeerRoom,BrowserRoomOptions} from "../collaboration/peer-browser-room.js";
import type {SignalingProvider} from "../collaboration/signaling.js";
import type {SelectedPeerIcePath} from "../collaboration/peer-ice-path.js";
const fakeSignaling={} as SignalingProvider;
function fixture(getPath:()=>Promise<SelectedPeerIcePath|null>=async()=>null){
 const entries:{opts:BrowserRoomOptions;room:BrowserOwnerPeerRoom;sent:string[];ready:()=>void;closeCount:()=>number;failSend:(v:boolean)=>void;releaseSend:()=>void;blockSend:()=>void}[]=[];
 const messages:{memberId:string;text:string}[]=[];
 const states:{memberId:string;state:string}[]=[];
 const group=new BrowserOwnerPeerGroup({maxMembers:3,onGuestMessage:m=>messages.push({...m}),onMemberState:m=>states.push({...m}),createOwner:async opts=>{
   let state:"connecting"|"ready"|"closed"="connecting",resolveReady:()=>void=()=>{},closed=0,fail=false,block=false,release:()=>void=()=>{};
   const sent:string[]=[];const ready=new Promise<void>(r=>{resolveReady=r;});
   const n=entries.length+1;
   const room:BrowserOwnerPeerRoom={role:"owner",get state(){return state},ready,invite:{v:1,connectionId:String(n).repeat(32),ticket:"t".repeat(43),invitation:"secret-"+n},signalingExpiresAt:9999,
      send:async text=>{if(fail)throw Error("transport");if(block)await new Promise<void>(r=>{release=r;});if(fail)throw Error("transport");sent.push(text);},
      getSelectedIcePath:getPath,close:async()=>{closed++;state="closed";opts.onState?.("closed");}};
   entries.push({opts,room,sent,ready:()=>{state="ready";resolveReady();},closeCount:()=>closed,failSend:v=>{fail=v;},blockSend:()=>{block=true;},releaseSend:()=>{release();block=false;}});
   return room;
 }});
 return {group,entries,messages,states};
}
test("owner creates separate invitations and explicitly fans out only to selected ready peers",async()=>{
 const f=fixture();
 const a=await f.group.invite("a",fakeSignaling),b=await f.group.invite("b",fakeSignaling);
 assert.notEqual(a.invite.invitation,b.invite.invitation);
 assert.doesNotMatch(JSON.stringify(f.group.list()),/secret|ticket/);
 assert.deepEqual(await f.group.send(["a"],"before ready"),[{memberId:"a",status:"not_ready"}]);
 f.entries[0].ready();f.entries[1].ready();await Promise.resolve();
 assert.deepEqual(await f.group.send(["b"],"hello"),[{memberId:"b",status:"transport_accepted"}]);
 assert.deepEqual(f.entries[0].sent,[]);assert.deepEqual(f.entries[1].sent,["hello"]);
 assert.deepEqual(await f.group.send(["a","b"],"both"),[{memberId:"a",status:"transport_accepted"},{memberId:"b",status:"transport_accepted"}]);
 await f.group.close();
});
test("guest sender identity comes only from paired channel; never automatically forwarded",async()=>{
 const f=fixture();await f.group.invite("a",fakeSignaling);await f.group.invite("b",fakeSignaling);
 for(const e of f.entries)e.ready();await Promise.resolve();
 f.entries[0].opts.onMessage({sender:"guest",text:"I claim to be b"});
 f.entries[1].opts.onMessage({sender:"owner",text:"forged"});
 assert.deepEqual(f.messages,[{memberId:"a",text:"I claim to be b"}]);assert.deepEqual(f.entries.map(e=>e.sent),[[],[]]);
 await f.group.remove("a");f.entries[0].opts.onMessage({sender:"guest",text:"late"});assert.equal(f.messages.length,1);
 assert.equal(f.entries[1].closeCount(),0);await f.group.close();
});
test("fanout reports partial failure, duplicate recipients and peer busy independently",async()=>{
 const f=fixture();await f.group.invite("a",fakeSignaling);await f.group.invite("b",fakeSignaling);
 for(const e of f.entries)e.ready();await Promise.resolve();
 f.entries[0].failSend(true);assert.deepEqual(await f.group.send(["a","b"],"message"),[{memberId:"a",status:"failed"},{memberId:"b",status:"transport_accepted"}]);
 await assert.rejects(()=>f.group.send(["a","a"],"message"),/unique/);
 f.entries[1].blockSend();const pending=f.group.send(["b"],"pending");
 assert.deepEqual(await f.group.send(["b"],"racing"),[{memberId:"b",status:"busy"}]);
 await f.group.remove("b");f.entries[1].releaseSend();assert.deepEqual(await pending,[{memberId:"b",status:"closed"}]);
 await f.group.close();
});
test("capacity, duplicate IDs and owner closure are fail-closed; all live peers retire",async()=>{
 const f=fixture();await f.group.invite("a",fakeSignaling);await f.group.invite("b",fakeSignaling);await f.group.invite("c",fakeSignaling);
 await assert.rejects(()=>f.group.invite("a",fakeSignaling));await assert.rejects(()=>f.group.invite("d",fakeSignaling));
 await f.group.close();assert.equal(f.group.closed,true);assert.deepEqual(f.entries.map(e=>e.closeCount()),[1,1,1]);
 assert.deepEqual(f.group.list(),[]);await f.group.close();assert.deepEqual(f.entries.map(e=>e.closeCount()),[1,1,1]);
 await assert.rejects(()=>f.group.invite("d",fakeSignaling));
});
test("owner close aborts pending invite; late result is closed and invitation is never returned",async()=>{
 let release:(r:BrowserOwnerPeerRoom)=>void=()=>{},signal:AbortSignal|undefined,closes=0;
 const group=new BrowserOwnerPeerGroup({onGuestMessage:()=>{},createOwner:opts=>{signal=opts.signal;return new Promise(r=>release=r);}});
 const pending=group.invite("a",fakeSignaling);await group.close();assert.equal(signal?.aborted,true);
 release({role:"owner",state:"ready",ready:Promise.resolve(),invite:{v:1,connectionId:"z",ticket:"z",invitation:"z"},signalingExpiresAt:1,send:async()=>{},close:async()=>{closes++;}});
 await assert.rejects(()=>pending);assert.equal(closes,1);assert.deepEqual(group.list(),[]);
});
test("owner close attempts every peer even when one cleanup throws",async()=>{
 let count=0,created=0;
 const group=new BrowserOwnerPeerGroup({onGuestMessage:()=>{},createOwner:async()=>{
   const fail=created++===0;
   return {role:"owner",state:"ready",ready:Promise.resolve(),invite:{v:1,connectionId:"z",ticket:"z",invitation:"z"},signalingExpiresAt:1,send:async()=>{},close:async()=>{count++;if(fail)throw Error("cleanup");}};
 }});
 await group.invite("a",fakeSignaling);await group.invite("b",fakeSignaling);
 await assert.rejects(()=>group.close(),/cleanups could not be confirmed/);
 assert.equal(count,2);assert.equal(group.closed,true);assert.deepEqual(group.list(),[]);
});
test("removed pending invites retain capacity and identity until late provider work is closed",async()=>{
 let release:(r:BrowserOwnerPeerRoom)=>void=()=>{},calls=0,closes=0;
 const room:BrowserOwnerPeerRoom={role:"owner",state:"ready",ready:Promise.resolve(),invite:{v:1,connectionId:"z",ticket:"z",invitation:"z"},signalingExpiresAt:1,send:async()=>{},close:async()=>{closes++;}};
 const group=new BrowserOwnerPeerGroup({maxMembers:1,onGuestMessage:()=>{},createOwner:()=>{
   calls++;return calls===1?new Promise(r=>release=r):Promise.resolve(room);
 }});
 const pending=group.invite("old",fakeSignaling);
 assert.equal(await group.remove("old"),true);assert.deepEqual(group.list(),[]);
 await assert.rejects(()=>group.invite("new",fakeSignaling));
 await assert.rejects(()=>group.invite("old",fakeSignaling));
 assert.equal(calls,1);
 release(room);await assert.rejects(()=>pending);
 assert.equal(closes,1);
 await group.invite("new",fakeSignaling);assert.equal(calls,2);
 await group.close();
});
test("removed ready peer retains capacity until its asynchronous transport cleanup settles",async()=>{
 let release:()=>void=()=>{},calls=0;
 const group=new BrowserOwnerPeerGroup({maxMembers:1,onGuestMessage:()=>{},createOwner:async()=>{
   const first=++calls===1;
   return {role:"owner",state:"ready",ready:Promise.resolve(),invite:{v:1,connectionId:"z",ticket:"z",invitation:"z"},signalingExpiresAt:1,send:async()=>{},close:async()=>{if(first)await new Promise<void>(r=>release=r);}};
 }});
 await group.invite("old",fakeSignaling);
 const removed=group.remove("old");await Promise.resolve();assert.deepEqual(group.list(),[]);
 await assert.rejects(()=>group.invite("new",fakeSignaling));
 await assert.rejects(()=>group.invite("old",fakeSignaling));assert.equal(calls,1);
 release();assert.equal(await removed,true);
 await group.invite("new",fakeSignaling);assert.equal(calls,2);await group.close();
});

test("temporary group member outage never authorizes pre-auth send, preserves other peer and recovers same member",async()=>{
 const f=fixture();await f.group.invite("a",fakeSignaling);await f.group.invite("b",fakeSignaling);
 const [a,b]=f.entries;
 a.opts.onTransportAvailability?.(false);
 a.opts.onMessage({sender:"guest",text:"pre-auth denied"});
 assert.deepEqual(f.messages,[]);
 a.opts.onTransportAvailability?.(true);
 assert.equal(f.group.list()[0].state,"connecting","ICE recovery is not authentication");
 a.opts.onTransportAvailability?.(false);a.ready();b.ready();await Promise.resolve();
 assert.deepEqual(f.group.list(),[{memberId:"a",state:"reconnecting"},{memberId:"b",state:"ready"}]);
 assert.deepEqual(await f.group.send(["a","b"],"only available"),[{memberId:"a",status:"not_ready"},{memberId:"b",status:"transport_accepted"}]);
 assert.deepEqual(a.sent,[]);assert.deepEqual(b.sent,["only available"]);
 a.opts.onMessage({sender:"guest",text:"authenticated queued inbound"});
 assert.deepEqual(f.messages,[{memberId:"a",text:"authenticated queued inbound"}]);
 assert.deepEqual(b.sent,["only available"],"no guest relay");
 const events=f.states.length;a.opts.onTransportAvailability?.(false);assert.equal(f.states.length,events);
 assert.equal(a.closeCount(),0);a.opts.onTransportAvailability?.(true);
 assert.deepEqual(f.group.list(),[{memberId:"a",state:"ready"},{memberId:"b",state:"ready"}]);
 assert.deepEqual(await f.group.send(["a"],"fresh explicit"),[{memberId:"a",status:"transport_accepted"}]);
 assert.deepEqual(a.sent,["fresh explicit"],"unavailable text was not queued/retried");
 a.opts.onTransportAvailability?.(false);await f.group.remove("a");
 a.opts.onTransportAvailability?.(true);a.opts.onMessage({sender:"guest",text:"retired"});
 assert.deepEqual(f.group.list(),[{memberId:"b",state:"ready"}]);assert.equal(f.messages.length,1);
 await f.group.close();assert.equal(b.closeCount(),1);
});

test("in-flight local acceptance and outage failure are distinct; no remote delivery claim, no replay",async()=>{
 const f=fixture();await f.group.invite("a",fakeSignaling);const a=f.entries[0];a.ready();await Promise.resolve();
 a.blockSend();const accepted=f.group.send(["a"],"accepted before outage");
 a.opts.onTransportAvailability?.(false);a.releaseSend();
 assert.deepEqual(await accepted,[{memberId:"a",status:"transport_accepted"}],"room resolved local transport acceptance");
 assert.deepEqual(await f.group.send(["a"],"unavailable"),[{memberId:"a",status:"not_ready"}]);
 a.opts.onTransportAvailability?.(true);a.blockSend();const failed=f.group.send(["a"],"interrupted");
 a.opts.onTransportAvailability?.(false);a.failSend(true);a.releaseSend();
 assert.deepEqual(await failed,[{memberId:"a",status:"not_ready"}]);
 a.failSend(false);a.opts.onTransportAvailability?.(true);
 assert.deepEqual(a.sent,["accepted before outage"]);await f.group.close();
});

test("outage invalidates in-flight selected path even after rapid same-member recovery; closed member cannot resurrect",async()=>{
 const direct:SelectedPeerIcePath={kind:"direct",local:"host",remote:"host",localRelayProtocol:null};
 const relay:SelectedPeerIcePath={kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"};
 let reads=0,release:(value:SelectedPeerIcePath)=>void=()=>{};
 const slow=new Promise<SelectedPeerIcePath>(r=>release=r);
 const f=fixture(()=>++reads===1?slow:Promise.resolve(relay));
 await f.group.invite("a",fakeSignaling);const a=f.entries[0];a.ready();await Promise.resolve();
 const old=f.group.getSelectedIcePath("a");
 a.opts.onTransportAvailability?.(false);assert.equal(await f.group.getSelectedIcePath("a"),null);assert.equal(reads,1);
 a.opts.onTransportAvailability?.(true);assert.deepEqual(await f.group.getSelectedIcePath("a"),relay);
 release(direct);assert.equal(await old,null,"stale path rejected across availability epoch");
 a.opts.onTransportAvailability?.(false);a.opts.onState?.("closed","transport");await Promise.resolve();
 assert.deepEqual(f.group.list(),[]);a.opts.onTransportAvailability?.(true);assert.deepEqual(f.group.list(),[]);
 assert.equal(await f.group.getSelectedIcePath("a"),null);await f.group.close();
});

test("configured TURN group closes all members at local expiry; pending send/invite cannot claim success",async t=>{
 const expiry=Date.now()+30_000;let clock=Date.now(),closed=0,created=0,releaseSend!:()=>void,releaseInvite!:(room:BrowserOwnerPeerRoom)=>void;
 t.mock.method(Date,"now",()=>clock);
 const messages:string[]=[];
 const makeRoom=(opts:BrowserRoomOptions):BrowserOwnerPeerRoom=>({role:"owner",state:"ready",ready:Promise.resolve(),invite:{v:1,connectionId:"id",ticket:"ticket",invitation:"fixture"},signalingExpiresAt:1,send:async()=>new Promise<void>(r=>releaseSend=r),close:async()=>{closed++;opts.onState?.("closed");}});
 const options:BrowserRoomOptions[]=[];
 const group=new BrowserOwnerPeerGroup({roomOptions:{rtcConfig:{iceServers:[{urls:"turns:local.invalid:5349?transport=tcp"}]},relayExpiresAt:expiry},
 onGuestMessage:m=>messages.push(m.text),createOwner:opts=>{options.push(opts);return ++created===3?new Promise(r=>releaseInvite=r):Promise.resolve(makeRoom(opts));}});
 try{
  await group.invite("a",fakeSignaling);await group.invite("b",fakeSignaling);await Promise.resolve();
  const pending=group.send(["a"],"pending");const invite=group.invite("c",fakeSignaling);
  clock=expiry;
  assert.equal(group.closed,true);assert.deepEqual(group.list(),[]);
  options[0].onMessage({sender:"guest",text:"late"});
  releaseSend();releaseInvite(makeRoom(options[2]));
  assert.deepEqual(await pending,[{memberId:"a",status:"closed"}]);await assert.rejects(invite);
  await group.close();assert.equal(closed,3);assert.deepEqual(messages,[]);
  await assert.rejects(group.invite("d",fakeSignaling));assert.equal(created,3);
 }finally{await group.close();}
});
