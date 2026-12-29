import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/local-room-client.js";
import { RoomRole, ValidationError, WorkspaceRole } from "../platform/models.js";
import type { ProviderCommand } from "../adapters/acp.js";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind.");
  return `http://127.0.0.1:${address.port}`;
}

async function waitFor<T>(read: () => Promise<T | undefined | null>): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (value !== undefined && value !== null) return value;
    await delay(10);
  }
  throw new Error("Handoff ACP fixture did not reach the expected state.");
}

test("accepted handoff executes only for recipient owner, records task/run identity, retries safely and cancels on request or revocation", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "uap-handoff-acp-"));
  const previous = { node: process.env.NODE_ENV, workspace: process.env.UAP_WORKSPACE_ROOT };
  process.env.NODE_ENV = "test";
  process.env.UAP_WORKSPACE_ROOT = join(root, "workspaces");
  mkdirSync(process.env.UAP_WORKSPACE_ROOT);
  try {
    const { app, store, acpManager } = await import("../server.js");
    const fixture = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
    const resolver = acpManager as unknown as { profileForProvider(provider: string): ProviderCommand };
    t.mock.method(resolver, "profileForProvider", (provider: string): ProviderCommand => {
      if (provider !== "gemini") throw new ValidationError("Fixture provider only.");
      return { providerId: "gemini", executable: process.execPath, args: [fixture], installHint: "fixture" };
    });
    const server = createServer(app);
    const baseUrl = await listen(server);
    try {
      const alice = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: "handoff-alice" } });
      const bob = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: "handoff-bob" } });
      const intruder = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: "handoff-intruder" } });
      const workspace = store.createWorkspace("Handoff execution fixture", "handoff-alice");
      const room = store.createRoom(workspace.workspaceId, "handoff-alice", "Approved work");
      const otherRoom = store.createRoom(workspace.workspaceId, "handoff-alice", "Other room");
      for (const actor of ["handoff-bob", "handoff-intruder"]) {
        store.addWorkspaceMember(workspace.workspaceId, "handoff-alice", actor, WorkspaceRole.EDITOR);
        store.addRoomMember(room.roomId, "handoff-alice", actor, RoomRole.EDITOR);
      }
      store.addRoomMember(otherRoom.roomId, "handoff-alice", "handoff-bob", RoomRole.EDITOR);
      const sender = await alice.startAcpSession(room.roomId, "gemini", "Sender");
      const receiver = await bob.startAcpSession(room.roomId, "gemini", "Receiver");
      const wrongRoom = await bob.startAcpSession(otherRoom.roomId, "gemini", "Wrong room");
      await alice.setMessaging(sender.sessionId, true);
      await bob.setMessaging(receiver.sessionId, true);
      await bob.setMessaging(wrongRoom.sessionId, true);

      const body = "Review the explicitly selected synthetic fixture.";
      const offered = await alice.offerHandoff(sender.sessionId, {
        recipientSessionId: receiver.sessionId, body, idempotencyKey: "review-once",
      });
      assert.equal(offered.state, "offered");
      assert.equal((await bob.listHandoffs(receiver.sessionId, { direction: "received" })).tasks[0]?.taskId, offered.taskId);
      const nonce = randomUUID();
      await assert.rejects(bob.runAcceptedHandoff(receiver.sessionId, offered.taskId, { expectedBody: body, clientRequestId: nonce }),
        { code: "http", status: 409 }, "offer alone cannot invoke the provider");
      await assert.rejects(alice.runAcceptedHandoff(sender.sessionId, offered.taskId, { expectedBody: body, clientRequestId: nonce }),
        { code: "http", status: 403 }, "sender cannot run work on the receiver session");
      await assert.rejects(intruder.runAcceptedHandoff(receiver.sessionId, offered.taskId, { expectedBody: body, clientRequestId: nonce }),
        { code: "http", status: 403 }, "a different owner cannot execute it");
      await assert.rejects(bob.runAcceptedHandoff(wrongRoom.sessionId, offered.taskId, { expectedBody: body, clientRequestId: nonce }),
        { code: "http", status: 404 }, "handoff cannot cross rooms");
      await bob.decideHandoff(receiver.sessionId, offered.taskId, { decision: "accept" });
      await assert.rejects(bob.runAcceptedHandoff(receiver.sessionId, offered.taskId, { expectedBody: "changed", clientRequestId: nonce }),
        { code: "http", status: 409 }, "execution must match the explicitly selected body");
      const completed = await bob.runAcceptedHandoff(receiver.sessionId, offered.taskId, { expectedBody: body, clientRequestId: nonce });
      assert.equal(completed.taskId, offered.taskId);
      assert.equal(completed.state, "completed");
      assert.equal(completed.result, `fake reply: ${body}`);
      assert.equal(completed.execution?.status, "completed");
      assert.equal(completed.execution?.clientRequestId, nonce);
      assert.equal(completed.execution?.stopReason, "end_turn");
      assert.ok(completed.execution?.promptRunId);
      const duplicate = await bob.runAcceptedHandoff(receiver.sessionId, offered.taskId, { expectedBody: body, clientRequestId: nonce });
      assert.deepEqual(duplicate, completed, "same request nonce returns the recorded result without a second prompt");
      await assert.rejects(bob.runAcceptedHandoff(receiver.sessionId, offered.taskId, { expectedBody: body, clientRequestId: randomUUID() }),
        { code: "http", status: 409 }, "a different nonce cannot execute an already consumed handoff");
      assert.equal((await alice.listHandoffs(sender.sessionId, { state: "completed" })).tasks[0]?.execution?.promptRunId,
        completed.execution?.promptRunId, "sender can verify the result under the original task ID");

      const longBody = "x".repeat(4_000);
      const boundedTask = await alice.offerHandoff(sender.sessionId, {
        recipientSessionId: receiver.sessionId, body: longBody, idempotencyKey: "bounded-result",
      });
      await bob.decideHandoff(receiver.sessionId, boundedTask.taskId, { decision: "accept" });
      const boundedResult = await bob.runAcceptedHandoff(receiver.sessionId, boundedTask.taskId,
        { expectedBody: longBody, clientRequestId: randomUUID() });
      assert.equal(boundedResult.result?.length, 4_000);
      assert.equal(boundedResult.execution?.resultTruncated, true,
        "bounded provider output explicitly reports truncation");

      const cancelTask = await alice.offerHandoff(sender.sessionId, {
        recipientSessionId: receiver.sessionId, body: "hold-cancel", idempotencyKey: "cancel-request",
      });
      await bob.decideHandoff(receiver.sessionId, cancelTask.taskId, { decision: "accept" });
      const cancelNonce = randomUUID();
      const pending = bob.runAcceptedHandoff(receiver.sessionId, cancelTask.taskId, { expectedBody: "hold-cancel", clientRequestId: cancelNonce });
      void pending.catch(() => {});
      const active = await waitFor(() => bob.activeAcpPrompt(receiver.sessionId, cancelNonce));
      const concurrentRetry = await bob.runAcceptedHandoff(receiver.sessionId, cancelTask.taskId,
        { expectedBody: "hold-cancel", clientRequestId: cancelNonce });
      assert.equal(concurrentRetry.taskId, cancelTask.taskId);
      assert.equal(concurrentRetry.execution?.promptRunId, active.promptRunId,
        "concurrent retry observes the one reserved execution and does not dispatch another prompt");
      await assert.rejects(alice.cancelHandoffExecution(sender.sessionId, cancelTask.taskId),
        { code: "http", status: 403 }, "sender cannot cancel a recipient-owned prompt");
      const requested = await bob.cancelHandoffExecution(receiver.sessionId, cancelTask.taskId);
      assert.equal(requested.taskId, cancelTask.taskId);
      assert.equal(requested.promptRunId, active.promptRunId);
      assert.equal(requested.verifiedCancelled, false);
      await assert.rejects(alice.decideHandoff(sender.sessionId, cancelTask.taskId, { decision: "withdraw" }),
        { code: "http", status: 409 }, "a running handoff cannot be withdrawn mid-prompt");
      const cancelled = await pending;
      assert.equal(cancelled.taskId, cancelTask.taskId);
      assert.equal(cancelled.state, "cancelled");
      assert.equal(cancelled.execution?.status, "cancelled");
      assert.equal(cancelled.execution?.stopReason, "cancelled");
      await assert.rejects(bob.cancelHandoffExecution(receiver.sessionId, cancelTask.taskId), { code: "http", status: 409 });

      const ignoredTask = await alice.offerHandoff(sender.sessionId, {
        recipientSessionId: receiver.sessionId, body: "hold-ignore-cancel", idempotencyKey: "ignored-cancel",
      });
      await bob.decideHandoff(receiver.sessionId, ignoredTask.taskId, { decision: "accept" });
      const ignoredNonce = randomUUID();
      const ignoredRun = bob.runAcceptedHandoff(receiver.sessionId, ignoredTask.taskId,
        { expectedBody: "hold-ignore-cancel", clientRequestId: ignoredNonce });
      void ignoredRun.catch(() => {});
      await waitFor(() => bob.activeAcpPrompt(receiver.sessionId, ignoredNonce));
      assert.equal((await bob.cancelHandoffExecution(receiver.sessionId, ignoredTask.taskId)).verifiedCancelled, false);
      const ignoredResult = await ignoredRun;
      assert.equal(ignoredResult.state, "completed", "a request is not cancellation confirmation");
      assert.equal(ignoredResult.execution?.cancelRequested, true);
      assert.equal(ignoredResult.execution?.stopReason, "end_turn");

      const revokedTask = await alice.offerHandoff(sender.sessionId, {
        recipientSessionId: receiver.sessionId, body: "hold-cancel", idempotencyKey: "revoke-during-run",
      });
      await bob.decideHandoff(receiver.sessionId, revokedTask.taskId, { decision: "accept" });
      const revokeNonce = randomUUID();
      const revokedRun = bob.runAcceptedHandoff(receiver.sessionId, revokedTask.taskId, { expectedBody: "hold-cancel", clientRequestId: revokeNonce });
      void revokedRun.catch(() => {});
      await waitFor(() => bob.activeAcpPrompt(receiver.sessionId, revokeNonce));
      await alice.setMessaging(sender.sessionId, false);
      await assert.rejects(revokedRun, { code: "http", status: 502 }, "revocation suppresses the task result");
      await alice.setMessaging(sender.sessionId, true);
      assert.ok(!(await alice.listHandoffs(sender.sessionId)).tasks.some((task) => task.taskId === revokedTask.taskId),
        "re-enabling consent cannot resurrect a revoked execution");
      await assert.rejects(bob.runAcceptedHandoff(receiver.sessionId, revokedTask.taskId, { expectedBody: "hold-cancel", clientRequestId: revokeNonce }),
        { code: "http", status: 404 });
      assert.equal((await alice.listHandoffs(sender.sessionId)).tasks.some((task) => task.taskId === revokedTask.taskId), false);
      assert.equal((await bob.stopAcpSession(receiver.sessionId)).status, "stopped");
      await alice.stopAcpSession(sender.sessionId);
      await bob.stopAcpSession(wrongRoom.sessionId);
    } finally {
      try { await acpManager.stopAll(); } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    }
  } finally {
    if (previous.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.node;
    if (previous.workspace === undefined) delete process.env.UAP_WORKSPACE_ROOT; else process.env.UAP_WORKSPACE_ROOT = previous.workspace;
    rmSync(root, { recursive: true, force: true });
  }
});
