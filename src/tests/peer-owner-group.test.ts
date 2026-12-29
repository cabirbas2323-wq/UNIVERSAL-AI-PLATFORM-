import assert from "node:assert/strict";
import {test} from "node:test";
import {BrowserOwnerPeerGroup} from "../collaboration/peer-owner-group.js";
import type {BrowserOwnerPeerRoom,BrowserRoomOptions} from "../collaboration/peer-browser-room.js";
import type {SignalingProvider} from "../collaboration/signaling.js";
const fakeSignaling={} as SignalingProvider;
function fixture(){
 const entries:{opts:BrowserRoomOptions;room:BrowserOwnerPeerRoom;sent:string[];ready:()=>void;closeCount:()=>number;failSend:(v:boolean)=>void;releaseSend:()=>void;blockSend:()=>void}[]=[];
 const messages:{memberId:string;text:string}[]=[];
 const group=new BrowserOwnerPeerGroup({maxMembers:3,onGuestMessage:m=>messages.push({...m}),createOwner:async opts=>{
   let state:"connecting"|"ready"|"closed"="connecting",resolveReady:()=>void=()=>{},closed=0,fail=false,block=false,release:()=>void=()=>{};
   const sent:string[]=[];const ready=new Promise<void>(r=>{resolveReady=r;});
   const n=entries.length+1;
   const room:BrowserOwnerPeerRoom={role:"owner",get state(){return state},ready,invite:{v:1,connectionId:String(n).repeat(32),ticket:"t".repeat(43),invitation:"secret-"+n},signalingExpiresAt:9999,
      send:async text=>{if(fail)throw Error("transport");if(block)await new Promise<void>(r=>{release=r;});sent.push(text);},
      close:async()=>{closed++;state="closed";opts.onState?.("closed");}};
   entries.push({opts,room,sent,ready:()=>{state="ready";resolveReady();},closeCount:()=>closed,failSend:v=>{fail=v;},blockSend:()=>{block=true;},releaseSend:()=>{release();block=false;}});
   return room;
 }});
 return {group,entries,messages};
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
