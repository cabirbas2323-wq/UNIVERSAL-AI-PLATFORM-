import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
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

    const beginInput = {
      roomId: room.roomId,
      actorUserId: "alice",
      principalType: PrincipalType.USER,
      principalId: "alice",
      resourceType: "repository",
      resourceId: "project-repo",
      operation: "read",
      idempotencyKey: "read-project-repo-once",
    };
    const { action, created } = firstPolicy.beginActionOnce(beginInput);
    assert.equal(created, true);
    assert.deepEqual(firstPolicy.beginActionOnce(beginInput), { action, created: false });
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
    const replay = reopenedPolicy.beginActionOnce(beginInput);
    assert.equal(replay.created, false);
    assert.equal(replay.action.actionId, action.actionId);
    assert.equal(replay.action.status, ActionStatus.SUCCEEDED);

    const auditTypes = reopenedPolicy
      .listAuditEvents(room.roomId, "alice")
      .map((event) => event.eventType);
    assert.ok(auditTypes.includes("permission.granted"));
    assert.equal(auditTypes.filter(type => type === "action.started").length, 1);
    assert.ok(auditTypes.includes("action.succeeded"));

    reopenedStore.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("interrupted actions become unverified once, retaining idempotency across restarts", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-recover-"));
  const db = join(directory, "platform.sqlite");
  let store = new SQLitePlatformStore(db);
  try {
    let policy = new SQLiteActionPolicy(store, store.database);
    const workspace = store.createWorkspace("Project", "alice");
    const room = store.createRoom(workspace.workspaceId, "alice", "Build");
    const request = {
      roomId: room.roomId, actorUserId: "alice", principalType: PrincipalType.USER,
      principalId: "alice", resourceType: "repository", resourceId: "test",
      operation: "read", idempotencyKey: "once",
    };
    policy.grantActionPermission({ ...request, effect: PermissionEffect.ALLOW });
    const { action } = policy.beginActionOnce(request);
    assert.equal(action.status, ActionStatus.RUNNING);
    store.close();
    for (let iteration = 0; iteration < 2; iteration++) {
      store = new SQLitePlatformStore(db);
      policy = new SQLiteActionPolicy(store, store.database);
      const replay = policy.beginActionOnce(request);
      assert.equal(replay.created, false);
      assert.equal(replay.action.actionId, action.actionId);
      assert.equal(replay.action.status, ActionStatus.UNVERIFIED);
      assert.equal(replay.action.evidenceRef, null);
      assert.equal(replay.action.errorCode, "runtime_restart_outcome_unknown");
      const audits = policy.listAuditEvents(room.roomId, "alice");
      const recovery = audits.filter(event => event.details.reason === "runtime_restart");
      assert.equal(recovery.length, 1);
      assert.equal(recovery[0]?.actorUserId, "system:runtime-recovery");
      assert.equal(recovery[0]?.details.action_id, action.actionId);
      assert.equal(audits.filter(event => event.eventType === "action.started").length, 1);
      store.close();
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("failed persistence rolls back the action reservation and audit, allowing a safe retry", () => {
  const store = new SQLitePlatformStore(":memory:");
  try {
    const policy = new SQLiteActionPolicy(store, store.database);
    const workspace = store.createWorkspace("Project", "alice");
    const room = store.createRoom(workspace.workspaceId, "alice", "Build");
    const request = {
      roomId: room.roomId, actorUserId: "alice", principalType: PrincipalType.USER,
      principalId: "alice", resourceType: "repository", resourceId: "test",
      operation: "read", idempotencyKey: "retry-after-abort",
    };
    policy.grantActionPermission({ ...request, effect: PermissionEffect.ALLOW });
    store.database.exec(`CREATE TRIGGER reject_started_audit BEFORE INSERT ON audit_events
      WHEN NEW.event_type = 'action.started' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);
    assert.throws(() => policy.beginActionOnce(request), /simulated failure/);
    assert.equal(policy.exportSnapshot().actions.length, 0);
    assert.equal(policy.listAuditEvents(room.roomId, "alice").length, 1);
    assert.equal(store.database.prepare("SELECT COUNT(*) AS count FROM action_records").get()?.count, 0);
    assert.equal(store.database.prepare("SELECT COUNT(*) AS count FROM audit_events").get()?.count, 1);
    store.database.exec("DROP TRIGGER reject_started_audit");
    assert.equal(policy.beginActionOnce(request).created, true);
    assert.equal(policy.beginActionOnce(request).created, false);
  } finally {
    store.close();
  }
});

test("SQLite rejects unknown or unversioned schemas without stamping or rebuilding them", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-schema-"));
  try {
    const cases = [
      { name: "unversioned", setup: "CREATE TABLE legacy (value TEXT); INSERT INTO legacy VALUES ('keep');", error: /unversioned/ },
      { name: "future", setup: "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT); INSERT INTO schema_migrations VALUES (4, 'future');", error: /schema version/ },
      { name: "incomplete", setup: "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT); INSERT INTO schema_migrations VALUES (1, 'old');", error: /Incomplete/ },
    ];
    for (const item of cases) {
      const path = join(directory, item.name + ".sqlite");
      const first = new DatabaseSync(path);
      first.exec(item.setup);
      const before = first.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all();
      first.close();
      assert.throws(() => new SQLitePlatformStore(path), item.error);
      const verify = new DatabaseSync(path, { readOnly: true });
      try {
        assert.deepEqual(verify.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all(), before);
        if (item.name === "unversioned") {
          assert.equal(verify.prepare("SELECT value FROM legacy").get()?.value, "keep");
        } else {
          assert.equal(verify.prepare("SELECT version FROM schema_migrations").get()?.version,
            item.name === "future" ? 4 : 1);
        }
      } finally {
        verify.close();
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("SQLite store close truly closes the minimum-runtime handle and is idempotent", () => {
  const store = new SQLitePlatformStore(":memory:");
  assert.equal(store.database.prepare("SELECT 1 AS n").get()?.n, 1);
  store.close();
  assert.throws(() => store.database.prepare("SELECT 1"), { code: "ERR_INVALID_STATE" });
  assert.doesNotThrow(() => store.close());
});

test("SQLite store close tolerates already closed publicly exposed database", () => {
  const store = new SQLitePlatformStore(":memory:");
  store.database.close();
  assert.doesNotThrow(() => store.close());
  assert.doesNotThrow(() => store.close());
  assert.throws(() => store.database.prepare("SELECT 1"), { code: "ERR_INVALID_STATE" });
});

test("SQLite commits a viewer downgrade and consent withdrawal atomically",()=>{
 const dir=mkdtempSync(join(tmpdir(),"uap-demote-")),path=join(dir,"db.sqlite");let store=new SQLitePlatformStore(path);
 try{const ws=store.createWorkspace("test","alice"),r=store.createRoom(ws.workspaceId,"alice","room");
 store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);store.addRoomMember(r.roomId,"alice","bob",RoomRole.EDITOR);
 const b=store.createAgentSession(r.roomId,"bob","claude","review");store.updateAgentSessionStatus(b.sessionId,"bob",SessionStatus.CONNECTING);store.updateAgentSessionStatus(b.sessionId,"bob",SessionStatus.READY);store.setAgentMessaging(b.sessionId,"bob",true);
 store.addRoomMember(r.roomId,"alice","bob",RoomRole.VIEWER);
 const row=store.database.prepare("SELECT messaging_enabled FROM agent_sessions WHERE session_id=?").get(b.sessionId);assert.equal(row?.messaging_enabled,0);
 store.close();store=new SQLitePlatformStore(path);assert.equal(store.getAgentSession(b.sessionId,"bob").messagingEnabled,false);
 assert.equal(store.requireRoomRole(r.roomId,"bob",new Set([RoomRole.VIEWER])),RoomRole.VIEWER);
 assert.throws(()=>store.setAgentMessaging(b.sessionId,"bob",true));
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("SQLite runtime rejects an unexpected trigger before replay or recovery writes", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-schema-trigger-"));
  const path = join(directory, "runtime.sqlite");
  const store = new SQLitePlatformStore(path);
  try {
    const workspace = store.createWorkspace("Before", "owner");
    store.database.exec("CREATE TRIGGER unexpected UPDATE ON workspaces BEGIN DELETE FROM workspace_members; END;");
    store.close();
    assert.throws(() => new SQLitePlatformStore(path), /Unexpected SQLite schema objects/);
    const inspection = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(inspection.prepare("SELECT name FROM workspaces WHERE workspace_id = ?").get(workspace.workspaceId)?.name, "Before");
      assert.equal(inspection.prepare("SELECT COUNT(*) AS count FROM workspace_members").get()?.count, 1);
    } finally {
      inspection.close();
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("SQLite writer lease prevents duplicate recovery and releases after close", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-single-writer-"));
  const path = join(directory, "runtime.sqlite");
  let writer = new SQLitePlatformStore(path);
  try {
    const workspace = writer.createWorkspace("Lease fixture", "owner");
    assert.throws(() => new SQLitePlatformStore(path), /one runtime per database/);
    writer.close();
    writer = new SQLitePlatformStore(path);
    assert.equal(writer.listWorkspacesForUser("owner").find(item => item.workspaceId === workspace.workspaceId)?.name, "Lease fixture");
  } finally {
    writer.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("SQLite role continuity invalidates old process-local permission fence even after promotion",()=>{
 const store=new SQLitePlatformStore(":memory:");
 try{
   const policy=new SQLiteActionPolicy(store,store.database);
   const ws=store.createWorkspace("continuity","alice"),room=store.createRoom(ws.workspaceId,"alice","room");
   store.addWorkspaceMember(ws.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
   store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
   const scope={roomId:room.roomId,actorUserId:"bob",principalType:PrincipalType.USER,principalId:"bob",resourceType:"local_resource",resourceId:"fixture",operation:"review"};
   policy.grantActionPermission({...scope,actorUserId:"alice"});
   const fence=policy.capturePermissionFence(scope);
   store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
   assert.equal(policy.capturePermissionFence(scope),fence);
   store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
   store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
   assert.notEqual(policy.capturePermissionFence(scope),fence);
   const promoted=policy.capturePermissionFence(scope);
   // Rollback/restore cannot resurrect any in-flight pre-rollback authorization.
   assert.throws(()=>store.addRoomMember(room.roomId,"bob","missing",RoomRole.EDITOR));
   assert.notEqual(policy.capturePermissionFence(scope),promoted);
 }finally{store.close();}
});

test("SQLite moves an unstarted agent atomically and preserves both statuses on reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-sqlite-move-"));
  const path = join(directory, "platform.sqlite");
  const store = new SQLitePlatformStore(path);
  try {
    const workspace = store.createWorkspace("Move", "alice");
    const source = store.createRoom(workspace.workspaceId, "alice", "Source");
    const target = store.createRoom(workspace.workspaceId, "alice", "Target", { roomId: "move_target" });
    const original = store.createAgentSession(source.roomId, "alice", "local", "Move label");

    // Reject the destination insert after the source update has run in the transaction.
    store.database.exec(`
      CREATE TEMP TRIGGER fail_move_insert BEFORE INSERT ON agent_sessions
      WHEN NEW.room_id = 'move_target' BEGIN SELECT RAISE(ABORT, 'fixture move failure'); END
    `);
    assert.throws(() => store.moveCreatedAgentSession(original.sessionId, "alice", target.roomId), /fixture move failure/);
    assert.deepEqual(store.getAgentSession(original.sessionId, "alice"), original);
    assert.deepEqual(store.listRoomSessions(target.roomId, "alice"), []);
    assert.equal(store.database.prepare("SELECT status FROM agent_sessions WHERE session_id = ?").get(original.sessionId)?.status,
      SessionStatus.CREATED);
    assert.equal(store.database.prepare("SELECT COUNT(*) AS count FROM agent_sessions WHERE room_id = ?").get(target.roomId)?.count, 0);
    store.database.exec("DROP TRIGGER fail_move_insert");

    const moved = store.moveCreatedAgentSession(original.sessionId, "alice", target.roomId);
    assert.notEqual(moved.session.sessionId, original.sessionId);
    store.close();
    const reopened = new SQLitePlatformStore(path);
    try {
      assert.deepEqual(reopened.getAgentSession(original.sessionId, "alice"), moved.sourceSession);
      assert.deepEqual(reopened.listRoomSessions(target.roomId, "alice"), [moved.session]);
      assert.equal(moved.sourceSession.status, SessionStatus.STOPPED);
      assert.equal(moved.session.status, SessionStatus.CREATED);
      assert.equal(moved.session.messagingEnabled, false);
      assert.throws(() => reopened.moveCreatedAgentSession(original.sessionId, "alice", target.roomId), /unstarted/);
    } finally {
      reopened.close();
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
