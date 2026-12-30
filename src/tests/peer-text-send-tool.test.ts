import assert from "node:assert/strict";
import {test} from "node:test";
import {createPeerTextSendTool,type PeerTextSendPhase} from "../collaboration/peer-text-send-tool.js";
import type {BrowserPeerRoom,BrowserRoomOptions,BrowserOwnerPeerRoom} from "../collaboration/peer-browser-room.js";
import {BrowserOwnerPeerGroup} from "../collaboration/peer-owner-group.js";
import type {SignalingProvider} from "../collaboration/signaling.js";

const accepted={schemaVersion:1,status:"transport_accepted",deliveryConfirmed:false};
function pairFixture(){
  let state:BrowserPeerRoom["state"]="ready",calls:string[]=[],closes=0;
  let send=async(_text:string)=>{};
  const room:BrowserPeerRoom={role:"guest",get state(){return state;},ready:Promise.resolve(),
    async send(text){calls.push(text);await send(text);},async close(){closes++;state="closed";}};
  return {room,calls,closes:()=>closes,setState:(s:BrowserPeerRoom["state"])=>{state=s;},
    setSend:(v:(text:string)=>Promise<void>)=>{send=v;}};
}
const options=(room:BrowserPeerRoom,authorize:(text:string,phase:PeerTextSendPhase)=>boolean=()=>true,timeoutMs=5000)=>
  ({kind:"pair" as const,actorId:"local-user",recipientId:"remote-selected",room,
    authorize:(binding:unknown,text:string,phase:PeerTextSendPhase)=>{
      assert.deepEqual(binding,{actorId:"local-user",recipientId:"remote-selected",kind:"pair"});
      assert.ok(Object.isFrozen(binding));return authorize(text,phase);
    },timeoutMs});

test("single exact message, authorization before/after, no dynamic scope or remote delivery claim",async()=>{
  const f=pairFixture(),checks:unknown[]=[];
  const tool=createPeerTextSendTool(options(f.room,(text,phase)=>{checks.push({text,phase,dispatches:f.calls.length});return true;}));
  assert.deepEqual(Object.keys(tool).sort(),["close","definition","invoke"]);
  assert.deepEqual(tool.definition.inputSchema.required,["text"]);
  assert.ok(Object.isFrozen(tool.definition.inputSchema.properties.text));
  assert.deepEqual(await tool.invoke({text:"Merhaba, görev sonucu hazır.\nÖrnek: 2 + 2 = 4."}),accepted);
  assert.deepEqual(checks,[{text:f.calls[0],phase:"before_dispatch",dispatches:0},{text:f.calls[0],phase:"after_dispatch",dispatches:1}]);
  assert.equal((await tool.invoke({text:"second"})).status,"consumed");
  tool.close();assert.equal((await tool.invoke({text:"third"})).status,"closed");
  assert.equal(f.calls.length,1);assert.equal(f.closes(),0);assert.equal(f.room.state,"ready");
});

test("malformed, secret-looking, scope-injecting and accessor arguments never invoke host policy or send",async()=>{
  const f=pairFixture();let checks=0,getterCalls=0;
  const tool=createPeerTextSendTool(options(f.room,()=>{checks++;return true;}));
  const get=Object.defineProperty({},"text",{get(){getterCalls++;return "must not read";}});
  for(const input of [null,[],{},42,"text",{text:""},{text:" "},{text:"x".repeat(4001)},
    {text:"message",recipientId:"evil"},{text:"message",group:["other"]},{text:"message",url:"https://evil.invalid"},
    {text:"message",actorId:"evil"},{text:"message",[Symbol()]:true},Object.create({text:"inherited"}),get,
    {text:"uap1.secret"},{text:"uapg1_"+ "x".repeat(43)},{text:"uapi1_invite"},{text:"Bearer "+ "r".repeat(32)},
    {text:"a".repeat(64)},{text:"x".repeat(43)},{text:"secret\u0000x"},{text:"\ud800"},{text:"bidi\u202e"},
    new Proxy({},{ownKeys(){throw Error("private trap");}})]){
    const result=await tool.invoke(input);
    assert.deepEqual(result,{schemaVersion:1,status:"invalid_input",deliveryConfirmed:false});
  }
  assert.equal(checks,0);assert.equal(getterCalls,0);assert.deepEqual(f.calls,[]);
  assert.deepEqual(await tool.invoke({text:"safe after invalid arguments"}),accepted);
});

