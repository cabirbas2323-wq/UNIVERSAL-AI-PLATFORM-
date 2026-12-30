import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { InMemoryPlatformStore } from "../platform/store.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { RoomRole, WorkspaceRole, SessionStatus, PlatformError } from "../platform/models.js";
import type { SessionLabel } from "../platform/session-label-contract.js";

function setup(store: InMemoryPlatformStore) {
  const owner = "label-owner", editor = "label-editor", viewer = "label-viewer", outsider = "label-outsider";
  const ws = store.createWorkspace("Labels", owner), room = store.createRoom(ws.workspaceId, owner, "Selected"),
    other = store.createRoom(ws.workspaceId, owner, "Foreign");
  store.addWorkspaceMember(ws.workspaceId, owner, editor, WorkspaceRole.EDITOR);
  store.addWorkspaceMember(ws.workspaceId, owner, viewer, WorkspaceRole.VIEWER);
  store.addWorkspaceMember(ws.workspaceId, owner, outsider, WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, owner, editor, RoomRole.EDITOR);
  store.addRoomMember(room.roomId, owner, viewer, RoomRole.VIEWER);
  const session = store.createAgentSession(room.roomId, editor, "local", "Initial");
  const ownerSession = store.createAgentSession(room.roomId, owner, "local", "Owner only");
  const foreign = store.createAgentSession(other.roomId, owner, "local", "Foreign private");
  return {owner, editor, viewer, outsider, ws, room, other, session, ownerSession, foreign};
}
const code = (status: number) => (error: unknown) => error instanceof PlatformError && error.statusCode === status;
const edit = (current: SessionLabel, label: string) => ({
  expectedLabel: current.label, expectedUpdatedAt: current.updatedAt, label,
});

test("label edit is owner-only, room/workspace scoped, unstarted, reversible and snapshot-conflict checked", () => {
  const store = new InMemoryPlatformStore(), f = setup(store), r=f.room.roomId, id=f.session.sessionId;
  const original = store.getSessionLabel(r,f.editor,id);
  assert.deepEqual(Object.keys(original).sort(), ["label","roomId","sessionId","updatedAt"]);
  const authority = store.captureActionAuthorityRevision(r,f.editor,id), all = store.exportSnapshot();
  const renamed = store.updateSessionLabel(r,f.editor,id,edit(original,"  New label  "));
  assert.equal(renamed.label,"New label");assert.ok(renamed.updatedAt > original.updatedAt);
  assert.deepEqual(store.updateSessionLabel(r,f.editor,id,edit(renamed,"New label")),renamed);
  const current = store.getAgentSession(id,f.editor);
  assert.deepEqual(current,{...f.session,label:"New label",updatedAt:renamed.updatedAt});
  const changed = store.exportSnapshot();
  assert.deepEqual(changed, {...all, sessions:all.sessions.map(s=>s.sessionId===id?current:s)});
  assert.equal(store.captureActionAuthorityRevision(r,f.editor,id),authority,"rename is not an authority/lifecycle change");
  assert.throws(()=>store.updateSessionLabel(r,f.editor,id,edit(original,"Stale")),code(409));
  const reverted=store.updateSessionLabel(r,f.editor,id,edit(renamed,original.label));
  assert.equal(reverted.label,original.label);assert.ok(reverted.updatedAt > renamed.updatedAt);
  assert.throws(()=>store.updateSessionLabel(r,f.editor,id,edit(original,"ABA stale")),code(409));
  for(const actor of [f.viewer,f.outsider]) {
    assert.throws(()=>store.getSessionLabel(r,actor,id),code(403));
    assert.throws(()=>store.updateSessionLabel(r,actor,id,edit(reverted,"Denied")),code(403));
  }
  for(const otherId of [id,f.foreign.sessionId,"missing"]){
    assert.throws(()=>store.getSessionLabel(r,f.owner,otherId),code(404));
    assert.throws(()=>store.updateSessionLabel(r,f.owner,otherId,edit(reverted,"Never")),code(404));
  }
  store.addWorkspaceMember(f.ws.workspaceId,f.owner,f.editor,WorkspaceRole.VIEWER);
  assert.throws(()=>store.getSessionLabel(r,f.editor,id),code(403));
  assert.throws(()=>store.updateSessionLabel(r,f.editor,id,edit(reverted,"Denied")),code(403));
  store.addWorkspaceMember(f.ws.workspaceId,f.owner,f.editor,WorkspaceRole.EDITOR);
  store.addRoomMember(r,f.owner,f.editor,RoomRole.VIEWER);
  assert.throws(()=>store.updateSessionLabel(r,f.editor,id,edit(reverted,"Denied")),code(403));
});

