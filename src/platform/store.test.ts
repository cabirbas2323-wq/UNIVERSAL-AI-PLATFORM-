import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RoomRole, SessionStatus, WorkspaceRole } from "./models.js";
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