test("denial, policy exception and non-boolean cannot send; separate explicit later authorization possible",async()=>{
  const f=pairFixture();let mode="denied";
  const tool=createPeerTextSendTool(options(f.room,()=>{if(mode==="throws")throw Error("private auth detail");return mode==="allowed"?true:mode==="truthy"?1 as unknown as boolean:false;}));
  for(const m of ["denied","throws","truthy"]){mode=m;assert.equal((await tool.invoke({text:"must deny"})).status,"denied");}
  assert.deepEqual(f.calls,[]);mode="allowed";assert.deepEqual(await tool.invoke({text:"allowed once"}),accepted);
});

test("post-dispatch revocation, rejection, closed capability and timeout never claim success or retry",async()=>{
  for(const mode of ["revoke","reject","close","timeout","peer-closed"]){
    const f=pairFixture();let release!:()=>void;
    f.setSend(()=>new Promise<void>((resolve,reject)=>{release=()=>mode==="reject"?reject(Error("private transport detail")):resolve();}));
    let allow=true;
    const tool=createPeerTextSendTool(options(f.room,()=>allow,mode==="timeout"?15:5000));
    const job=tool.invoke({text:"private payload"});
    assert.equal(f.calls.length,1);
    assert.equal((await tool.invoke({text:"must not duplicate"})).status,"consumed");
    if(mode==="revoke")allow=false;
    if(mode==="close")tool.close();
    if(mode==="peer-closed")f.setState("closed");
    if(mode==="timeout"){assert.equal((await job).status,"outcome_unknown");release();}
    else {release();assert.deepEqual(await job,{schemaVersion:1,status:"outcome_unknown",deliveryConfirmed:false});}
    assert.ok(["closed","consumed"].includes((await tool.invoke({text:"retry rejected"})).status));
    assert.equal(f.calls.length,1);assert.equal(f.closes(),0);
  }
});

test("explicit host revocation from callback and reentrant invocation cannot dispatch a second operation",async()=>{
  const f=pairFixture();
  let reentrant:Promise<unknown>|undefined;
  const tool=createPeerTextSendTool(options(f.room,(_text,phase)=>{
    if(phase==="before_dispatch")reentrant=tool.invoke({text:"reentrant attempt"});
    return true;
  }));
  assert.deepEqual(await tool.invoke({text:"single allowed"}),accepted);
  assert.deepEqual(await reentrant,{schemaVersion:1,status:"consumed",deliveryConfirmed:false});
  assert.deepEqual(f.calls,["single allowed"]);
  const closed=createPeerTextSendTool(options(f.room,()=>{closed.close();return true;}));
  assert.equal((await closed.invoke({text:"blocked upon close"})).status,"closed");
  assert.equal(f.calls.length,1);
});

test("pair binding rejects unready construction; stale ready state prevents dispatch",async()=>{
  const f=pairFixture();f.setState("closed");
  assert.throws(()=>createPeerTextSendTool(options(f.room)),/Invalid selected-peer/);
  f.setState("ready");const tool=createPeerTextSendTool(options(f.room));f.setState("connecting");
  assert.equal((await tool.invoke({text:"no send"})).status,"not_ready");assert.deepEqual(f.calls,[]);
  f.setState("ready");assert.deepEqual(await tool.invoke({text:"fresh explicit operation"}),accepted);
});

