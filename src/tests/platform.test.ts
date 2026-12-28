import assert from "node:assert/strict";
import test from "node:test";
import {
  AccessDeniedError,
  RoomRole,
  SessionStatus,
  WorkspaceRole,
} from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { ActionPolicy, PermissionEffect, PrincipalType } from "../platform/security.js";

test("workspace and room membership checks keep unrelated users out", () => {
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("Project", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "Development");

  assert.throws(
    () => store.listRooms(workspace.workspaceId, "bob"),
    AccessDeniedError
  );

  store.addWorkspaceMember(
    workspace.workspaceId,
    "alice",
    "bob",
    WorkspaceRole.EDITOR
  );
  store.addRoomMember(room.roomId, "alice", "bob", RoomRole.VIEWER);

  assert.deepEqual(
    store.listRooms(workspace.workspaceId, "bob").map((item) => item.roomId),
    [room.roomId]
  );
  assert.equal(store.getRoom(room.roomId, "bob").name, "Development");
});

test("agent sessions remain private and messages require both sessions to opt in", () => {
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("Project", "alice");
  store.addWorkspaceMember(
    workspace.workspaceId,
    "alice",
    "bob",
    WorkspaceRole.EDITOR
  );
  const room = store.createRoom(workspace.workspaceId, "alice", "Shared room");
  store.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);

  const aliceSession = store.createAgentSession(
    room.roomId,
    "alice",
    "codex",
    "Implementation"
  );
  const bobSession = store.createAgentSession(
    room.roomId,
    "bob",
    "claude",
    "Review"
  );

  for (const [sessionId, owner] of [
    [aliceSession.sessionId, "alice"],
    [bobSession.sessionId, "bob"],
  ] as const) {
    store.updateAgentSessionStatus(sessionId, owner, SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(sessionId, owner, SessionStatus.READY);
  }

  store.setAgentMessaging(aliceSession.sessionId, "alice", true);
  assert.throws(
    () =>
      store.sendAgentMessage(
        aliceSession.sessionId,
        bobSession.sessionId,
        "alice",
        "Please review this patch."
      ),
    AccessDeniedError
  );

  store.setAgentMessaging(bobSession.sessionId, "bob", true);
  const message = store.sendAgentMessage(
    aliceSession.sessionId,
    bobSession.sessionId,
    "alice",
    "Please review this patch."
  );

  assert.equal(message.senderSessionId, aliceSession.sessionId);
  assert.equal(message.recipientSessionId, bobSession.sessionId);
  assert.equal(store.listAgentMessages(bobSession.sessionId, "bob").length, 1);
  assert.throws(
    () => store.getAgentSession(aliceSession.sessionId, "bob"),
    AccessDeniedError
  );
});

test("room batch creation rolls back when one room cannot be created", () => {
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("Project", "alice");

  assert.throws(() =>
    store.createRooms([
      {
        workspaceId: workspace.workspaceId,
        actorUserId: "alice",
        name: "Development",
        options: { templateId: "software-development@1" },
      },
      {
        workspaceId: "missing-workspace",
        actorUserId: "alice",
        name: "Review",
      },
    ])
  );

  assert.deepEqual(store.listRooms(workspace.workspaceId, "alice"), []);
});

test("session lifecycle rejects invalid transitions", () => {
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("Project", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "Build");
  const session = store.createAgentSession(room.roomId, "alice", "codex", "Agent");

  assert.throws(() =>
    store.updateAgentSessionStatus(
      session.sessionId,
      "alice",
      SessionStatus.BUSY
    )
  );
});


