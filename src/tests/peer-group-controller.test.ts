import assert from "node:assert/strict";
import {test} from "node:test";
import {PeerGroupController} from "../collaboration/peer-group-controller.js";
import {BrowserOwnerPeerGroup,type OwnerGroupOptions} from "../collaboration/peer-owner-group.js";
import type {BrowserOwnerPeerRoom,BrowserRoomOptions} from "../collaboration/peer-browser-room.js";
import type {SignalingProvider} from "../collaboration/signaling.js";
import type {SelectedPeerIcePath} from "../collaboration/peer-ice-path.js";
const origin="https://signal.example",token="uapg1_"+"A".repeat(43);
function fixture(getPath:()=>Promise<SelectedPeerIcePath|null>=async()=>({kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"})){
 const provision:string[]=[],entries:{opts:BrowserRoomOptions;ready:()=>void;sent:string[];close:()=>number;fail:()=>void}[]=[];
 let groupOptions:OwnerGroupOptions;
 const controller=new PeerGroupController({provider:(_origin,secret)=>{
   if(secret)provision.push(secret);
   return {create:async()=>({owner:{connectionId:"a".repeat(32),token:"B".repeat(43)},join:{connectionId:"a".repeat(32),ticket:"C".repeat(43)},expiresAt:1000})} as SignalingProvider;
 },render:()=>{},createGroup:options=>{
   groupOptions=options;
   return new BrowserOwnerPeerGroup({...options,createOwner:async opts=>{
     await opts.signaling.create();
     // The wrapper never allows a second provisioning call.
     await assert.rejects(()=>opts.signaling.create(),/unavailable/);
     let state:"connecting"|"ready"|"closed"="connecting",resolve:()=>void=()=>{},closed=0,fail=false;
     const ready=new Promise<void>(r=>resolve=r),sent:string[]=[];
     const room:BrowserOwnerPeerRoom={role:"owner",get state(){return state},ready,invite:{v:1,connectionId:String(entries.length+1).repeat(32),ticket:"T".repeat(43),invitation:"invite-secret-"+entries.length},signalingExpiresAt:9999,
       send:async text=>{if(fail)throw Error("failure");sent.push(text);},getSelectedIcePath:getPath,close:async()=>{state="closed";closed++;}};
     entries.push({opts,ready:()=>{state="ready";resolve();},sent,close:()=>closed,fail:()=>{fail=true;}});
     return room;
   }});
 }});
 return {controller,entries,provision,options:()=>groupOptions!};
}
async function until(condition:()=>boolean){for(let i=0;i<300;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,5));}assert.fail("condition timed out");}
test("owner explicit invite holds a fixed HTTPS origin, provision used once and secrets removed on ready",async()=>{
 const f=fixture(),c=f.controller;
 assert.equal(await c.add("http://signal.example",token),null);
 assert.equal(await c.add(origin,"bad"),null);
 assert.equal(await c.add(origin,"A".repeat(43)),null,"public group UI rejects the reusable operator secret");
 assert.equal(f.provision.length,0);
 assert.equal(await c.add(origin,token),"misafir-1");
 assert.equal(JSON.parse(c.view.members[0].invite).origin,origin);
 assert.doesNotMatch(JSON.stringify(c.view),new RegExp(token));
 assert.equal(await c.add("https://other.example",token),null);
 assert.equal(f.provision.length,1);
 f.entries[0].ready();await Promise.resolve();
 assert.equal(c.view.members[0].state,"ready");assert.equal(c.view.members[0].invite,"");
 c.close();
});
test("only explicit ready recipients receive messages, guest inbound private and text is never forwarded",async()=>{
 const f=fixture(),c=f.controller;
 await c.add(origin,token);await c.add(origin,token);
 assert.equal(await c.send(["misafir-1"],"waiting"),false);
 f.entries.forEach(e=>e.ready());await Promise.resolve();
 assert.equal(await c.send([],"empty"),false);
 assert.equal(await c.send(["misafir-1","misafir-1"],"dupes"),false);
 assert.equal(await c.send(["misafir-2"],"second only"),true);
 assert.deepEqual(f.entries.map(e=>e.sent),[[],["second only"]]);
 f.entries[0].opts.onMessage({text:"<img src=x>",sender:"guest"});
 assert.equal(c.view.transcript.at(-1)?.text,"<img src=x>");
 assert.deepEqual(f.entries[1].sent,["second only"]);
 c.close();
});
test("partial result labels transport acceptance, per-peer revoke purges history and close clears all",async()=>{
 const f=fixture(),c=f.controller;
 await c.add(origin,token);await c.add(origin,token);
 f.entries.forEach(e=>e.ready());await Promise.resolve();f.entries[1].fail();
 assert.equal(await c.send(["misafir-1","misafir-2"],"message"),false);
 assert.deepEqual(c.view.results.map(x=>x.status),["transport_accepted","failed"]);
 assert.deepEqual(c.view.transcript.map(x=>x.memberId),["misafir-1"]);
 f.entries[1].opts.onMessage({text:"private",sender:"guest"});
 assert.equal(await c.remove("misafir-2"),true);
 assert.equal(f.entries[1].close(),1);
 assert.ok(c.view.transcript.every(x=>x.memberId!=="misafir-2"));
 c.close();await Promise.resolve();
 assert.deepEqual(c.view.members,[]);assert.deepEqual(c.view.transcript,[]);
 assert.deepEqual(c.view.results,[]);assert.equal(c.view.origin,"");
 await Promise.resolve();assert.equal(f.entries[0].close(),1);
});
test("stale invite resolving after close cannot update new group or expose secrets",async()=>{
 let release:(r:BrowserOwnerPeerRoom)=>void=()=>{},closed=0;
 const c=new PeerGroupController({provider:()=>({}) as SignalingProvider,render:()=>{},createGroup:options=>new BrowserOwnerPeerGroup({...options,createOwner:()=>new Promise(r=>release=r)})});
 const pending=c.add(origin,token);
 c.close();
 release({role:"owner",state:"ready",ready:Promise.resolve(),invite:{v:1,connectionId:"z",ticket:"z",invitation:"secret"},signalingExpiresAt:1,send:async()=>{},close:async()=>{closed++;}});
 assert.equal(await pending,null);assert.equal(closed,1);
 assert.equal(c.view.active,false);assert.doesNotMatch(JSON.stringify(c.view),/secret|signal.example/);
});
test("group host-only remains default; explicit temporary TLS TURN is local and fixed for every invite",async()=>{
 const f=fixture(),relay={url:"turns:relay.example:5349?transport=tcp",username:"temporary-user",credential:"private-turn-secret",expiresAt:Date.now()+10*60_000};
 assert.equal(await f.controller.add(origin,token,{mode:"direct-preferred",stunUrls:["stun:user@bad.example"]}),null);
 assert.match(f.controller.view.error,/STUN\/TLS TURN ayarı geçersiz/);assert.equal(f.provision.length,0);
 assert.equal(await f.controller.add(origin,token,{mode:"relay-only",relays:[relay]}),"misafir-1");
 assert.equal(f.options().roomOptions?.rtcConfig?.iceTransportPolicy,"relay");
 assert.equal(JSON.stringify(f.entries[0].opts.signaling).includes(relay.credential),false);
 assert.equal(await f.controller.add(origin,token),null,"group cannot silently change ICE config mid-flight");
 assert.equal(await f.controller.add(origin,token,{mode:"relay-only",relays:[relay]}),"misafir-2");
 assert.equal(f.options().roomOptions?.rtcConfig?.iceServers?.[0]?.urls,relay.url);
 f.controller.close();
 const defaults=fixture();await defaults.controller.add(origin,token);
 assert.equal(defaults.options().roomOptions?.rtcConfig?.iceServers?.length,0);defaults.controller.close();
});
test("group rows show only each ready peer's sanitized selected path; a hung stats query does not block ready",async()=>{
 const f=fixture(),c=f.controller;
 await c.add(origin,token);f.entries[0].ready();
 await until(()=>c.view.members[0]?.icePath==="relay-tls");
 assert.equal(c.view.members[0].state,"ready");
 assert.doesNotMatch(JSON.stringify({path:c.view.members[0].icePath}),/relay\.example|credential|candidate|address/);
 c.close();
 const never=new Promise<SelectedPeerIcePath|null>(()=>{});
 const hung=fixture(()=>never),d=hung.controller;
 await d.add(origin,token);hung.entries[0].ready();
 await until(()=>d.view.members[0]?.state==="ready");
 assert.equal(d.view.members[0].icePath,"unknown");
 await new Promise(resolve=>setTimeout(resolve,1050));
 assert.equal(d.view.members[0].state,"ready");assert.equal(d.view.members[0].icePath,"unknown");
 d.close();
});

