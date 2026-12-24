import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ACPPlatformSessionManager, type ProviderCommand } from "../adapters/acp.js";
import { AccessDeniedError, SessionStatus, ValidationError } from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";

const fakeAgentPath = fileURLToPath(
  new URL("./fixtures/fake-acp-agent.mjs", import.meta.url)
);

function createManager() {
  const directory = mkdtempSync(join(tmpdir(), "uap-acp-"));
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("ACP test workspace", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "ACP test room");
  const command: ProviderCommand = {
    providerId: "gemini",
    executable: process.execPath,
    args: [fakeAgentPath],
    installHint: "The fake ACP process is included in this test suite.",
  };
  const manager = new ACPPlatformSessionManager(store, {
    workspaceRoot: join(directory, "workspaces"),
    startupTimeoutMs: 5_000,
    promptTimeoutMs: 5_000,
    permissionTimeoutMs: 5_000,
    providerCommands: { gemini: command },
  });
  return { directory, store, room, manager };
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 3_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the expected ACP state.");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("ACP rejects invalid provider identifiers before creating a session", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    await assert.rejects(
      manager.startSession({
        roomId: room.roomId,
        actorUserId: "alice",
        provider: 42 as unknown as string,
        label: "Invalid provider",
      }),
      ValidationError
    );
    assert.deepEqual(store.listRoomSessions(room.roomId, "alice"), []);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP starts independent child processes, performs a prompt, streams events, and stops", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    const first = await manager.startSession({
      roomId: room.roomId,
      actorUserId: "alice",
      provider: "gemini",
      label: "First agent",
      workingDirectory: "shared-project",
    });
    const second = await manager.startSession({
      roomId: room.roomId,
      actorUserId: "alice",
      provider: "gemini",
      label: "Second agent",
      workingDirectory: "shared-project",
    });

    assert.equal(first.session.status, SessionStatus.READY);
    assert.equal(second.session.status, SessionStatus.READY);
    assert.notEqual(first.session.sessionId, second.session.sessionId);
    assert.notEqual(first.acpSessionId, second.acpSessionId);
    assert.notEqual(first.processId, second.processId);
    assert.equal(first.workingDirectory, second.workingDirectory);

    const outcome = await manager.prompt(
      first.session.sessionId,
      "alice",
      "hello from the platform"
    );
    assert.equal(outcome.simulated, false);
    assert.equal(outcome.stopReason, "end_turn");
    assert.equal(outcome.response, "fake reply: hello from the platform");
    assert.equal(outcome.session.status, SessionStatus.READY);

    const events = manager.listSessionEvents(first.session.sessionId, "alice");
    assert.ok(
      events.some(
        (event) =>
          event.update.sessionUpdate === "agent_message_chunk" &&
          typeof (event.update.content as { text?: unknown }).text === "string"
      )
    );
    assert.deepEqual(manager.managedSessionIds("alice"), [
      first.session.sessionId,
      second.session.sessionId,
    ].sort());

    const stopped = await manager.stopSession(first.session.sessionId, "alice");
    assert.equal(stopped.status, SessionStatus.STOPPED);
    await manager.stopSession(second.session.sessionId, "alice");
  } finally {
    for (const sessionId of manager.managedSessionIds("alice")) {
      await manager.stopSession(sessionId, "alice");
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP permission requests are owner-controlled and fail closed by default", async () => {
  const { directory, room, manager } = createManager();
  try {
    const started = await manager.startSession({
      roomId: room.roomId,
      actorUserId: "alice",
      provider: "gemini",
      label: "Permission test",
    });

    const promptPromise = manager.prompt(
      started.session.sessionId,
      "alice",
      "ask-permission"
    );
    await waitUntil(
      () => manager.listPendingPermissions(started.session.sessionId, "alice").length > 0
    );

    const [permission] = manager.listPendingPermissions(
      started.session.sessionId,
      "alice"
    );
    assert.ok(permission);
    assert.equal(permission.toolCall.kind, "execute");
    assert.deepEqual(
      permission.options.map((option) => option.optionId),
      ["allow-once", "reject-once"]
    );

    assert.throws(
      () =>
        manager.resolvePermissionRequest(
          started.session.sessionId,
          "bob",
          permission.permissionId,
          "allow-once"
        ),
      AccessDeniedError
    );

    manager.resolvePermissionRequest(
      started.session.sessionId,
      "alice",
      permission.permissionId,
      "allow-once"
    );
    const approved = await promptPromise;
    assert.equal(approved.response, "permission granted");
    assert.equal(
      manager.listPendingPermissions(started.session.sessionId, "alice").length,
      0
    );

    const secondPrompt = manager.prompt(
      started.session.sessionId,
      "alice",
      "ask-permission"
    );
    await waitUntil(
      () => manager.listPendingPermissions(started.session.sessionId, "alice").length > 0
    );
    const [secondPermission] = manager.listPendingPermissions(
      started.session.sessionId,
      "alice"
    );
    manager.resolvePermissionRequest(
      started.session.sessionId,
      "alice",
      secondPermission.permissionId,
      "reject-once"
    );
    const rejected = await secondPrompt;
    assert.equal(rejected.response, "permission rejected");
    await manager.stopSession(started.session.sessionId, "alice");
  } finally {
    for (const sessionId of manager.managedSessionIds("alice")) {
      await manager.stopSession(sessionId, "alice");
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP sessions become failed when the provider process exits unexpectedly", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    const started = await manager.startSession({
      roomId: room.roomId,
      actorUserId: "alice",
      provider: "gemini",
      label: "Crash recovery",
    });

    await assert.rejects(
      manager.prompt(started.session.sessionId, "alice", "crash-now"),
      /ACP prompt failed/
    );

    assert.equal(
      store.getAgentSession(started.session.sessionId, "alice").status,
      SessionStatus.FAILED
    );
    assert.deepEqual(manager.managedSessionIds("alice"), []);
  } finally {
    for (const sessionId of manager.managedSessionIds("alice")) {
      await manager.stopSession(sessionId, "alice");
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP rejects oversized newline-free stdout and marks the session failed", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    const started = await manager.startSession({
      roomId: room.roomId,
      actorUserId: "alice",
      provider: "gemini",
      label: "Oversized protocol response",
    });

    await assert.rejects(
      manager.prompt(started.session.sessionId, "alice", "stdout-flood"),
      /ACP prompt failed/
    );
    assert.equal(
      store.getAgentSession(started.session.sessionId, "alice").status,
      SessionStatus.FAILED
    );
    assert.deepEqual(manager.managedSessionIds("alice"), []);
  } finally {
    for (const sessionId of manager.managedSessionIds("alice")) {
      await manager.stopSession(sessionId, "alice");
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP sessions cannot select a working directory outside the configured root", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    await assert.rejects(
      manager.startSession({
        roomId: room.roomId,
        actorUserId: "alice",
        provider: "gemini",
        label: "Unsafe directory",
        workingDirectory: "../outside",
      }),
      /working_directory/
    );
    const sessions = store.listRoomSessions(room.roomId, "alice");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].status, SessionStatus.FAILED);
    assert.deepEqual(manager.managedSessionIds("alice"), []);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
