import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ACPPlatformSessionManager, type ProviderCommand } from "../adapters/acp.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { TaskHandoffQueue } from "../platform/task-handoff.js";

test("SQLite handoff execution ledger is at-most-once across restart and keeps no prompt or response text", async () => {
  const root = mkdtempSync(join(tmpdir(), "uap-handoff-durable-"));
  const path = join(root, "platform.sqlite");
  const fixture = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
  let store = new SQLitePlatformStore(path);
  let manager: ACPPlatformSessionManager | undefined;
  try {
    const workspace = store.createWorkspace("Durable handoff", "durable-alice");
    const room = store.createRoom(workspace.workspaceId, "durable-alice", "Same room");
    store.addWorkspaceMember(workspace.workspaceId, "durable-alice", "durable-bob", WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId, "durable-alice", "durable-bob", RoomRole.EDITOR);
    const command: ProviderCommand = { providerId: "gemini", executable: process.execPath, args: [fixture], installHint: "fixture" };
    manager = new ACPPlatformSessionManager(store, { workspaceRoot: join(root, "workspaces"), providerCommands: { gemini: command },
      startupTimeoutMs: 5_000, promptTimeoutMs: 5_000, permissionTimeoutMs: 5_000 });
    const sender = await manager.startSession({ roomId: room.roomId, actorUserId: "durable-alice", provider: "gemini", label: "Sender" });
    const receiver = await manager.startSession({ roomId: room.roomId, actorUserId: "durable-bob", provider: "gemini", label: "Receiver" });
    store.setAgentMessaging(sender.session.sessionId, "durable-alice", true);
    store.setAgentMessaging(receiver.session.sessionId, "durable-bob", true);
    const queue = new TaskHandoffQueue(store, id => manager!.assertNotStopping(id), Date.now, task => {
      const active = manager?.activePrompt(task.recipientSessionId, "durable-bob");
      if (active && active.clientRequestId === task.execution?.clientRequestId) {
        try { manager?.cancelPrompt(task.recipientSessionId, "durable-bob", active.promptRunId); } catch {}
      }
    }, store);

    const body = "Persist only status metadata.";
    const completedOffer = queue.offer(sender.session.sessionId, receiver.session.sessionId, "durable-alice", body, "durable-complete").task;
    queue.decide(receiver.session.sessionId, "durable-bob", completedOffer.taskId, "accept");
    const completedNonce = randomUUID();
    assert.equal(queue.beginExecution(receiver.session.sessionId, "durable-bob", completedOffer.taskId, body, completedNonce).created, true);
    const concurrentRetry = queue.beginExecution(receiver.session.sessionId, "durable-bob", completedOffer.taskId, body, completedNonce);
    assert.equal(concurrentRetry.created, false, "a duplicate nonce cannot reserve another provider call");
    assert.throws(() => queue.beginExecution(receiver.session.sessionId, "durable-bob", completedOffer.taskId, body, randomUUID()),
      error => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 409);
    const completedPrompt = manager.prompt(receiver.session.sessionId, "durable-bob", body, completedNonce);
    const active = manager.activePrompt(receiver.session.sessionId, "durable-bob");
    assert.ok(active?.clientRequestId === completedNonce);
    queue.attachPromptRun(receiver.session.sessionId, "durable-bob", completedOffer.taskId, completedNonce, active.promptRunId);
    const completedOutcome = await completedPrompt;
    const completed = queue.finishExecution(receiver.session.sessionId, "durable-bob", completedOffer.taskId, completedNonce, completedOutcome);
    assert.equal(completed.state, "completed");
    assert.equal(store.readHandoffExecution(completedOffer.taskId)?.status, "completed");
    assert.throws(() => queue.readExecutionRecord(sender.session.sessionId, "durable-alice", completedOffer.taskId),
      error => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404,
      "the sender cannot read the recipient's private execution receipt");

    const cancelOffer = queue.offer(sender.session.sessionId, receiver.session.sessionId, "durable-alice", "hold-cancel", "durable-cancel").task;
    queue.decide(receiver.session.sessionId, "durable-bob", cancelOffer.taskId, "accept");
    const cancelNonce = randomUUID();
    queue.beginExecution(receiver.session.sessionId, "durable-bob", cancelOffer.taskId, "hold-cancel", cancelNonce);
    const cancelPrompt = manager.prompt(receiver.session.sessionId, "durable-bob", "hold-cancel", cancelNonce);
    const cancelActive = manager.activePrompt(receiver.session.sessionId, "durable-bob");
    assert.ok(cancelActive?.clientRequestId === cancelNonce);
    queue.attachPromptRun(receiver.session.sessionId, "durable-bob", cancelOffer.taskId, cancelNonce, cancelActive.promptRunId);
    queue.markExecutionCancellationRequested(receiver.session.sessionId, "durable-bob", cancelOffer.taskId, cancelNonce, cancelActive.promptRunId);
    manager.cancelPrompt(receiver.session.sessionId, "durable-bob", cancelActive.promptRunId);
    const cancelOutcome = await cancelPrompt;
    assert.equal(cancelOutcome.stopReason, "cancelled");
    assert.equal(queue.finishExecution(receiver.session.sessionId, "durable-bob", cancelOffer.taskId, cancelNonce, cancelOutcome).state, "cancelled");
    assert.equal(store.readHandoffExecution(cancelOffer.taskId)?.status, "cancelled");

    const revokedOffer = queue.offer(sender.session.sessionId, receiver.session.sessionId, "durable-alice", "hold-cancel", "durable-revoke").task;
    queue.decide(receiver.session.sessionId, "durable-bob", revokedOffer.taskId, "accept");
    const revokeNonce = randomUUID();
    queue.beginExecution(receiver.session.sessionId, "durable-bob", revokedOffer.taskId, "hold-cancel", revokeNonce);
    const revokedPrompt = manager.prompt(receiver.session.sessionId, "durable-bob", "hold-cancel", revokeNonce);
    const revokedActive = manager.activePrompt(receiver.session.sessionId, "durable-bob");
    assert.ok(revokedActive?.clientRequestId === revokeNonce);
    queue.attachPromptRun(receiver.session.sessionId, "durable-bob", revokedOffer.taskId, revokeNonce, revokedActive.promptRunId);
    queue.revoke(receiver.session.sessionId);
    assert.equal(store.readHandoffExecution(revokedOffer.taskId)?.status, "revoked");
    assert.throws(() => queue.readExecutionRecord(receiver.session.sessionId, "durable-bob", revokedOffer.taskId),
      error => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404,
      "revocation hides the linked receipt immediately");
    await revokedPrompt.catch(() => {});
    assert.equal(queue.failExecution(receiver.session.sessionId, "durable-bob", revokedOffer.taskId, revokeNonce), null,
      "a late provider outcome cannot restore a revoked task or expose its response");
    assert.equal(store.readHandoffExecution(revokedOffer.taskId)?.status, "revoked");

    const crashOffer = queue.offer(sender.session.sessionId, receiver.session.sessionId, "durable-alice", "crash-now", "durable-crash").task;
    queue.decide(receiver.session.sessionId, "durable-bob", crashOffer.taskId, "accept");
    const crashNonce = randomUUID();
    assert.equal(queue.beginExecution(receiver.session.sessionId, "durable-bob", crashOffer.taskId, "crash-now", crashNonce).created, true);
    const crashPrompt = manager.prompt(receiver.session.sessionId, "durable-bob", "crash-now", crashNonce);
    void crashPrompt.catch(() => {});
    const crashActive = manager.activePrompt(receiver.session.sessionId, "durable-bob");
    assert.ok(crashActive?.clientRequestId === crashNonce);
    queue.attachPromptRun(receiver.session.sessionId, "durable-bob", crashOffer.taskId, crashNonce, crashActive.promptRunId);
    await assert.rejects(crashPrompt, /ACP prompt failed/);
    assert.equal(store.readHandoffExecution(crashOffer.taskId)?.status, "running",
      "simulated server loss before result finalization leaves only a running reservation");



    const columns = store.database.prepare("PRAGMA table_info(handoff_execution_records)").all() as Array<{ name: string }>;
    assert.equal(columns.some(({ name }) => name === "body" || name === "result" || name === "response"), false,
      "the durable ledger contains no task or provider text");
    await manager.stopAll();
    manager = undefined;
    store.close();

    store = new SQLitePlatformStore(path);
    const recovered = new TaskHandoffQueue(store, () => {}, Date.now, undefined, store);
    assert.equal(recovered.readExecutionRecord(receiver.session.sessionId, "durable-bob", crashOffer.taskId).status, "unverified",
      "restart does not convert an unfinished provider call into success or cancellation");
    assert.throws(() => recovered.beginExecution(receiver.session.sessionId, "durable-bob", crashOffer.taskId, "crash-now", crashNonce),
      error => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 409,
      "a retry after restart reports the prior unverified record and never dispatches another prompt");
    assert.equal(store.readHandoffExecution(crashOffer.taskId)?.status, "unverified");
  } finally {
    try { await manager?.stopAll(); } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});
