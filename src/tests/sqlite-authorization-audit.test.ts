import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionStatus, PermissionEffect, PrincipalType } from "../platform/security.js";
import { SQLiteActionPolicy, SQLitePlatformStore } from "../platform/sqlite.js";

test("SQLite authorization inserts exactly one audit without replaying historical rows", () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-auth-audit-"));
  const filename = join(directory, "platform.sqlite");
  let store: SQLitePlatformStore | undefined;
  try {
    store = new SQLitePlatformStore(filename);
    let policy = new SQLiteActionPolicy(store, store.database);
    const workspace = store.createWorkspace("Project", "alice");
    const room = store.createRoom(workspace.workspaceId, "alice", "Build");
    const request = {
      roomId: room.roomId, actorUserId: "alice",
      principalType: PrincipalType.USER, principalId: "alice",
      resourceType: "repository", resourceId: "project", operation: "read",
    };
    const denyRequest = { ...request, resourceId: "denied" };
    const absentRequest = { ...request, resourceId: "absent" };
    policy.grantActionPermission({ ...request, effect: PermissionEffect.ALLOW });
    policy.grantActionPermission({ ...denyRequest, effect: PermissionEffect.ALLOW });
    policy.grantActionPermission({ ...denyRequest, effect: PermissionEffect.DENY });
    const action = policy.beginActionOnce({ ...request, idempotencyKey: "already-finished" }).action;
    policy.finishAction({
      actionId: action.actionId, actorUserId: "alice", status: ActionStatus.SUCCEEDED,
      evidenceRef: "fixture:confirmed",
    });
    const before = policy.exportSnapshot();
    const fence = policy.capturePermissionFence(request);
    const count = () => Number(store!.database.prepare("SELECT COUNT(*) AS n FROM audit_events").get()!.n);
    assert.equal(count(), before.auditEvents.length);
    // Deterministic write-count proof: the old snapshot path attempted each of
    // these historical writes even when its ON CONFLICT clause was a no-op.
    for (const table of ["permission_grants", "action_records"]) {
      for (const event of ["INSERT", "UPDATE", "DELETE"]) {
        store.database.exec(`CREATE TEMP TRIGGER forbid_${table}_${event}
          BEFORE ${event} ON main.${table} BEGIN
          SELECT RAISE(ABORT, 'historical policy write forbidden');
          END;`);
      }
    }
    store.database.exec(`
      CREATE TEMP TRIGGER forbid_old_audit BEFORE INSERT ON main.audit_events
      WHEN EXISTS(SELECT 1 FROM audit_events WHERE event_id=NEW.event_id)
      BEGIN SELECT RAISE(ABORT, 'historical audit insert forbidden'); END;
      CREATE TEMP TRIGGER forbid_audit_update BEFORE UPDATE ON main.audit_events
      BEGIN SELECT RAISE(ABORT, 'historical audit update forbidden'); END;
      CREATE TEMP TRIGGER forbid_audit_delete BEFORE DELETE ON main.audit_events
      BEGIN SELECT RAISE(ABORT, 'historical audit delete forbidden'); END;
    `);
    const cases = [
      [request, true, "matching_allow_grant"],
      [denyRequest, false, "explicit_deny"],
      [absentRequest, false, "no_matching_grant"],
    ] as const;
    const added = [];
    for (const [input, allowed, reason] of cases) {
      const previousCount = count();
      const result = policy.authorizeAction(input);
      assert.deepEqual(result, { allowed, reason, auditEventId: result.auditEventId });
      assert.equal(count(), previousCount + 1);
      const latest = policy.listAuditEvents(room.roomId, "alice").at(-1)!;
      assert.deepEqual(latest, {
        eventId: result.auditEventId, roomId: room.roomId, actorUserId: "alice",
        eventType: allowed ? "action.authorized" : "action.denied",
        details: {
          principal_type: "user", principal_id: "alice", resource_type: "repository",
          resource_id: input.resourceId, operation: "read", allowed, reason,
        },
        createdAt: latest.createdAt,
      });
      assert.ok(Number.isFinite(Date.parse(latest.createdAt)));
      added.push(latest);
    }
    const committed = policy.exportSnapshot();
    assert.deepEqual(committed, { ...before, auditEvents: [...before.auditEvents, ...added] });
    assert.equal(policy.capturePermissionFence(request), fence);

    const other = store.createRoom(workspace.workspaceId, "alice", "Separate");
    assert.throws(() => policy.authorizeAction({ ...request, roomId: other.roomId, actorUserId: "mallory", principalId: "mallory" }));
    assert.deepEqual(policy.listAuditEvents(other.roomId, "alice"), []);
    assert.equal(count(), committed.auditEvents.length);

    // FAIL (rather than ABORT) can leave statement effects in a transaction.
    // A deliberate AFTER INSERT failure proves explicit transaction rollback,
    // including an already-inserted row, and no in-memory audit is published.
    store.database.exec(`
      CREATE TEMP TRIGGER fail_new_audit AFTER INSERT ON main.audit_events
      BEGIN SELECT RAISE(FAIL, 'fixture audit commit failure'); END;
    `);
    for (const [input] of cases) {
      assert.throws(() => policy.authorizeAction(input), /fixture audit commit failure/);
      assert.equal(count(), committed.auditEvents.length);
      assert.deepEqual(policy.exportSnapshot(), committed);
      assert.equal(policy.capturePermissionFence(request), fence);
    }
    store.database.exec("DROP TRIGGER fail_new_audit");
    const retry = policy.authorizeAction(request);
    assert.equal(retry.allowed, true);
    assert.equal(count(), committed.auditEvents.length + 1);
    const final = policy.exportSnapshot();
    store.close();
    store = new SQLitePlatformStore(filename);
    policy = new SQLiteActionPolicy(store, store.database);
    // TEMP triggers disappear on close; the canonical schema stays unchanged.
    assert.deepEqual(policy.exportSnapshot(), final);
    assert.equal(policy.authorizeAction(denyRequest).allowed, false);
    assert.equal(count(), final.auditEvents.length + 1);
  } finally {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