test("group keeps authenticated ready independent of a transient missing path, then reports only a fresh verified path",async()=>{
 let reads=0;
 const f=fixture(async()=>++reads===1?null:{kind:"direct",local:"host",remote:"host",localRelayProtocol:null}),c=f.controller;
 try {
   await c.add(origin,token);f.entries[0].ready();
   await until(()=>c.view.members[0]?.state==="ready");
   assert.equal(c.view.members[0].icePath,"unknown");
   assert.equal(await c.send(["misafir-1"],"synthetic route diagnostic"),true);
   await until(()=>c.view.members[0]?.icePath==="direct");
   assert.equal(reads,2);
 }finally{c.close();}
});

test("group path retry never reads a removed member",async()=>{
 let reads=0;
 const f=fixture(async()=>{reads++;return null;}),c=f.controller;
 try {
   await c.add(origin,token);f.entries[0].ready();
   await until(()=>reads===1);
   await c.remove("misafir-1");
   await new Promise(resolve=>setTimeout(resolve,500));
   assert.equal(reads,1);
   assert.deepEqual(c.view.members,[]);
 }finally{c.close();}
});


test("group leaves the selected path unknown after the bounded null-read budget",async()=>{
 let reads=0;const f=fixture(async()=>{reads++;return null;}),c=f.controller;
 try {
   await c.add(origin,token);f.entries[0].ready();
   await until(()=>reads===3);
   await new Promise(resolve=>setTimeout(resolve,450));
   assert.equal(reads,3);assert.equal(c.view.members[0].state,"ready");assert.equal(c.view.members[0].icePath,"unknown");
 }finally{c.close();}
});

