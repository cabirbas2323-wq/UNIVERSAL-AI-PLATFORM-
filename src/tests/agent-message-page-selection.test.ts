import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryPlatformStore } from "../platform/store.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { RoomRole, WorkspaceRole, SessionStatus, type AgentMessage } from "../platform/models.js";

function setup(store: InMemoryPlatformStore) {
  const ws=store.createWorkspace("Fixture","owner",{workspaceId:"fixture-ws"});
  store.addWorkspaceMember(ws.workspaceId,"owner","editor",WorkspaceRole.EDITOR);
  const room=store.createRoom(ws.workspaceId,"owner","Room",{roomId:"fixture-room"});
  const other=store.createRoom(ws.workspaceId,"owner","Other",{roomId:"other-room"});
  store.addRoomMember(room.roomId,"owner","editor",RoomRole.EDITOR);
  for(const [id,actor,roomId] of [["a","owner",room.roomId],["b","editor",room.roomId],["c","owner",other.roomId],["d","owner",other.roomId]]) {
    store.createAgentSession(roomId,actor,"local","Synthetic",{sessionId:id});
    store.updateAgentSessionStatus(id,actor,SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(id,actor,SessionStatus.READY);
    store.setAgentMessaging(id,actor,true);
  }
}
function reference(messages: readonly AgentMessage[], sessionId:string, limit:number, before?:string) {
  const history=messages.filter(m=>m.senderSessionId===sessionId||m.recipientSessionId===sessionId)
    .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.messageId.localeCompare(b.messageId));
  const end=before===undefined?history.length:history.findIndex(m=>m.messageId===before);
  assert.ok(end>=0);
  const start=Math.max(0,end-limit);
  const page=history.slice(start,end).map(m=>({...m}));
  return {messages:page,nextBefore:start>0?page[0].messageId:null};
}

test("bounded page selection exactly matches legacy sort with shuffled timestamps, duplicate IDs, locale ties and exclusive cursors",()=>{
  const store=new InMemoryPlatformStore();setup(store);
  const snapshot=store.exportSnapshot();
  const stamp=1_800_000_000_000;
  let state=0x5eed1234;
  const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state};
  const entries:AgentMessage[]=Array.from({length:607},(_,i)=>{
    const foreign=i%9===0;
    return {messageId:i%7===0?"duplicate":i%17===0?"é":i%19===0?"e\u0301":"id-"+String(i).padStart(4,"0"),
      roomId:foreign?"other-room":"fixture-room",senderSessionId:foreign?"c":i%2===0?"a":"b",
      recipientSessionId:foreign?"d":i%2===0?"b":"a",body:"private-fixture-"+i,
      createdAt:new Date(stamp+(random()%17)).toISOString()};
  });
  // Exact comparator ties with different strings, repeated ID at different timestamps.
  entries.push({messageId:"e\u0301",roomId:"fixture-room",senderSessionId:"a",recipientSessionId:"b",body:"tie-before",createdAt:new Date(stamp).toISOString()});
  entries.push({messageId:"é",roomId:"fixture-room",senderSessionId:"a",recipientSessionId:"b",body:"tie-cursor",createdAt:new Date(stamp).toISOString()});
  for (const size of [0, 120, 256, 257]) {
    const subset=entries.slice(0,size);
    store.restoreSnapshot({...snapshot,messages:subset});
    const own=subset.filter(m=>m.senderSessionId==="a"||m.recipientSessionId==="a");
    for(const limit of [1,20,100]){
      assert.deepEqual(store.listAgentMessagePage("a","owner",limit),reference(subset,"a",limit));
      if(own.length)assert.deepEqual(store.listAgentMessagePage("a","owner",limit,own.at(-1)!.messageId),reference(subset,"a",limit,own.at(-1)!.messageId));
    }
  }
  snapshot.messages=entries;store.restoreSnapshot(snapshot);
  const own=entries.filter(m=>m.senderSessionId==="a"||m.recipientSessionId==="a");
  const ids=[undefined,"duplicate","é","e\u0301",...own.filter((_,i)=>i%13===0).map(m=>m.messageId)];
  for(const id of ids)for(const limit of [1,2,5,20,100]){
    assert.deepEqual(store.listAgentMessagePage("a","owner",limit,id),reference(entries,"a",limit,id));
    assert.deepEqual(store.listAgentMessagePage("b","editor",limit,id),reference(entries,"b",limit,id));
  }
  const first=store.listAgentMessagePage("a","owner",1);
  (first.messages[0] as {body:string}).body="caller mutated result";
  assert.deepEqual(store.listAgentMessagePage("a","owner",1),reference(entries,"a",1));
  assert.throws(()=>store.listAgentMessagePage("a","owner",1,"missing"),/cursor/);
  const foreign=entries.find(m=>m.roomId==="other-room"&&m.messageId.startsWith("id-"))!;
  assert.throws(()=>store.listAgentMessagePage("a","owner",1,foreign.messageId),/cursor/);
  assert.throws(()=>store.listAgentMessagePage("missing","owner",0),{statusCode:404});
  assert.throws(()=>store.listAgentMessagePage("a","editor",0),{statusCode:403});
  for(const limit of [0,101,-1,1.5,NaN])assert.throws(()=>store.listAgentMessagePage("a","owner",limit,"missing"),/limit/);
});

