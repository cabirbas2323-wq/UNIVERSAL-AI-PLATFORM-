import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { RoomRole, WorkspaceRole, SessionStatus } from "../platform/models.js";

function setup(store: SQLitePlatformStore) {
  const ws=store.createWorkspace("Local fixture","alice",{workspaceId:"ws-fixture"});
  store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
  const room=store.createRoom(ws.workspaceId,"alice","Room",{roomId:"room-fixture"});
  const separate=store.createRoom(ws.workspaceId,"alice","Other",{roomId:"room-other"});
  store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
  const pair=store.createAgentSession(room.roomId,"alice","local","A",{sessionId:"a"});
  const peer=store.createAgentSession(room.roomId,"bob","local","B",{sessionId:"b"});
  const other=store.createAgentSession(separate.roomId,"alice","local","C",{sessionId:"c"});
  for(const session of [pair,peer,other]){
    store.updateAgentSessionStatus(session.sessionId,session.ownerUserId,SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId,session.ownerUserId,SessionStatus.READY);
    store.setAgentMessaging(session.sessionId,session.ownerUserId,true);
  }
}
const changed=(store:SQLitePlatformStore)=>Number(store.database.prepare("SELECT total_changes() AS n").get()?.n);
function rows(store:SQLitePlatformStore){
  return store.database.prepare("SELECT * FROM agent_messages ORDER BY message_id").all().map(row=>({...row}));
}

test("local agent-message append touches exactly one durable row and preserves unrelated history/owner authorization",()=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-agent-message-append-"));
  const file=join(dir,"fixture.sqlite");
  let store=new SQLitePlatformStore(file);
  try{
    setup(store);
    const first=store.sendAgentMessage("a","b","alice","existing");
    const before=store.exportSnapshot(), previousRows=rows(store),changes=changed(store);
    assert.throws(()=>store.sendAgentMessage("a","b","bob","impersonation"),{statusCode:403});
    assert.throws(()=>store.sendAgentMessage("a","c","alice","other room"),{statusCode:403});
    assert.equal(changed(store),changes);
    assert.deepEqual(store.exportSnapshot(),before);
    const message=store.sendAgentMessage("b","a","bob","new local result");
    assert.equal(changed(store)-changes,1,"one committed logical row, not a rewritten snapshot");
    assert.deepEqual({...store.exportSnapshot(),messages:before.messages},before);
    const expected=rows(store);
    assert.equal(expected.length,2);
    assert.deepEqual(expected.find(row=>row.message_id===first.messageId),previousRows[0]);
    assert.deepEqual(expected.find(row=>row.message_id===message.messageId),{
      message_id:message.messageId,room_id:message.roomId,sender_session_id:message.senderSessionId,
      recipient_session_id:message.recipientSessionId,body:message.body,created_at:message.createdAt});
    assert.throws(()=>store.listAgentMessages("a","bob"),{statusCode:403});
    store.setAgentMessaging("a","alice",false);
    const deniedChanges=changed(store);
    assert.throws(()=>store.sendAgentMessage("b","a","bob","withdrawn"),{statusCode:403});
    assert.equal(changed(store),deniedChanges);
    assert.deepEqual(rows(store),expected);
    store.close();
    store=new SQLitePlatformStore(file);
    assert.deepEqual(rows(store),expected);
    assert.equal(store.getAgentSession("a","alice").status,SessionStatus.FAILED);
    assert.equal(store.getAgentSession("a","alice").messagingEnabled,false);
    assert.throws(()=>store.sendAgentMessage("a","b","alice","stale"),{statusCode:403});
    assert.deepEqual(store.database.prepare("PRAGMA foreign_key_check").all(),[]);
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});

test("local append SQL failure restores the in-memory and durable state, fresh retry persists once",()=>{
  const store=new SQLitePlatformStore(":memory:");
  try{
    setup(store);
    store.sendAgentMessage("a","b","alice","existing");
    const before=store.exportSnapshot(), previousRows=rows(store);
    store.database.exec("CREATE TRIGGER fixture_message_abort BEFORE INSERT ON agent_messages BEGIN SELECT RAISE(ABORT, 'fixture append failure'); END;");
    assert.throws(()=>store.sendAgentMessage("a","b","alice","must not survive"),/fixture append failure/);
    assert.deepEqual(store.exportSnapshot(),before);
    assert.deepEqual(rows(store),previousRows);
    store.database.exec("DROP TRIGGER fixture_message_abort");
    const message=store.sendAgentMessage("a","b","alice","fresh retry");
    assert.equal(store.listAgentMessages("b","bob").filter(m=>m.messageId===message.messageId).length,1);
    assert.equal(rows(store).length,2);
  }finally{store.close()}
});

test("a suppressed or changed inserted message fails readback and rolls back without committing memory",()=>{
  const store=new SQLitePlatformStore(":memory:");
  try{
    setup(store);
    store.sendAgentMessage("a","b","alice","existing");
    const before=store.exportSnapshot(), previousRows=rows(store);
    for(const trigger of [
      "CREATE TRIGGER fixture_bad_message BEFORE INSERT ON agent_messages BEGIN SELECT RAISE(IGNORE); END;",
      "CREATE TRIGGER fixture_bad_message AFTER INSERT ON agent_messages BEGIN UPDATE agent_messages SET body='fixture altered' WHERE message_id=NEW.message_id; END;"
    ]){
      store.database.exec(trigger);
      try{
        assert.throws(()=>store.sendAgentMessage("a","b","alice","unconfirmed"),/append could not be confirmed/);
        assert.deepEqual(store.exportSnapshot(),before);
        assert.deepEqual(rows(store),previousRows);
      }finally{store.database.exec("DROP TRIGGER fixture_bad_message")}
    }
    assert.equal(store.sendAgentMessage("a","b","alice","confirmed").body,"confirmed");
    assert.equal(rows(store).length,2);
  }finally{store.close()}
});