test("wildcard resource grants authorize matching resources and explicit deny still wins", () => {
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("Project", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "Development");
  const session = store.createAgentSession(room.roomId, "alice", "codex", "Agent");

  store.updateAgentSessionStatus(session.sessionId, "alice", SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(session.sessionId, "alice", SessionStatus.READY);

  const policy = new ActionPolicy(store);
  policy.grantActionPermission({
    roomId: room.roomId,
    actorUserId: "alice",
    principalType: PrincipalType.SESSION,
    principalId: session.sessionId,
    resourceType: "*",
    resourceId: "*",
    operation: "read",
    effect: PermissionEffect.ALLOW,
  });

  const allowed = policy.authorizeAction({
    roomId: room.roomId,
    actorUserId: "alice",
    principalType: PrincipalType.SESSION,
    principalId: session.sessionId,
    resourceType: "browser_tab",
    resourceId: "tab_17",
    operation: "read",
  });
  assert.equal(allowed.allowed, true);

  policy.grantActionPermission({
    roomId: room.roomId,
    actorUserId: "alice",
    principalType: PrincipalType.SESSION,
    principalId: session.sessionId,
    resourceType: "browser_tab",
    resourceId: "tab_17",
    operation: "read",
    effect: PermissionEffect.DENY,
  });

  const denied = policy.authorizeAction({
    roomId: room.roomId,
    actorUserId: "alice",
    principalType: PrincipalType.SESSION,
    principalId: session.sessionId,
    resourceType: "browser_tab",
    resourceId: "tab_17",
    operation: "read",
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "explicit_deny");
});

function messageFixture(store = new InMemoryPlatformStore()) {
 const ws=store.createWorkspace("message test","alice"),room=store.createRoom(ws.workspaceId,"alice","room");
 store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
 const a=store.createAgentSession(room.roomId,"alice","codex","a"),b=store.createAgentSession(room.roomId,"bob","claude","b");
 for(const s of [a,b]){store.updateAgentSessionStatus(s.sessionId,s.ownerUserId,SessionStatus.CONNECTING);store.updateAgentSessionStatus(s.sessionId,s.ownerUserId,SessionStatus.READY);store.setAgentMessaging(s.sessionId,s.ownerUserId,true);}
 return {store,room,a,b};
}
test("room viewer downgrade withdraws both incoming/outgoing messaging and does not reactivate old consent",()=>{
 const {store,room,a,b}=messageFixture();store.sendAgentMessage(a.sessionId,b.sessionId,"alice","prior");
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
 assert.equal(store.getAgentSession(b.sessionId,"bob").messagingEnabled,false);
 assert.throws(()=>store.setAgentMessaging(b.sessionId,"bob",true),AccessDeniedError);
 assert.throws(()=>store.sendAgentMessage(a.sessionId,b.sessionId,"alice","no"),AccessDeniedError);
 assert.throws(()=>store.sendAgentMessage(b.sessionId,a.sessionId,"bob","no"),AccessDeniedError);
 assert.throws(()=>store.updateAgentSessionStatus(b.sessionId,"bob",SessionStatus.BUSY),AccessDeniedError);
 assert.equal(store.listAgentMessages(b.sessionId,"bob").length,1);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
 assert.equal(store.getAgentSession(b.sessionId,"bob").messagingEnabled,false);
 store.setAgentMessaging(b.sessionId,"bob",true);assert.equal(store.sendAgentMessage(b.sessionId,a.sessionId,"bob","new consent").body,"new consent");
});
test("bounded message page cursors are exclusive and owner-scoped",()=>{
 const {store,room,a,b}=messageFixture();
 for(let i=0;i<103;i++)store.sendAgentMessage(a.sessionId,b.sessionId,"alice",`m${i}`);
 const expected=store.listAgentMessages(a.sessionId,"alice");
 const latest=store.listAgentMessagePage(a.sessionId,"alice");assert.equal(latest.messages.length,100);assert.ok(latest.nextBefore);
 const older=store.listAgentMessagePage(a.sessionId,"alice",100,latest.nextBefore!);assert.equal(older.messages.length,3);assert.equal(older.nextBefore,null);
 assert.deepEqual([...older.messages,...latest.messages],expected);
 const c=store.createAgentSession(room.roomId,"alice","gemini","c");
 assert.throws(()=>store.listAgentMessagePage(c.sessionId,"alice",100,latest.nextBefore!),/cursor/);
 assert.throws(()=>store.listAgentMessagePage(a.sessionId,"bob"),AccessDeniedError);
 for(const limit of [0,101,1.5,NaN])assert.throws(()=>store.listAgentMessagePage(a.sessionId,"alice",limit));
});

test("action permission fence detects transient room role and session activity loss, not unrelated state",()=>{
 const store=new InMemoryPlatformStore(),policy=new ActionPolicy(store);
 const ws=store.createWorkspace("continuity","alice"),room=store.createRoom(ws.workspaceId,"alice","room");
 store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
 store.addWorkspaceMember(ws.workspaceId,"alice","carol",WorkspaceRole.EDITOR);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
 store.addRoomMember(room.roomId,"alice","carol",RoomRole.EDITOR);
 const session=store.createAgentSession(room.roomId,"bob","codex","fixture");
 store.updateAgentSessionStatus(session.sessionId,"bob",SessionStatus.CONNECTING);
 store.updateAgentSessionStatus(session.sessionId,"bob",SessionStatus.READY);
 const scope={roomId:room.roomId,actorUserId:"bob",principalType:PrincipalType.SESSION,principalId:session.sessionId,resourceType:"mcp_tool",resourceId:"fixture:echo",operation:"call"};
 policy.grantActionPermission({...scope,actorUserId:"alice"});
 const initial=policy.capturePermissionFence(scope);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
 store.addRoomMember(room.roomId,"alice","carol",RoomRole.VIEWER);
 store.updateAgentSessionStatus(session.sessionId,"bob",SessionStatus.BUSY);
 store.updateAgentSessionStatus(session.sessionId,"bob",SessionStatus.READY);
 assert.equal(policy.capturePermissionFence(scope),initial);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
 assert.throws(()=>policy.capturePermissionFence(scope),AccessDeniedError);
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
 const restored=policy.capturePermissionFence(scope);
 assert.notEqual(restored,initial);
 store.updateAgentSessionStatus(session.sessionId,"bob",SessionStatus.FAILED);
 assert.throws(()=>policy.capturePermissionFence(scope));
 store.updateAgentSessionStatus(session.sessionId,"bob",SessionStatus.CONNECTING);
 store.updateAgentSessionStatus(session.sessionId,"bob",SessionStatus.READY);
 assert.notEqual(policy.capturePermissionFence(scope),restored);
});
