import assert from "node:assert/strict";
import { test } from "node:test";
import { TaskHandoffQueue } from "../platform/task-handoff.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { SessionStatus, RoomRole, WorkspaceRole, PlatformError } from "../platform/models.js";

function fixture() {
  const store = new InMemoryPlatformStore();
  const w = store.createWorkspace("Retry fixture", "alice");
  const room = store.createRoom(w.workspaceId, "alice", "Private handoffs");
  store.addWorkspaceMember(w.workspaceId, "alice", "bob", WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);
  const session = (owner: string, label: string) => {
    const x = store.createAgentSession(room.roomId, owner, "local", label);
    store.updateAgentSessionStatus(x.sessionId, owner, SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(x.sessionId, owner, SessionStatus.READY);
    store.setAgentMessaging(x.sessionId, owner, true);
    return x;
  };
  const a = session("alice", "Sender");
  const b = session("bob", "Recipient");
  const c = session("bob", "Other Recipient");
  let now = 200;
  const q = new TaskHandoffQueue(store, () => {}, () => now);
  return {store, a, b, c, q, advance: (ms: number) => { now += ms; }};
}
function status(n: number) {
  return (e: unknown) => e instanceof PlatformError && e.statusCode === n;
}

test("handoff retry is scoped, returns one task, and preserves latest decision without sharing key", () => {
  const {a,b,c,q} = fixture();
  const first = q.offer(a.sessionId,b.sessionId,"alice","Review","request-1");
  assert.equal(first.created,true);
  const duplicate = q.offer(a.sessionId,b.sessionId,"alice","Review","request-1");
  assert.deepEqual(duplicate,{task:first.task,created:false});
  assert.equal(q.list(b.sessionId,"bob").length,1);
  assert.equal(JSON.stringify(q.list(b.sessionId,"bob")).includes("request-1"),false);
  assert.throws(() => q.offer(a.sessionId,b.sessionId,"alice","Other","request-1"),status(409));
  assert.throws(() => q.offer(a.sessionId,c.sessionId,"alice","Review","request-1"),status(409));
  assert.throws(() => q.offer(a.sessionId,b.sessionId,"bob","Review","request-1"),status(403));
  const other = q.offer(b.sessionId,a.sessionId,"bob","Review","request-1");
  assert.notEqual(other.task.taskId,first.task.taskId);
  q.decide(b.sessionId,"bob",first.task.taskId,"accept");
  q.decide(b.sessionId,"bob",first.task.taskId,"complete","Done");
  const replay = q.offer(a.sessionId,b.sessionId,"alice","Review","request-1");
  assert.equal(replay.created,false);
  assert.equal(replay.task.state,"completed");
  assert.equal(replay.task.result,"Done");
});

test("consent revocation blocks replay and old key cannot resurrect a revoked handoff", () => {
  const {store,a,b,q,advance} = fixture();
  const first = q.offer(a.sessionId,b.sessionId,"alice","Review","old-key");
  store.setAgentMessaging(b.sessionId,"bob",false);
  q.revoke(b.sessionId);
  assert.throws(() => q.offer(a.sessionId,b.sessionId,"alice","Review","old-key"),status(403));
  store.setAgentMessaging(b.sessionId,"bob",true);
  assert.deepEqual(q.list(b.sessionId,"bob"),[]);
  assert.throws(() => q.offer(a.sessionId,b.sessionId,"alice","Review","old-key"),status(409));
  advance(30*60_000);
  const fresh = q.offer(a.sessionId,b.sessionId,"alice","Review","old-key");
  assert.equal(fresh.created,true);
  assert.notEqual(fresh.task.taskId,first.task.taskId);
});

test("retry keys reject invalid input, and revoked key tombstones have a fixed bound and expire", () => {
  const {a,b,q,advance} = fixture();
  for (const bad of [null, "", "   ", 42, "x".repeat(129)]) {
    assert.throws(() => q.offer(a.sessionId,b.sessionId,"alice","Review",bad),status(400));
  }
  for (let i=0;i<64;i++) {
    q.offer(a.sessionId,b.sessionId,"alice","Review","key-"+i);
    q.revoke(b.sessionId);
  }
  assert.throws(() => q.offer(a.sessionId,b.sessionId,"alice","Review","new"),status(429));
  assert.deepEqual(q.list(a.sessionId,"alice"),[]);
  advance(30*60_000);
  assert.equal(q.offer(a.sessionId,b.sessionId,"alice","Review","new").created,true);
  assert.equal(q.offer(a.sessionId,b.sessionId,"alice","Review").created,true);
});

test("direct consent loss invalidates completed handoff and result even after immediate opt-in", () => {
  const {store,a,b,q} = fixture();
  const {task} = q.offer(a.sessionId,b.sessionId,"alice","Review","old-key");
  q.decide(b.sessionId,"bob",task.taskId,"accept");
  q.decide(b.sessionId,"bob",task.taskId,"complete","private result");
  store.setAgentMessaging(b.sessionId,"bob",false);
  store.setAgentMessaging(b.sessionId,"bob",true);
  assert.deepEqual(q.list(a.sessionId,"alice"),[]);
  assert.deepEqual(q.list(b.sessionId,"bob"),[]);
  assert.throws(()=>q.offer(a.sessionId,b.sessionId,"alice","Review","old-key"),status(409));
  assert.throws(()=>q.decide(b.sessionId,"bob",task.taskId,"complete","retry"),status(404));
  assert.notEqual(q.offer(a.sessionId,b.sessionId,"alice","Review","new-key").task.taskId,task.taskId);
});

test("provider failure, reconnect and fresh consent cannot resurrect a pending handoff", () => {
  const {store,a,b,q} = fixture();
  const {task} = q.offer(a.sessionId,b.sessionId,"alice","Review");
  store.updateAgentSessionStatus(b.sessionId,"bob",SessionStatus.FAILED);
  store.updateAgentSessionStatus(b.sessionId,"bob",SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(b.sessionId,"bob",SessionStatus.READY);
  store.setAgentMessaging(b.sessionId,"bob",true);
  assert.deepEqual(q.list(b.sessionId,"bob"),[]);
  assert.throws(()=>q.decide(b.sessionId,"bob",task.taskId,"accept"),status(404));
});

test("role loss or snapshot restore invalidates handoffs; normal busy states and unrelated consent do not", () => {
  const {store,a,b,c,q} = fixture();
  const {task} = q.offer(a.sessionId,b.sessionId,"alice","Review","keep-key");
  store.updateAgentSessionStatus(b.sessionId,"bob",SessionStatus.BUSY);
  store.setAgentMessaging(b.sessionId,"bob",true);
  store.setAgentMessaging(c.sessionId,"bob",false);
  assert.equal(q.list(a.sessionId,"alice")[0]?.taskId,task.taskId);
  assert.equal(q.offer(a.sessionId,b.sessionId,"alice","Review","keep-key").created,false);
  assert.equal(JSON.stringify(q.list(a.sessionId,"alice")).includes("authorityRevision"),false);
  store.addRoomMember(a.roomId,"alice","bob",RoomRole.VIEWER);
  store.addRoomMember(a.roomId,"alice","bob",RoomRole.EDITOR);
  store.setAgentMessaging(b.sessionId,"bob",true);
  assert.deepEqual(q.list(b.sessionId,"bob"),[]);
  const fresh = q.offer(a.sessionId,b.sessionId,"alice","New review","next-key");
  store.restoreSnapshot(store.exportSnapshot());
  assert.deepEqual(q.list(b.sessionId,"bob"),[]);
  assert.throws(()=>q.decide(b.sessionId,"bob",fresh.task.taskId,"accept"),status(404));
  assert.throws(()=>q.offer(a.sessionId,b.sessionId,"alice","New review","next-key"),status(409));
});


function readySession(store: InMemoryPlatformStore, roomId: string, owner: string) {
  const session = store.createAgentSession(roomId, owner, "local", "Capacity fixture");
  store.updateAgentSessionStatus(session.sessionId, owner, SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(session.sessionId, owner, SessionStatus.READY);
  store.setAgentMessaging(session.sessionId, owner, true);
  return session;
}

function independentPair(store: InMemoryPlatformStore, owner: string) {
  const workspace = store.createWorkspace("Capacity workspace", owner);
  const room = store.createRoom(workspace.workspaceId, owner, "Capacity room");
  return { a: readySession(store, room.roomId, owner), b: readySession(store, room.roomId, owner) };
}

test("one originating owner cannot evade task quota with other sessions or rooms; authorized results still replay at capacity", () => {
  const {store,a,b,q,advance} = fixture();
  const sender2 = readySession(store, a.roomId, "alice");
  const outside = independentPair(store, "alice");
  const unrelated = independentPair(store, "unrelated-owner");
  const first = q.offer(a.sessionId,b.sessionId,"alice","Review","finished-key");
  q.decide(b.sessionId,"bob",first.task.taskId,"accept");
  const completed = q.decide(b.sessionId,"bob",first.task.taskId,"complete","Original proof");
  for (let i=1;i<64;i++) q.offer(sender2.sessionId,b.sessionId," alice ","Review");
  const blocked = (error: unknown) => error instanceof PlatformError && error.statusCode === 429 &&
    error.message === "Local task handoff queue is full.";
  assert.throws(()=>q.offer(a.sessionId,b.sessionId,"alice","Review"),blocked);
  assert.throws(()=>q.offer(outside.a.sessionId,outside.b.sessionId,"alice","Other room"),blocked);
  assert.deepEqual(q.offer(a.sessionId,b.sessionId,"alice","Review","finished-key"), {task:completed,created:false});
  assert.throws(()=>q.offer(a.sessionId,b.sessionId,"alice","Changed","finished-key"),status(409));
  assert.equal(q.list(b.sessionId,"bob").length,64);
  // A sender's quota cannot consume the recipient's *originating* allowance.
  assert.equal(q.offer(b.sessionId,a.sessionId,"bob","Reverse direction").created,true);
  assert.equal(q.offer(unrelated.a.sessionId,unrelated.b.sessionId,"unrelated-owner","Unrelated room").created,true);
  assert.doesNotMatch(JSON.stringify(q.list(a.sessionId,"alice")), /senderOwnerUserId|authorityRevision|finished-key/);
  advance(30*60_000);
  assert.equal(q.offer(outside.a.sessionId,outside.b.sessionId,"alice","Expired capacity").created,true);
});

test("room quota limits multiple senders without evicting existing task proof; revoked markers remain room-scoped", () => {
  const {store,a,b,q,advance} = fixture();
  const workspace = store.getRoom(a.roomId,"alice").workspaceId;
  store.addWorkspaceMember(workspace,"alice","charlie",WorkspaceRole.EDITOR);
  store.addRoomMember(a.roomId,"alice","charlie",RoomRole.EDITOR);
  const common = readySession(store,a.roomId,"charlie");
  for (let i=0;i<64;i++) {
    q.offer(a.sessionId,common.sessionId,"alice","Review A","alice-"+i);
    q.offer(b.sessionId,common.sessionId,"bob","Review B","bob-"+i);
  }
  const first = q.offer(a.sessionId,common.sessionId,"alice","Review A","alice-0");
  assert.equal(first.created,false);
  assert.equal(q.list(common.sessionId,"charlie").length,128);
  assert.throws(()=>q.offer(common.sessionId,a.sessionId,"charlie","Room full"), (error) =>
    error instanceof PlatformError && error.statusCode === 429 && error.message === "Local task handoff queue is full.");
  assert.throws(()=>q.offer(common.sessionId,a.sessionId,"charlie","Room full","charlie-key"), (error) =>
    error instanceof PlatformError && error.statusCode === 429 && error.message === "Local task retry key capacity is full.");
  const outside = independentPair(store,"charlie");
  assert.equal(q.offer(outside.a.sessionId,outside.b.sessionId,"charlie","Other room","charlie-key").created,true);
  store.setAgentMessaging(common.sessionId,"charlie",false);
  q.revoke(common.sessionId);
  store.setAgentMessaging(common.sessionId,"charlie",true);
  assert.deepEqual(q.list(common.sessionId,"charlie"),[]);
  assert.throws(()=>q.offer(a.sessionId,common.sessionId,"alice","Review A","alice-0"),status(409));
  assert.throws(()=>q.offer(common.sessionId,a.sessionId,"charlie","Marker quota still full","new"),status(429));
  // A revoked key consumes no task capacity; a deliberate unkeyed offer is a new intent.
  assert.equal(q.offer(common.sessionId,a.sessionId,"charlie","Unkeyed new intent").created,true);
  advance(30*60_000);
  assert.equal(q.offer(common.sessionId,a.sessionId,"charlie","Expired markers","new").created,true);
});

test("global bounds remain enforced across independent owners and rooms; no eviction on capacity failure", () => {
  const store = new InMemoryPlatformStore();
  let now = 200;
  const q = new TaskHandoffQueue(store, () => {}, () => now);
  const pairs = Array.from({length:5},(_,i)=>independentPair(store,"capacity-owner-"+i));
  const first = q.offer(pairs[0].a.sessionId,pairs[0].b.sessionId,"capacity-owner-0","Review","key-0");
  for (let i=0;i<4;i++) {
    const {a,b} = pairs[i];
    for (let j=i===0?1:0;j<64;j++) q.offer(a.sessionId,b.sessionId,a.ownerUserId,"Review","key-"+j);
  }
  const {a,b} = pairs[4];
  assert.throws(()=>q.offer(a.sessionId,b.sessionId,a.ownerUserId,"New","different"),status(429));
  assert.throws(()=>q.offer(a.sessionId,b.sessionId,a.ownerUserId,"New"),status(429));
  assert.deepEqual(q.offer(pairs[0].a.sessionId,pairs[0].b.sessionId,"capacity-owner-0","Review","key-0"),{...first,created:false});
  q.revoke(pairs[0].b.sessionId);
  assert.throws(()=>q.offer(a.sessionId,b.sessionId,a.ownerUserId,"New","different"),status(429));
  assert.equal(q.offer(a.sessionId,b.sessionId,a.ownerUserId,"New").created,true);
  now += 30*60_000;
  assert.equal(q.offer(a.sessionId,b.sessionId,a.ownerUserId,"New","different").created,true);
});