test("label contract rejects malformed/unsafe values without invoking foreign getters or mutating state",()=>{
  const store=new InMemoryPlatformStore(),f=setup(store),r=f.room.roomId,id=f.session.sessionId;
  const current=store.getSessionLabel(r,f.editor,id),baseline=store.exportSnapshot();
  const good=edit(current,"Valid");
  const getter={...good,get label():string{throw Error("getter must not execute");}};
  const proxy=new Proxy({}, { ownKeys(){throw Error("proxy must not execute");} });
  for(const input of [
    {...good,label:" "},{...good,label:"x".repeat(121)},{...good,label:"x\r"},{...good,label:"\u202eX"},{...good,label:"\ud800"},
    {...good,expectedUpdatedAt:"not-ISO"},{...good,expectedLabel:" Initial"},{...good,actorId:f.owner},
    {...good,roomId:f.other.roomId},{...good,provider:"different"},{...good,sessionId:id},
    {...good,expectedLabel:undefined},Object.defineProperty({...good},"hidden",{value:true}),{...good,[Symbol()]:true},
    getter,proxy,null,[],{},
  ]) assert.throws(()=>store.updateSessionLabel(r,f.editor,id,input),code(400));
  for(const scope of [" room", "x".repeat(129), "a/b", "..", "a\\b", "\u202E"])
    assert.throws(()=>store.getSessionLabel(scope,f.editor,id),code(400));
  assert.deepEqual(store.exportSnapshot(),baseline);
  for(const status of [SessionStatus.CONNECTING,SessionStatus.READY,SessionStatus.BUSY,SessionStatus.FAILED,SessionStatus.STOPPED]){
    store.updateAgentSessionStatus(id,f.editor,status);
    assert.throws(()=>store.getSessionLabel(r,f.editor,id),code(409));
    assert.throws(()=>store.updateSessionLabel(r,f.editor,id,good),code(409));
  }
});

test("SQLite targeted label CAS and exact readback survive reopen; rollback/mismatch leave state and unrelated authority intact",()=>{
  const directory=mkdtempSync(join(tmpdir(),"uap-session-label-")),path=join(directory,"label.sqlite");
  let store:SQLitePlatformStore|undefined=new SQLitePlatformStore(path);
  try{
    const f=setup(store),r=f.room.roomId,id=f.session.sessionId;
    store.updateAgentSessionStatus(f.ownerSession.sessionId,f.owner,SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(f.ownerSession.sessionId,f.owner,SessionStatus.READY);
    store.setAgentMessaging(f.ownerSession.sessionId,f.owner,true);
    const before=store.getSessionLabel(r,f.editor,id);
    const authority=store.captureActionAuthorityRevision(r,f.owner,f.ownerSession.sessionId),snapshot=store.exportSnapshot();
    for(const trigger of [
      "CREATE TRIGGER fail_label BEFORE UPDATE OF label ON agent_sessions BEGIN SELECT RAISE(ABORT,'private fixture'); END",
      "CREATE TRIGGER fail_label AFTER UPDATE OF label ON agent_sessions BEGIN UPDATE agent_sessions SET provider='corrupt' WHERE session_id=NEW.session_id; END",
    ]){
      store.database.exec(trigger);
      assert.throws(()=>store!.updateSessionLabel(r,f.editor,id,edit(before,"Not saved")),e=>code(503)(e)&&e instanceof Error&&!e.message.includes("private fixture"));
      assert.deepEqual(store.exportSnapshot(),snapshot);assert.equal(store.captureActionAuthorityRevision(r,f.owner,f.ownerSession.sessionId),authority);
      const row: Record<string,unknown>|undefined=store.database.prepare("SELECT label,provider,updated_at FROM agent_sessions WHERE session_id=?").get(id);
      assert.equal(row?.label,before.label);assert.equal(row?.provider,"local");assert.equal(row?.updated_at,before.updatedAt);
      store.database.exec("DROP TRIGGER fail_label");
    }
    // Compare-and-set stale durable row (another writer is unsupported; fail closed).
    store.database.prepare("UPDATE agent_sessions SET label=? WHERE session_id=?").run("External",id);
    assert.throws(()=>store!.updateSessionLabel(r,f.editor,id,edit(before,"New")),code(503));
    assert.throws(()=>store!.updateSessionLabel(r,f.editor,id,edit(before,before.label)),code(503),"no-op must also verify row");
    assert.deepEqual(store.getSessionLabel(r,f.editor,id),before);
    store.database.prepare("UPDATE agent_sessions SET label=? WHERE session_id=?").run(before.label,id);
    const renamed=store.updateSessionLabel(r,f.editor,id,edit(before,"Durable"));
    assert.equal(renamed.label,"Durable");
    assert.equal(store.captureActionAuthorityRevision(r,f.owner,f.ownerSession.sessionId),authority);
    store.close();store=new SQLitePlatformStore(path);
    assert.deepEqual(store.getSessionLabel(r,f.editor,id),renamed);
    assert.deepEqual(store.updateSessionLabel(r,f.editor,id,edit(renamed,"Durable")),renamed);
  }finally{store?.close();rmSync(directory,{recursive:true,force:true});}
});
