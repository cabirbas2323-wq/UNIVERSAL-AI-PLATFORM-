import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/local-room-client.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test listener did not bind.");
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function waitFor<T>(read: () => Promise<T | undefined | null>): Promise<T> {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await read();
    if (value !== undefined && value !== null) return value;
    await delay(10);
  }
  throw new Error("ACP fixture did not reach the expected local state.");
}

test("ACP SDK exercises the actual loopback workflow with a mock stdio provider", async () => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), "uap-acp-sdk-"));
  const providerPath = join(fixtureRoot, "gemini");
  const fixture = new URL("./fixtures/fake-acp-agent.mjs", import.meta.url);
  const priorPath = process.env.PATH;
  const priorWorkspaceRoot = process.env.UAP_WORKSPACE_ROOT;
  const fixturesOnlyPath = [fixtureRoot, dirname(process.execPath)].join(delimiter);
  process.env.NODE_ENV = "test";
  process.env.UAP_WORKSPACE_ROOT = join(fixtureRoot, "workspaces");
  mkdirSync(process.env.UAP_WORKSPACE_ROOT);
  writeFileSync(providerPath, `#!/usr/bin/env node\nimport(${JSON.stringify(fixture.href)});\n`);
  chmodSync(providerPath, 0o700);
  process.env.PATH = fixturesOnlyPath;
  try {
    const { app, store, acpManager } = await import("../server.js");
    const server = createServer(app);
    const baseUrl = await listen(server);
    try {
      const owner = "acp-sdk-owner";
      const editor = "acp-sdk-editor";
      const other = "acp-sdk-other";
      const workspace = store.createWorkspace("ACP SDK", owner);
      const room = store.createRoom(workspace.workspaceId, owner, "Allowed room");
      const hidden = store.createRoom(workspace.workspaceId, owner, "Other room");
      for (const actor of [editor, other]) {
        store.addWorkspaceMember(workspace.workspaceId, owner, actor, WorkspaceRole.EDITOR);
        store.addRoomMember(room.roomId, owner, actor, RoomRole.EDITOR);
      }
      const sdk = (actorId: string) => new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId } });
      const client = sdk(editor);
      const another = sdk(other);
      const ownerClient = sdk(owner);
      assert.ok((await client.listAcpProviders()).some((provider) => provider.providerId === "gemini"));
      assert.ok((await client.listAcpProviders()).every((provider) => Object.keys(provider).join() === "providerId"));
      assert.deepEqual(store.listRoomSessions(room.roomId, editor), []);
      await assert.rejects(client.startAcpSession(hidden.roomId, "gemini", "Denied room"), { code: "http", status: 403 });
      assert.deepEqual(store.listRoomSessions(hidden.roomId, owner), []);
      const started = await client.startAcpSession(room.roomId, "gemini", "Fake ACP");
      const id = started.sessionId;
      assert.deepEqual(started, { sessionId: id, roomId: room.roomId, provider: "gemini", label: "Fake ACP", status: "ready" });
      assert.equal(await client.activeAcpPrompt(id), null);
      await assert.rejects(another.activeAcpPrompt(id), { code: "http", status: 403 });
      await assert.rejects(ownerClient.listAcpEvents(id), { code: "http", status: 403 });
      await assert.rejects(another.stopAcpSession(id), { code: "http", status: 403 });
      await assert.rejects(another.promptAcpSession(id, { text: "denied", clientRequestId: randomUUID() }), { code: "http", status: 403 });

      const requestId = randomUUID();
      const held = client.promptAcpSession(id, { text: "hold-cancel", clientRequestId: requestId, timeoutMs: 10_000 });
      // Install a rejection handler immediately so a failed fixture cannot cause an unhandled rejection.
      void held.catch(() => {});
      const active = await waitFor(() => client.activeAcpPrompt(id, requestId));
      assert.equal(active.clientRequestId, requestId);
      await assert.rejects(client.activeAcpPrompt(id, randomUUID()), { code: "response" });
      for (const nonce of [requestId, randomUUID()]) {
        await assert.rejects(client.promptAcpSession(id, { text: "duplicate while busy", clientRequestId: nonce }), { code: "http", status: 409 });
      }
      await assert.rejects(client.cancelAcpPrompt(id, randomUUID()), { code: "http", status: 409 });
      await assert.rejects(another.cancelAcpPrompt(id, active.promptRunId), { code: "http", status: 403 });
      assert.deepEqual(await client.cancelAcpPrompt(id, active.promptRunId), {
        promptRunId: active.promptRunId, cancelRequested: true, verifiedCancelled: false,
      });
      const cancelled = await held;
      assert.equal(cancelled.promptRunId, active.promptRunId);
      assert.equal(cancelled.stopReason, "cancelled");
      await assert.rejects(client.cancelAcpPrompt(id, active.promptRunId), { code: "http", status: 409 });
      const events = await client.listAcpEvents(id);
      assert.ok(events.some((event) => event.kind === "agent_message_chunk"));
      assert.ok(events.every((event) => Object.keys(event).sort().join() === "kind,occurredAt,sequence"));
      assert.deepEqual(await client.listAcpEvents(id, events.at(-1)!.sequence), []);

      const permissionNonce = randomUUID();
      const permissionPrompt = client.promptAcpSession(id, {
        text: "ask-permission", clientRequestId: permissionNonce, timeoutMs: 10_000,
      });
      void permissionPrompt.catch(() => {});
      const pending = await waitFor(async () => (await client.listAcpPermissions(id))[0]);
      assert.equal(pending.sessionId, id);
      assert.deepEqual(pending.tool, { title: "Run the requested test", name: "terminal", kind: "execute" });
      assert.deepEqual(pending.options.map((option) => option.kind), ["allow_once", "reject_once"]);
      assert.equal((await client.listAcpPermissions(id))[0].permissionId, pending.permissionId);
      await assert.rejects(another.listAcpPermissions(id), { code: "http", status: 403 });
      const permissionRun = await waitFor(() => client.activeAcpPrompt(id, permissionNonce));
      await client.cancelAcpPrompt(id, permissionRun.promptRunId);
      assert.equal((await permissionPrompt).response, "permission rejected");
      assert.deepEqual(await client.listAcpPermissions(id), []);

      const next = await client.promptAcpSession(id, { text: "reuse after cancel", clientRequestId: randomUUID() });
      assert.equal(next.response, "fake reply: reuse after cancel");
      assert.equal(next.session.sessionId, id);
      assert.equal((await client.stopAcpSession(id)).status, "stopped");
      assert.equal(await client.activeAcpPrompt(id), null);
      assert.deepEqual(acpManager.managedSessionIds(editor), []);
    } finally {
      try { await acpManager.stopAll(); } finally { await close(server); }
    }
  } finally {
    if (priorPath === undefined) delete process.env.PATH; else process.env.PATH = priorPath;
    if (priorWorkspaceRoot === undefined) delete process.env.UAP_WORKSPACE_ROOT; else process.env.UAP_WORKSPACE_ROOT = priorWorkspaceRoot;
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("ACP SDK rejects mis-scoped responses and projects away provider and runtime internals", async () => {
  const token = "C".repeat(43);
  let response: unknown;
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.headers["x-actor-user-id"], undefined);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });
  const baseUrl = await listen(server);
  try {
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token } });
    response = { providers: [{ providerId: "gemini", executable: "/private/cli", args: ["private"], installHint: "fixture" }] };
    assert.deepEqual(await client.listAcpProviders(), [{ providerId: "gemini" }]);
    const session = { sessionId: "session_sdk", roomId: "room_sdk", ownerUserId: "actor", provider: "gemini",
      label: "SDK", status: "ready", messagingEnabled: false, createdAt: "fixture", updatedAt: "fixture" };
    const launch = { session, acpSessionId: "private-provider-id", provider: "gemini", processId: 100,
      workingDirectory: "/private/path", simulated: false };
    response = launch;
    assert.deepEqual(await client.startAcpSession("room_sdk", "gemini", "SDK"), {
      sessionId: "session_sdk", roomId: "room_sdk", provider: "gemini", label: "SDK", status: "ready",
    });
    response = { ...launch, session: { ...session, roomId: "room_wrong" } };
    await assert.rejects(client.startAcpSession("room_sdk", "gemini", "SDK"), { code: "response" });
    response = { ...launch, unexpected: "secret fixture" };
    await assert.rejects(client.startAcpSession("room_sdk", "gemini", "SDK"), { code: "response" });

    const prompt = { session, acpSessionId: "private-provider-id", response: token, stopReason: "end_turn",
      promptRunId: randomUUID(), cancelRequested: false, simulated: false };
    response = prompt;
    await assert.rejects(client.promptAcpSession(session.sessionId, { text: "test", clientRequestId: randomUUID() }),
      (error) => error instanceof LocalRoomClientError && error.code === "response" && !error.message.includes(token));
    response = { ...prompt, session: { ...session, sessionId: "wrong" }, response: "fixture" };
    await assert.rejects(client.promptAcpSession(session.sessionId, { text: "test", clientRequestId: randomUUID() }), { code: "response" });
    response = { promptRunId: randomUUID(), cancelRequested: true, verifiedCancelled: false };
    await assert.rejects(client.cancelAcpPrompt(session.sessionId, randomUUID()), { code: "response" });
    response = { events: [{ sequence: 2, occurredAt: "fixture", update: { sessionUpdate: "tool_call", path: "/private/path" } }] };
    assert.deepEqual(await client.listAcpEvents(session.sessionId, 1), [{ sequence: 2, occurredAt: "fixture", kind: "tool_call" }]);
    await assert.rejects(client.listAcpEvents(session.sessionId, 2), { code: "response" });
    response = { requests: [{ permissionId: randomUUID(), sessionId: "wrong", createdAt: "fixture",
      toolCall: { title: "fixture", name: "fixture", kind: "execute" },
      options: [{ optionId: "fake", name: "Allow Once", kind: "allow_once" }] }] };
    await assert.rejects(client.listAcpPermissions(session.sessionId), { code: "response" });
  } finally {
    await close(server);
  }
});
