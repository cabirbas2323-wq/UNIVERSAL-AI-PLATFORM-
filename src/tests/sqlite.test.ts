import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";
import { SQLiteActionPolicy, SQLitePlatformStore } from "../platform/sqlite.js";
import {
  ActionStatus,
  PermissionEffect,
  PrincipalType,
} from "../platform/security.js";

test("SQLite restores rooms, sessions, messages, grants, actions, and audit after restart", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-sqlite-"));
  const databasePath = join(directory, "platform.sqlite");

  try {
    const firstStore = new SQLitePlatformStore(databasePath);
    const firstPolicy = new SQLiteActionPolicy(firstStore, firstStore.database);

    const workspace = firstStore.createWorkspace("Persistent project", "alice", {
      workspaceId: "ws_persistent",
    });
    firstStore.addWorkspaceMember(
      workspace.workspaceId,
      "alice",
      "bob",
      WorkspaceRole.EDITOR
    );
    assert.throws(() =>
      firstStore.createRooms([
        {
          workspaceId: workspace.workspaceId,
          actorUserId: "alice",
          name: "Should roll back",
          options: { templateId: "software-development@1" },
        },
        {
          workspaceId: "missing-workspace",
          actorUserId: "alice",
          name: "Invalid",
        },
      ])
    );
    assert.deepEqual(firstStore.listRooms(workspace.workspaceId, "alice"), []);

    const room = firstStore.createRoom(
      workspace.workspaceId,
      "alice",
      "Development",
      { roomId: "room_persistent" }
    );
    firstStore.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);

    const aliceSession = firstStore.createAgentSession(
      room.roomId,
      "alice",
      "codex",
      "Implementation",
      { sessionId: "session_alice" }
    );
    const bobSession = firstStore.createAgentSession(
      room.roomId,
      "bob",
      "claude",
      "Review",
      { sessionId: "session_bob" }
    );

    for (const [sessionId, owner] of [
      [aliceSession.sessionId, "alice"],
      [bobSession.sessionId, "bob"],
    ] as const) {
      firstStore.updateAgentSessionStatus(sessionId, owner, SessionStatus.CONNECTING);
      firstStore.updateAgentSessionStatus(sessionId, owner, SessionStatus.READY);
      firstStore.setAgentMessaging(sessionId, owner, true);
    }

    firstStore.sendAgentMessage(
      aliceSession.sessionId,
      bobSession.sessionId,
      "alice",
      "Please review the implementation."
    );

    const grant = firstPolicy.grantActionPermission({
      roomId: room.roomId,
      actorUserId: "alice",
      principalType: PrincipalType.USER,
      principalId: "alice",
      resourceType: "repository",
      resourceId: "project-repo",
      operation: "read",
      effect: PermissionEffect.ALLOW,
    });
    assert.equal(grant.effect, PermissionEffect.ALLOW);

    const action = firstPolicy.beginAction({
      roomId: room.roomId,
      actorUserId: "alice",
      principalType: PrincipalType.USER,
      principalId: "alice",
      resourceType: "repository",
      resourceId: "project-repo",
      operation: "read",
      idempotencyKey: "read-project-repo-once",
    });
    assert.equal(action.status, ActionStatus.RUNNING);
    firstPolicy.finishAction({
      actionId: action.actionId,
      actorUserId: "alice",
      status: ActionStatus.SUCCEEDED,
      evidenceRef: "test:evidence:read-confirmed",
    });

    firstStore.close();

    const reopenedStore = new SQLitePlatformStore(databasePath);
    const reopenedPolicy = new SQLiteActionPolicy(reopenedStore, reopenedStore.database);

    assert.equal(
      reopenedStore.listWorkspacesForUser("alice")[0]?.workspaceId,
      "ws_persistent"
    );
    assert.equal(reopenedStore.listRooms(room.workspaceId, "bob")[0]?.roomId, room.roomId);
    assert.equal(
      reopenedStore.listAgentMessages(bobSession.sessionId, "bob")[0]?.body,
      "Please review the implementation."
    );

    // Old provider processes are not assumed to have survived a platform restart.
    assert.equal(
      reopenedStore.getAgentSession(aliceSession.sessionId, "alice").status,
      SessionStatus.FAILED
    );
    assert.equal(
      reopenedStore.getAgentSession(aliceSession.sessionId, "alice").messagingEnabled,
      false
    );

    assert.equal(
      reopenedPolicy.listActionPermissionGrants(room.roomId, "alice")[0]?.grantId,
      grant.grantId
    );
    const auditTypes = reopenedPolicy
      .listAuditEvents(room.roomId, "alice")
      .map((event) => event.eventType);
    assert.ok(auditTypes.includes("permission.granted"));
    assert.ok(auditTypes.includes("action.started"));
    assert.ok(auditTypes.includes("action.succeeded"));

    reopenedStore.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
