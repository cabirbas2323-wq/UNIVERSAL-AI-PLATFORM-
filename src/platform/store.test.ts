import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RoomRole, SessionStatus, WorkspaceRole } from "./models.js";
import {
  ActionPolicy,
  ActionStatus,
  PermissionEffect,
  PrincipalType,
} from "./security.js";
import { SqlitePlatformStore } from "./store.js";

test("SQLite store restores workspaces, rooms, sessions, and messages", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-store-"));
  const databasePath = join(directory, "platform.sqlite");

  try {
    const first = new SqlitePlatformStore(databasePath);
    const workspace = first.createWorkspace("Persistent Workspace", "user_owner", {
      workspaceId: "ws_persistent",
    });

    first.addWorkspaceMember(
      workspace.workspaceId,
      "user_owner",
      "user_editor",
      WorkspaceRole.EDITOR
    );
    const room = first.createRoom(
      workspace.workspaceId,
      "user_owner",
      "Software Room",
      { roomId: "room_persistent" }
    );
    first.addRoomMember(
      room.roomId,
      "user_owner",
      "user_editor",
      RoomRole.EDITOR
    );
    const sender = first.createAgentSession(
      room.roomId,
      "user_owner",
      "codex",
      "Sender",
      { sessionId: "session_sender" }
    );
    const recipient = first.createAgentSession(
      room.roomId,
      "user_owner",
      "claude",
      "Recipient",
      { sessionId: "session_recipient" }
    );
    first.updateAgentSessionStatus(
      sender.sessionId,
      "user_owner",
      SessionStatus.CONNECTING
    );
    first.updateAgentSessionStatus(sender.sessionId, "user_owner", SessionStatus.READY);
    first.updateAgentSessionStatus(
      recipient.sessionId,
      "user_owner",
      SessionStatus.CONNECTING
    );
    first.updateAgentSessionStatus(recipient.sessionId, "user_owner", SessionStatus.READY);
    first.setAgentMessaging(sender.sessionId, "user_owner", true);
    first.setAgentMessaging(recipient.sessionId, "user_owner", true);
    first.sendAgentMessage(
      sender.sessionId,
      recipient.sessionId,
      "user_owner",
      "Implement the persistent store"
    );
    first.close();

    const second = new SqlitePlatformStore(databasePath);
    assert.equal(second.listWorkspacesForUser("user_owner")[0]?.workspaceId, workspace.workspaceId);
    assert.equal(second.listRooms(workspace.workspaceId, "user_owner")[0]?.roomId, room.roomId);
    assert.equal(second.listRoomSessions(room.roomId, "user_owner").length, 2);
    assert.equal(
      second.listAgentMessages(sender.sessionId, "user_owner")[0]?.body,
      "Implement the persistent store"
    );
    second.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("SQLite store restores grants, action outcomes, and audit history", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-policy-"));
  const databasePath = join(directory, "platform.sqlite");

  try {
    const firstStore = new SqlitePlatformStore(databasePath);
    const workspace = firstStore.createWorkspace("Policy Workspace", "owner");
    const room = firstStore.createRoom(workspace.workspaceId, "owner", "Policy Room");
    const session = firstStore.createAgentSession(room.roomId, "owner", "codex", "Agent");
    firstStore.updateAgentSessionStatus(
      session.sessionId,
      "owner",
      SessionStatus.CONNECTING
    );
    firstStore.updateAgentSessionStatus(
      session.sessionId,
      "owner",
      SessionStatus.READY
    );
    const firstPolicy = new ActionPolicy(firstStore);
    firstPolicy.grantActionPermission({
      roomId: room.roomId,
      actorUserId: "owner",
      principalType: PrincipalType.SESSION,
      principalId: session.sessionId,
      resourceType: "repository",
      resourceId: "repo_1",
      operation: "read",
      effect: PermissionEffect.ALLOW,
    });
    const action = firstPolicy.beginAction({
      roomId: room.roomId,
      actorUserId: "owner",
      principalType: PrincipalType.SESSION,
      principalId: session.sessionId,
      resourceType: "repository",
      resourceId: "repo_1",
      operation: "read",
      idempotencyKey: "read-repo-1",
    });
    firstPolicy.finishAction({
      actionId: action.actionId,
      actorUserId: "owner",
      status: ActionStatus.SUCCEEDED,
      evidenceRef: "evidence_1",
    });
    firstStore.close();

    const secondStore = new SqlitePlatformStore(databasePath);
    const secondPolicy = new ActionPolicy(secondStore);
    assert.equal(
      secondPolicy.listActionPermissionGrants(room.roomId, "owner").length,
      1
    );
    assert.equal(secondPolicy.listAuditEvents(room.roomId, "owner").length, 3);
    const retried = secondPolicy.beginAction({
      roomId: room.roomId,
      actorUserId: "owner",
      principalType: PrincipalType.SESSION,
      principalId: session.sessionId,
      resourceType: "repository",
      resourceId: "repo_1",
      operation: "read",
      idempotencyKey: "read-repo-1",
    });
    assert.equal(retried.actionId, action.actionId);
    assert.equal(retried.status, ActionStatus.SUCCEEDED);
    secondStore.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
