import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { realpath } from "node:fs/promises";
import { getProviderCommand } from "../adapters/acp.js";
import { AccessDeniedError, RoomRole, ValidationError, WorkspaceRole } from "../platform/models.js";
import { mkdirInside } from "../platform/safe-dir.js";
import { ActionPolicy, ActionStatus, PermissionEffect, PrincipalType } from "../platform/security.js";
import { InMemoryPlatformStore } from "../platform/store.js";

function setup() {
  const store = new InMemoryPlatformStore();
  const policy = new ActionPolicy(store);
  const ws = store.createWorkspace("w", "own");
  const room = store.createRoom(ws.workspaceId, "own", "r");
  store.addWorkspaceMember(ws.workspaceId, "own", "bob", WorkspaceRole.EDITOR);
  store.addRoomMember(room.roomId, "own", "bob", RoomRole.EDITOR);
  const base = {
    roomId: room.roomId,
    actorUserId: "own",
    principalType: PrincipalType.USER,
    principalId: "bob",
    resourceType: "file",
    resourceId: "1",
    operation: "read",
  };
  return { store, policy, roomId: room.roomId, base };
}

test("a symlink cannot create directories outside the workspace", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "uap-dir-")));
  const root = join(dir, "root");
  const outside = join(dir, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  symlinkSync(outside, join(root, "link"), "junction");
  try {
    await assert.rejects(mkdirInside(root, "link/created"), ValidationError);
    assert.equal(existsSync(join(outside, "created")), false);
    assert.equal(await mkdirInside(root, "a/b"), join(await realpath(root), "a", "b"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("wildcard grants work", () => {
  const { policy, base } = setup();
  policy.grantActionPermission({ ...base, resourceType: "*", effect: PermissionEffect.ALLOW });
  const action = policy.beginAction({ ...base, actorUserId: "bob", idempotencyKey: "k" });
  assert.equal(action.status, ActionStatus.RUNNING);
});

test("a demoted user cannot finish actions or start session work", () => {
  const { store, policy, roomId, base } = setup();
  policy.grantActionPermission({ ...base, effect: PermissionEffect.ALLOW });
  const action = policy.beginAction({ ...base, actorUserId: "bob", idempotencyKey: "k" });
  const session = store.createAgentSession(roomId, "bob", "gemini", "s");
  store.addRoomMember(roomId, "own", "bob", RoomRole.VIEWER);
  assert.throws(
    () => policy.finishAction({ actionId: action.actionId, actorUserId: "bob", status: ActionStatus.FAILED }),
    AccessDeniedError
  );
  assert.throws(
    () => store.updateAgentSessionStatus(session.sessionId, "bob", "connecting" as never),
    AccessDeniedError
  );
});

test("audit limit returns the newest events", () => {
  const { policy, roomId, base } = setup();
  policy.grantActionPermission({ ...base, effect: PermissionEffect.ALLOW });
  policy.grantActionPermission({ ...base, operation: "write", effect: PermissionEffect.ALLOW });
  const [last] = policy.listAuditEvents(roomId, "own", 1);
  assert.equal(last?.details.operation, "write");
});

test("prototype names are not providers", () => {
  for (const name of ["constructor", "__proto__", "tostring"]) {
    assert.throws(() => getProviderCommand(name), ValidationError);
  }
});
