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