test("SQLite page stays owner-private and read-only through failed consent withdrawal, rollback, and restart",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-private-page-"));
  const path=join(dir,"fixture.sqlite");
  let store=new SQLitePlatformStore(path);
  try{
    setup(store);
    for(let i=0;i<6;i++)store.sendAgentMessage("a","b","owner","synthetic-"+i);
    const other=store.sendAgentMessage("c","d","owner","not shared");
    const expected=store.listAgentMessages("a","owner").map(m=>({...m}));
    const latest=store.listAgentMessagePage("a","owner",2);
    assert.deepEqual(latest.messages,expected.slice(-2));
    assert.throws(()=>store.listAgentMessagePage("a","owner",2,other.messageId),/cursor/);
    store.database.exec("CREATE TRIGGER fixture_withdraw BEFORE UPDATE ON agent_sessions BEGIN SELECT RAISE(ABORT, 'fixture withdrawal'); END;");
    assert.throws(()=>store.withdrawAgentMessagingConsent("a","owner"),{statusCode:503});
    assert.equal(store.hasPendingMessagingWithdrawal("a"),true);
    const changed=Number(store.database.prepare("SELECT total_changes() AS n").get()?.n);
    assert.deepEqual(store.listAgentMessagePage("a","owner",2),latest);
    assert.throws(()=>store.listAgentMessagePage("a","editor",2),{statusCode:403});
    assert.throws(()=>store.sendAgentMessage("a","b","owner","pending"),{statusCode:503});
    assert.equal(Number(store.database.prepare("SELECT total_changes() AS n").get()?.n),changed);
    store.database.exec("DROP TRIGGER fixture_withdraw");
    store.withdrawAgentMessagingConsent("a","owner");
    store.setAgentMessaging("a","owner",true);
    store.database.exec("CREATE TRIGGER fixture_append BEFORE INSERT ON agent_messages BEGIN SELECT RAISE(ABORT,'fixture append'); END;");
    assert.throws(()=>store.sendAgentMessage("a","b","owner","failed append"),/fixture append/);
    store.database.exec("DROP TRIGGER fixture_append");
    assert.deepEqual(store.listAgentMessagePage("a","owner",2),latest);
    store.close();store=new SQLitePlatformStore(path);
    const old=store.listAgentMessagePage("a","owner",100);
    assert.deepEqual(old,{messages:expected,nextBefore:null});
    assert.equal(store.getAgentSession("a","owner").status,SessionStatus.FAILED);
    assert.throws(()=>store.listAgentMessagePage("a","editor",2),{statusCode:403});
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});