function groupFixture(){
  const entries:{opts:BrowserRoomOptions;messages:string[]}[]=[];
  const group=new BrowserOwnerPeerGroup({onGuestMessage:()=>{},createOwner:async opts=>{
    const messages:string[]=[];let state:BrowserPeerRoom["state"]="ready";
    entries.push({opts,messages});
    const room:BrowserOwnerPeerRoom={role:"owner",get state(){return state;},ready:Promise.resolve(),
      invite:{v:1,connectionId:"fixture",ticket:"fixture",invitation:"fixture"},signalingExpiresAt:0,
      async send(text){messages.push(text);},async close(){state="closed";opts.onState?.("closed");}};
    return room;
  }});
  return {group,entries};
}
const sig={} as SignalingProvider;
test("bound group capability sends only fixed member; removal/reinvite same ID cannot retarget",async()=>{
  const f=groupFixture();
  try{
    await f.group.invite("a",sig);await f.group.invite("b",sig);
    const make=()=>createPeerTextSendTool({kind:"group-member",group:f.group,recipientId:"a",actorId:"local-owner",authorize:(binding,text,phase)=>{
      assert.deepEqual(binding,{kind:"group-member",actorId:"local-owner",recipientId:"a"});return !!text&&["before_dispatch","after_dispatch"].includes(phase);
    }});
    const tool=make(),stale=make();
    assert.deepEqual(await tool.invoke({text:"only A"}),accepted);
    assert.deepEqual(f.entries.map(x=>x.messages),[["only A"],[]]);
    await f.group.remove("a");await f.group.invite("a",sig);
    assert.equal((await stale.invoke({text:"old incarnation blocked"})).status,"not_ready");
    assert.deepEqual(f.entries.map(x=>x.messages),[["only A"],[],[]]);
    assert.deepEqual(await make().invoke({text:"newly approved A"}),accepted);
    assert.deepEqual(f.entries.map(x=>x.messages),[["only A"],[],["newly approved A"]]);
  }finally{await f.group.close();}
});

test("group outage, malformed target, invalid timeout and retirement fail closed",async()=>{
  const f=groupFixture();
  try{
    await f.group.invite("a",sig);
    const opt={kind:"group-member" as const,group:f.group,recipientId:"a",actorId:"owner",authorize:()=>true};
    assert.throws(()=>createPeerTextSendTool({...opt,recipientId:"unknown"}));
    assert.throws(()=>createPeerTextSendTool({...opt,timeoutMs:5001}));
    assert.throws(()=>createPeerTextSendTool({...opt,actorId:"bad actor"}));
    const tool=createPeerTextSendTool(opt);
    f.entries[0].opts.onTransportAvailability?.(false);
    assert.equal((await tool.invoke({text:"outage"})).status,"not_ready");
    f.entries[0].opts.onTransportAvailability?.(true);
    assert.deepEqual(await tool.invoke({text:"explicit subsequent send"}),accepted);
    assert.deepEqual(f.entries[0].messages,["explicit subsequent send"]);
    assert.equal((await tool.invoke({text:"retry"})).status,"consumed");
  }finally{await f.group.close();}
});

test("fixed host actor and recipient survive mutable options; a different active actor cannot use the tool",async()=>{
  const f=pairFixture();let actor="local-user",recipient="remote-selected",release!:()=>void;
  f.setSend(()=>new Promise<void>(r=>release=r));
  const raw={kind:"pair" as const,room:f.room,actorId:actor,recipientId:recipient,
    authorize:(binding:{actorId:string;recipientId:string},text:string)=>binding.actorId===actor&&binding.recipientId===recipient&&text==="user approved"};
  const tool=createPeerTextSendTool(raw);
  raw.actorId="different-actor";raw.recipientId="different-recipient";raw.authorize=()=>true;
  actor="different-actor";
  assert.equal((await tool.invoke({text:"user approved"})).status,"denied");assert.deepEqual(f.calls,[]);
  actor="local-user";
  const pending=tool.invoke({text:"user approved"});assert.deepEqual(f.calls,["user approved"]);
  recipient="different-recipient";release();
  assert.deepEqual(await pending,{schemaVersion:1,status:"outcome_unknown",deliveryConfirmed:false});
  assert.equal((await tool.invoke({text:"user approved"})).status,"consumed");
});