test("late selected path from a retired generation cannot label the same member ID in a fresh group",async()=>{
 let reads=0,release:(path:SelectedPeerIcePath)=>void=()=>{};
 const pending=new Promise<SelectedPeerIcePath>(r=>release=r);
 const f=fixture(async()=>{const read=++reads;return read===1?null:read===2?pending:{kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"};});
 const c=f.controller;
 try {
   await c.add(origin,token);f.entries[0].ready();await until(()=>reads===2);
   c.close();
   assert.equal(await c.add(origin,token),"misafir-1");f.entries[1].ready();
   await until(()=>c.view.members[0]?.icePath==="relay-tls");
   release({kind:"direct",local:"host",remote:"host",localRelayProtocol:null});
   await new Promise(resolve=>setTimeout(resolve,100));
   assert.equal(c.view.members[0].icePath,"relay-tls");assert.equal(reads,3);
 }finally{c.close();}
});

test("group UI coordinator clears stale ready/ICE on one outage, preserves other peer and reobserves on recovery",async()=>{
 const path:SelectedPeerIcePath={kind:"direct",local:"host",remote:"host",localRelayProtocol:null};
 let reads=0;
 const f=fixture(async()=>{reads++;return path;}),c=f.controller;
 try{
  await c.add(origin,token);await c.add(origin,token);f.entries.forEach(e=>e.ready());
  await until(()=>c.view.members.every(m=>m.icePath==="direct"));
  assert.equal(reads,2);
  assert.equal(await c.send(["misafir-1"],"existing history"),true);
  f.entries[0].opts.onTransportAvailability?.(false);
  assert.deepEqual(c.view.members.map(m=>[m.state,m.icePath,m.invite]),[["reconnecting","unknown",""],["ready","direct",""]]);
  assert.equal(await c.send(["misafir-1"],"unavailable"),false);
  assert.equal(await c.send(["misafir-2"],"other still ready"),true);
  f.entries[0].opts.onMessage({sender:"guest",text:"authenticated queued"});
  assert.ok(c.view.transcript.some(m=>m.memberId==="misafir-1"&&m.text==="authenticated queued"));
  assert.deepEqual(f.entries[0].sent,["existing history"]);assert.deepEqual(f.entries[1].sent,["other still ready"]);
  f.entries[0].opts.onTransportAvailability?.(true);
  await until(()=>c.view.members[0].state==="ready"&&c.view.members[0].icePath==="direct");
  assert.equal(reads,3);assert.equal(f.provision.length,2,"no new invite or provision during recovery");
  f.entries[0].opts.onTransportAvailability?.(false);f.entries[0].opts.onState?.("closed","transport");await Promise.resolve();
  assert.deepEqual(c.view.members.map(m=>m.memberId),["misafir-2"]);
  assert.ok(c.view.transcript.every(m=>m.memberId!=="misafir-1"));
  f.entries[0].opts.onTransportAvailability?.(true);assert.equal(c.view.members.length,1);
 }finally{c.close();}
});

test("group initial authentication during outage clears invite but never enables sending; obsolete path cannot overwrite recovery",async()=>{
 let reads=0,release:(path:SelectedPeerIcePath)=>void=()=>{};
 const slow=new Promise<SelectedPeerIcePath>(r=>release=r);
 const f=fixture(()=>++reads===1?slow:Promise.resolve({kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"})),c=f.controller;
 try{
  await c.add(origin,token);const e=f.entries[0];
  e.opts.onTransportAvailability?.(false);assert.equal(c.view.members[0].state,"connecting");
  assert.ok(c.view.members[0].invite);
  e.ready();await Promise.resolve();assert.equal(c.view.members[0].state,"reconnecting");
  assert.equal(c.view.members[0].invite,"");assert.equal(await c.send(["misafir-1"],"not live"),false);assert.equal(reads,0);
  e.opts.onTransportAvailability?.(true);await until(()=>reads===1);assert.equal(c.view.members[0].state,"ready");
  e.opts.onTransportAvailability?.(false);assert.equal(c.view.members[0].icePath,"unknown");
  e.opts.onTransportAvailability?.(true);await until(()=>c.view.members[0].icePath==="relay-tls");
  release({kind:"direct",local:"host",remote:"host",localRelayProtocol:null});
  await new Promise(resolve=>setTimeout(resolve,200));assert.equal(c.view.members[0].icePath,"relay-tls");assert.equal(reads,2);
 }finally{c.close();}
});

function sendProjectionFixture(send:(ids:readonly string[],text:string)=>Promise<unknown>){
  const groups:{members:{memberId:string;state:"ready"}[];remove:(id:string)=>void}[]=[];
  const c=new PeerGroupController({provider:()=>({}) as SignalingProvider,render:()=>{},createGroup:opts=>{
    const members:{memberId:string;state:"ready"}[]=[];
    const remove=(id:string)=>{
      const index=members.findIndex(m=>m.memberId===id);if(index>=0)members.splice(index,1);
      opts.onMemberState?.({memberId:id,state:"closed"});
    };
    groups.push({members,remove});
    return {list:()=>members.slice(),invite:async memberId=>{
      members.push({memberId,state:"ready"});
      return {memberId,invite:{v:1,connectionId:"a".repeat(32),ticket:"T".repeat(43),invitation:"synthetic"},signalingExpiresAt:9999};
    },send:async(ids,text)=>await send(ids,text) as Awaited<ReturnType<BrowserOwnerPeerGroup["send"]>>,
    remove:async id=>{remove(id);return true;},close:async()=>{members.length=0;}};
  }});
  return {c,groups};
}
const allSelected=["misafir-1","misafir-2"] as const;
const ok=(memberId:string)=>({memberId,status:"transport_accepted"});
test("missing, duplicate, invalid or foreign peer result never becomes full acceptance; only unique valid rows enter local transcript",async()=>{
  const a=ok(allSelected[0]),b=ok(allSelected[1]);
  for(const [response,expected,history] of [
    [[a],["transport_accepted","outcome_unknown"],[allSelected[0]]],
    [[a,a,b],["outcome_unknown","transport_accepted"],[allSelected[1]]],
    [[{...a,status:"delivered"},b],["outcome_unknown","transport_accepted"],[allSelected[1]]],
    [[{...a,raw:"private"},b],["outcome_unknown","transport_accepted"],[allSelected[1]]],
    [[a,ok("other-member")],["outcome_unknown","outcome_unknown"],[]],
    [null,["outcome_unknown","outcome_unknown"],[]],
  ] as const){
    const {c}=sendProjectionFixture(async()=>response);
    try{
      await c.add(origin,token);await c.add(origin,token);
      assert.equal(await c.send(allSelected,"synthetic local draft"),false);
      assert.deepEqual(c.view.results.map(r=>r.status),expected);
      assert.deepEqual(c.view.transcript.map(r=>r.memberId),history);
      assert.match(c.view.error,/yerel gönderim onayı/);
      assert.doesNotMatch(JSON.stringify(c.view.results),/other-member|private|delivered/);
    }finally{c.close();}
  }
});
test("transport exception is unknown for every current selected peer, not a definitive send failure; raw error never projected",async()=>{
  const {c}=sendProjectionFixture(async()=>{throw Error("raw-private-transport-error");});
  try{
    await c.add(origin,token);await c.add(origin,token);
    assert.equal(await c.send(allSelected,"synthetic private draft"),false);
    assert.deepEqual(c.view.results,allSelected.map(memberId=>({memberId,status:"outcome_unknown"})));
    assert.deepEqual(c.view.transcript,[]);
    assert.match(c.view.error,/bazı kişilere ulaşmış olabilir/);
    assert.doesNotMatch(JSON.stringify(c.view),/raw-private-transport-error|synthetic private draft/);
  }finally{c.close();}
});
test("late accepted response for removed member or retired owner never republishes their private text or labels a fresh same-ID group",async()=>{
  let settle!:(value:unknown)=>void;
  const f=sendProjectionFixture(()=>new Promise(r=>settle=r)),c=f.c;
  await c.add(origin,token);await c.add(origin,token);
  const first=c.send(allSelected,"old peer text");
  f.groups[0].remove(allSelected[0]);
  settle(allSelected.map(ok));
  assert.equal(await first,false);
  assert.deepEqual(c.view.results,[ok(allSelected[1])]);
  assert.deepEqual(c.view.transcript.map(r=>r.memberId),[allSelected[1]]);
  const second=c.send([allSelected[1]],"old group secret");
  c.close();
  await c.add(origin,token);await c.add(origin,token);
  settle([ok(allSelected[1])]);
  assert.equal(await second,false);
  assert.deepEqual(c.view.results,[]);assert.deepEqual(c.view.transcript,[]);
  assert.equal(c.view.sending,false);assert.equal(c.view.active,true);c.close();
});
test("a refused new group attempt clears old receipt rows and never writes or relabels the previously accepted message",async()=>{
  const f=fixture(),c=f.controller;
  try{
    await c.add(origin,token);f.entries[0].ready();await Promise.resolve();
    assert.equal(await c.send(["misafir-1"],"previous accepted"),true);
    assert.equal(c.view.results[0]?.status,"transport_accepted");
    assert.equal(await c.send(["misafir-1","misafir-2"],"new undispatched"),false);
    assert.deepEqual(c.view.results,[]);assert.match(c.view.error,/Gönderim başlatılmadı/);
    assert.deepEqual(c.view.transcript.map(r=>r.text),["previous accepted"]);
    assert.deepEqual(f.entries[0].sent,["previous accepted"]);
  }finally{c.close();}
});

test("group controller expiry retires view and refuses to consume another invite or expose late guest message",async t=>{
 const f=fixture(),c=f.controller,expiry=Date.now()+30_000;let clock=Date.now();
 t.mock.method(Date,"now",()=>clock);
 const ice={mode:"relay-only" as const,relays:[{url:"turns:relay.example:5349?transport=tcp",username:"fixture",credential:"temporary",expiresAt:expiry}]};
 await c.add(origin,token,ice);await c.add(origin,token,ice);f.entries.forEach(e=>e.ready());await Promise.resolve();
 assert.equal(await c.send(["misafir-1"],"before"),true);
 clock=expiry;
 const provisions=f.provision.length;
 assert.equal(await c.add(origin,token,ice),null);assert.equal(f.provision.length,provisions);
 assert.equal(await c.send(["misafir-1"],"late"),false);f.entries[0].opts.onMessage({sender:"guest",text:"late"});
 assert.equal(c.view.active,false);assert.deepEqual(c.view.members,[]);assert.deepEqual(c.view.transcript,[]);
 assert.match(c.view.error,/TURN süresi doldu/);await Promise.resolve();c.close();
});
