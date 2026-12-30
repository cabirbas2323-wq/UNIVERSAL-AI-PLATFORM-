import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ACPPlatformSessionManager, publicExistingAcpStartupDiagnostic, type ProviderCommand } from "../adapters/acp.js";
import { AccessDeniedError, PlatformError, RoomRole, SessionStatus, ValidationError, WorkspaceRole } from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";
import { TaskHandoffQueue } from "../platform/task-handoff.js";

const fakeAgentPath = fileURLToPath(
  new URL("./fixtures/fake-acp-agent.mjs", import.meta.url)
);

function createManager(limits: { maxSessions?: number; maxSessionsPerRoom?: number; startupTimeoutMs?: number } = {}, canLoad = false, extraArgs: string[] = [], executable = process.execPath) {
  const directory = mkdtempSync(join(tmpdir(), "uap-acp-"));
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("ACP test workspace", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "ACP test room");
  const command: ProviderCommand = {
    providerId: "gemini",
    executable,
    args: [fakeAgentPath, ...(canLoad ? ["--load-session"] : []), ...extraArgs],
    installHint: "The fake ACP process is included in this test suite.",
  };
  const manager = new ACPPlatformSessionManager(store, {
    workspaceRoot: join(directory, "workspaces"),
    startupTimeoutMs: 5_000,
    promptTimeoutMs: 5_000,
    permissionTimeoutMs: 5_000,
    providerCommands: { gemini: command },
    ...limits,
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
    await assert.rejects(manager.startSession({
      roomId: room.roomId, actorUserId: "alice", provider: "private-provider-id", label: "Private provider",
    }), error => error instanceof ValidationError &&
      /Desteklenmeyen ACP sağlayıcısı/.test(error.message) &&
      !error.message.includes("private-provider-id"));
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

test("owner-approved handoff reaches a real ACP stdio session only after acceptance and completes its lifecycle", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    store.addWorkspaceMember(room.workspaceId, "alice", "bob", WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);
    const sender = await manager.startSession({
      roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "Task sender",
    });
    const recipient = await manager.startSession({
      roomId: room.roomId, actorUserId: "bob", provider: "gemini", label: "Task receiver",
    });
    store.setAgentMessaging(sender.session.sessionId, "alice", true);
    store.setAgentMessaging(recipient.session.sessionId, "bob", true);

    const queue = new TaskHandoffQueue(store, (id) => manager.assertNotStopping(id));
    const body = "Review only the synthetic fixture and report its result.";
    const offered = queue.offer(sender.session.sessionId, recipient.session.sessionId, "alice", body, "approved-review-1");
    assert.equal(offered.created, true);
    assert.equal(offered.task.state, "offered");
    assert.equal(manager.activePrompt(recipient.session.sessionId, "bob"), null,
      "offering a task must not invoke an agent");
    assert.throws(() => queue.decide(recipient.session.sessionId, "alice", offered.task.taskId, "accept"), AccessDeniedError,
      "the sender cannot approve on behalf of the recipient owner");
    assert.equal(queue.decide(recipient.session.sessionId, "bob", offered.task.taskId, "accept").state, "accepted");

    const response = await manager.prompt(recipient.session.sessionId, "bob", body);
    assert.equal(response.response, `fake reply: ${body}`);
    assert.equal(response.stopReason, "end_turn");
    assert.equal(response.session.status, SessionStatus.READY);
    const completed = queue.decide(recipient.session.sessionId, "bob", offered.task.taskId, "complete", response.response);
    assert.equal(completed.state, "completed");
    assert.equal(completed.result, `fake reply: ${body}`);

    const cancelOffer = queue.offer(sender.session.sessionId, recipient.session.sessionId, "alice", "hold-cancel", "approved-review-2");
    assert.equal(queue.decide(recipient.session.sessionId, "bob", cancelOffer.task.taskId, "accept").state, "accepted");
    const pending = manager.prompt(recipient.session.sessionId, "bob", cancelOffer.task.body);
    void pending.catch(() => {});
    await waitUntil(() => manager.activePrompt(recipient.session.sessionId, "bob") !== null);
    const active = manager.activePrompt(recipient.session.sessionId, "bob")!;
    assert.equal(manager.cancelPrompt(recipient.session.sessionId, "bob", active.promptRunId).verifiedCancelled, false);
    const cancelled = await pending;
    assert.equal(cancelled.stopReason, "cancelled");
    assert.equal(cancelled.session.status, SessionStatus.READY);
    assert.equal(manager.activePrompt(recipient.session.sessionId, "bob"), null);
    assert.equal((await manager.stopSession(recipient.session.sessionId, "bob")).status, SessionStatus.STOPPED);
    assert.equal((await manager.stopSession(sender.session.sessionId, "alice")).status, SessionStatus.STOPPED);
  } finally {
    await manager.stopAll();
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
      /çalışma alanı ayarı geçersiz/
    );
    const sessions = store.listRoomSessions(room.roomId, "alice");
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].status, SessionStatus.FAILED);
    assert.deepEqual(manager.managedSessionIds("alice"), []);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test("ACP ignores updates carrying a different session ID", async () => {
  const { directory, room, manager } = createManager();
  try {
    const started = await manager.startSession({
      roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "Session boundary",
    });
    const outcome = await manager.prompt(started.session.sessionId, "alice", "wrong-session-update");
    assert.equal(outcome.response, "fake reply: wrong-session-update");
    assert.ok(manager.listSessionEvents(started.session.sessionId, "alice").every(
      event => !JSON.stringify(event.update).includes("misattributed message")
    ));
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP manager shutdown stops all sessions and rejects new sessions", async () => {
  const { directory, store, room, manager } = createManager();
  const input = { roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "Shutdown test" };
  try {
    const first = await manager.startSession(input);
    const second = await manager.startSession(input);
    await manager.stopAll();
    assert.deepEqual(manager.managedSessionIds("alice"), []);
    assert.equal(store.getAgentSession(first.session.sessionId, "alice").status, SessionStatus.STOPPED);
    assert.equal(store.getAgentSession(second.session.sessionId, "alice").status, SessionStatus.STOPPED);
    await assert.rejects(manager.startSession(input), /shutting down/);
    await manager.stopAll();
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("room owner can stop a real ACP process but cannot impersonate its lifecycle or read its events", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    for (const actor of ["bob", "carol"]) {
      store.addWorkspaceMember(room.workspaceId, "alice", actor, WorkspaceRole.EDITOR);
      store.addRoomMember(room.roomId, "alice", actor, RoomRole.EDITOR);
    }
    const started = await manager.startSession({
      roomId: room.roomId, actorUserId: "bob", provider: "gemini", label: "Bob ACP",
    });
    const id = started.session.sessionId;
    await assert.rejects(manager.setSessionStatus(id, "alice", SessionStatus.BUSY), AccessDeniedError);
    await assert.rejects(manager.setSessionStatus(id, "bob", SessionStatus.FAILED), /lifecycle is managed/);
    await assert.rejects(manager.setSessionStatus(id, "carol", SessionStatus.STOPPED), AccessDeniedError);
    assert.throws(() => manager.listSessionEvents(id, "alice"), AccessDeniedError);
    store.setAgentMessaging(id, "bob", true);
    const running = manager.prompt(id, "bob", "ask-permission");
    const rejectedPrompt = assert.rejects(running, /ACP prompt failed/);
    await waitUntil(() => manager.listPendingPermissions(id, "bob").length === 1);
    const [stopped, repeated] = await Promise.all([
      manager.setSessionStatus(id, "alice", SessionStatus.STOPPED),
      manager.stopSession(id, "bob"),
    ]);
    await rejectedPrompt;
    assert.equal(stopped.status, SessionStatus.STOPPED);
    assert.equal(repeated.status, SessionStatus.STOPPED);
    assert.equal(stopped.messagingEnabled, false);
    assert.deepEqual(manager.managedSessionIds("bob"), []);
    assert.deepEqual(manager.listPendingPermissions(id, "bob"), []);
    await assert.rejects(manager.prompt(id, "bob", "no longer live"), /no live ACP/);
    if (process.platform !== "win32" && started.processId !== null) {
      assert.throws(() => process.kill(started.processId!, 0), { code: "ESRCH" });
    }
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("stopping an ACP while its working directory resolves prevents child startup", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    const starting = manager.startSession({
      roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "Race startup",
    });
    const rejection = assert.rejects(starting, /başlatma sırasında durduruldu/);
    const session = store.listRoomSessions(room.roomId, "alice")[0]!;
    assert.equal(session.status, SessionStatus.CONNECTING);
    const stopped = await manager.setSessionStatus(session.sessionId, "alice", SessionStatus.STOPPED);
    assert.equal(stopped.status, SessionStatus.STOPPED);
    await rejection;
    assert.deepEqual(manager.managedSessionIds("alice"), []);
    assert.equal(store.getAgentSession(session.sessionId, "alice").status, SessionStatus.STOPPED);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP capacity reserves concurrent starts and enforces room and global limits", async () => {
  const { directory, store, room, manager } = createManager({ maxSessions: 2, maxSessionsPerRoom: 1 });
  const other = store.createRoom(room.workspaceId, "alice", "Other");
  const third = store.createRoom(room.workspaceId, "alice", "Third");
  const input = { roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "Capacity fixture" };
  try {
    const first = manager.startSession(input);
    await assert.rejects(manager.startSession(input), { statusCode: 429, message: /room ACP/ });
    assert.equal(store.listRoomSessions(room.roomId, "alice").length, 1);
    const second = manager.startSession({ ...input, roomId: other.roomId });
    await assert.rejects(manager.startSession({ ...input, roomId: third.roomId }), { statusCode: 429 });
    assert.equal(store.listRoomSessions(third.roomId, "alice").length, 0);
    const [a, b] = await Promise.all([first, second]);
    assert.notEqual(a.processId, b.processId);
    await manager.stopSession(a.session.sessionId, "alice");
    const replacement = await manager.startSession({ ...input, roomId: third.roomId });
    assert.equal(replacement.session.status, SessionStatus.READY);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("ACP capacity snapshot counts actual reservations, including in-progress startups, and cannot inspect foreign rooms",async()=>{
  const {directory,store,room,manager}=createManager({maxSessions:2,maxSessionsPerRoom:1},false,["--slow-initialize"]);
  const input={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"Capacity fixture"};
  try{
    const before=manager.localCapacityForRoom(room.roomId,"alice");
    assert.deepEqual(before,{source:"local-acp-reservations",roomId:room.roomId,maxTotal:2,maxPerRoom:1,occupiedTotal:0,occupiedRoom:0,availableForRoom:1,shuttingDown:false});
    assert.throws(()=>manager.localCapacityForRoom(room.roomId,"other"),AccessDeniedError);
    const first=manager.startSession(input);
    await waitUntil(()=>manager.localCapacityForRoom(room.roomId,"alice").occupiedRoom===1);
    assert.equal(manager.localCapacityForRoom(room.roomId,"alice").availableForRoom,0);
    await assert.rejects(manager.startSession(input),{statusCode:429});
    const started=await first;
    const other=store.createRoom(room.workspaceId,"alice","Other capacity fixture");
    assert.equal(manager.localCapacityForRoom(other.roomId,"alice").occupiedRoom,0);
    assert.equal(manager.localCapacityForRoom(other.roomId,"alice").occupiedTotal,1);
    await manager.stopSession(started.session.sessionId,"alice");
    assert.equal(manager.localCapacityForRoom(room.roomId,"alice").occupiedTotal,0);
    await manager.stopAll();
    assert.equal(manager.localCapacityForRoom(room.roomId,"alice").availableForRoom,0);
  }finally{await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("ACP capacity releases failed startup and exited provider slots, and bounds configuration", async () => {
  const { directory, store, room, manager } = createManager({ maxSessions: 1, maxSessionsPerRoom: 1 });
  const input = { roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "Release fixture" };
  try {
    assert.throws(() => new ACPPlatformSessionManager(store, { maxSessions: 51 }), ValidationError);
    assert.throws(() => new ACPPlatformSessionManager(store, { maxSessions: 1, maxSessionsPerRoom: 2 }), ValidationError);
    await assert.rejects(manager.startSession({ ...input, workingDirectory: "../outside" }), /çalışma alanı ayarı geçersiz/);
    const a = await manager.startSession(input);
    await assert.rejects(manager.prompt(a.session.sessionId, "alice", "crash-now"), /ACP prompt failed/);
    const b = await manager.startSession(input);
    assert.equal(b.session.status, SessionStatus.READY);
    await manager.stopSession(b.session.sessionId, "alice");
    const c = await manager.startSession(input);
    assert.equal(c.session.status, SessionStatus.READY);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a downgraded ACP owner cannot approve a pending request or dispatch a new prompt",async()=>{
 const {directory,store,room,manager}=createManager();
 try{store.addWorkspaceMember(room.workspaceId,"alice","bob",WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
 const started=await manager.startSession({roomId:room.roomId,actorUserId:"bob",provider:"gemini",label:"review"});
 const prompt=manager.prompt(started.session.sessionId,"bob","ask-permission");void prompt.catch(()=>{});
 await waitUntil(()=>manager.listPendingPermissions(started.session.sessionId,"bob").length>0);
 const permission=manager.listPendingPermissions(started.session.sessionId,"bob")[0];
 store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
 assert.throws(()=>manager.resolvePermissionRequest(started.session.sessionId,"bob",permission.permissionId,"allow-once"),AccessDeniedError);
 await assert.rejects(prompt);await assert.rejects(manager.prompt(started.session.sessionId,"bob","new prompt"),AccessDeniedError);
 assert.equal(store.getAgentSession(started.session.sessionId,"bob").messagingEnabled,false);
 }finally{await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("malformed ACP JSON-RPC kills only the offending fixture, not the host or sibling",async()=>{
 const {directory,store,room,manager}=createManager();const params={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"fixture"};
 try{const sibling=await manager.startSession(params);
 for(const text of ["malformed-rpc-null","malformed-rpc-error","malformed-rpc-mixed"]){
 const bad=await manager.startSession(params);
 await assert.rejects(manager.prompt(bad.session.sessionId,"alice",text));
 assert.equal(store.getAgentSession(bad.session.sessionId,"alice").status,SessionStatus.FAILED);
 assert.throws(()=>process.kill(bad.processId!,0),{code:"ESRCH"});
 assert.equal((await manager.prompt(sibling.session.sessionId,"alice","still alive")).response,"fake reply: still alive");
 }
 }finally{await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("ACP cancels only the matching active prompt; provider confirms and session is reusable", async () => {
  const { directory, room, manager } = createManager();
  try {
    const {session} = await manager.startSession({ roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "cancel" });
    const id = session.sessionId;
    assert.equal(manager.activePrompt(id, "alice"), null);
    const first = manager.prompt(id, "alice", "hold-cancel");
    await waitUntil(() => manager.listSessionEvents(id, "alice").length > 0);
    const run = manager.activePrompt(id, "alice")!;
    assert.throws(() => manager.activePrompt(id, "bob"), AccessDeniedError);
    assert.throws(() => manager.cancelPrompt(id, "bob", run.promptRunId), AccessDeniedError);
    assert.throws(() => manager.cancelPrompt(id, "alice", "wrong-run"), /No matching/);
    assert.deepEqual(manager.cancelPrompt(id, "alice", run.promptRunId), {promptRunId: run.promptRunId,cancelRequested:true,verifiedCancelled:false});
    assert.equal(manager.cancelPrompt(id, "alice", run.promptRunId).cancelRequested,true);
    const result = await first;
    assert.equal(result.stopReason, "cancelled"); assert.equal(result.cancelRequested,true);
    assert.equal(result.promptRunId,run.promptRunId); assert.equal(result.session.status,SessionStatus.READY);
    const second = manager.prompt(id, "alice", "hold-cancel");
    const next = manager.activePrompt(id,"alice")!;
    assert.notEqual(next.promptRunId,run.promptRunId);
    assert.throws(() => manager.cancelPrompt(id,"alice",run.promptRunId), /No matching/);
    // The second prompt notification must reach the same live process before cancel.
    await waitUntil(() => manager.listSessionEvents(id,"alice").length >= 2);
    manager.cancelPrompt(id,"alice",next.promptRunId);
    assert.equal((await second).stopReason,"cancelled");
    assert.equal(manager.activePrompt(id,"alice"),null);
    assert.equal((await manager.prompt(id,"alice","reused")).response,"fake reply: reused");
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP cancellation revokes outstanding permissions without granting them", async () => {
  const { directory, room, manager } = createManager();
  try {
    const {session} = await manager.startSession({ roomId: room.roomId, actorUserId:"alice", provider:"gemini", label:"cancel permission" });
    const id=session.sessionId;
    const prompt=manager.prompt(id,"alice","ask-permission");
    await waitUntil(()=>manager.listPendingPermissions(id,"alice").length>0);
    const permission=manager.listPendingPermissions(id,"alice")[0]!;
    const run=manager.activePrompt(id,"alice")!;
    manager.cancelPrompt(id,"alice",run.promptRunId);
    assert.equal(manager.listPendingPermissions(id,"alice").length,0);
    assert.throws(()=>manager.resolvePermissionRequest(id,"alice",permission.permissionId,"allow-once"),/not found/);
    const result=await prompt;
    assert.equal(result.response,"permission rejected");
    // This provider returns end_turn; cancellation request is not confirmation.
    assert.equal(result.cancelRequested,true); assert.equal(result.stopReason,"end_turn");
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP never marks an ignored cancellation as a confirmed cancellation", async () => {
  const { directory, room, manager } = createManager();
  try {
    const {session} = await manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"ignore cancellation"});
    const id=session.sessionId;
    const prompt=manager.prompt(id,"alice","hold-ignore-cancel");
    await waitUntil(()=>manager.listSessionEvents(id,"alice").length>0);
    const run=manager.activePrompt(id,"alice")!;
    assert.equal(manager.cancelPrompt(id,"alice",run.promptRunId).verifiedCancelled,false);
    await assert.rejects(manager.prompt(id,"alice","parallel"),/not ready/);
    const result=await prompt;
    assert.equal(result.stopReason,"end_turn"); assert.equal(result.cancelRequested,true);
    assert.equal(result.session.status,SessionStatus.READY);
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});


test("ACP prompt correlation nonce is optional, validated, private and cleared between runs", async () => {
  const {directory,room,manager}=createManager();
  try {
    const {session}=await manager.startSession({roomId:room.roomId, actorUserId:"alice", provider:"gemini", label:"correlation"});
    const id=session.sessionId;
    await assert.rejects(manager.prompt(id,"alice","invalid","not-a-uuid"),ValidationError);
    assert.equal(manager.activePrompt(id,"alice"),null);
    const clientId="92489d18-7fb1-4414-a010-321f78630792";
    const pending=manager.prompt(id,"alice","hold-cancel",clientId);
    const active=manager.activePrompt(id,"alice")!;
    assert.equal(active.clientRequestId,clientId);
    assert.notEqual(active.promptRunId,clientId);
    assert.throws(()=>manager.activePrompt(id,"bob"),AccessDeniedError);
    manager.cancelPrompt(id,"alice",active.promptRunId);
    assert.equal((await pending).stopReason,"cancelled");
    assert.equal(manager.activePrompt(id,"alice"),null);
    const next=manager.prompt(id,"alice","hold-cancel");
    const current=manager.activePrompt(id,"alice")!;
    assert.equal(current.clientRequestId,null);
    manager.cancelPrompt(id,"alice",current.promptRunId);
    await next;
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP resume loads only the original owner's stopped room session, once", async () => {
  const { directory, store, room, manager } = createManager({}, true);
  const base = { roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "reload" };
  try {
    const initial = await manager.startSession(base);
    const input = { ...base, resumeFromSessionId: initial.session.sessionId };
    await assert.rejects(manager.startSession(input), { statusCode: 409 });
    await manager.stopSession(initial.session.sessionId, "alice");
    store.addWorkspaceMember(room.workspaceId, "alice", "bob", WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);
    await assert.rejects(manager.startSession({ ...input, actorUserId: "bob" }), { statusCode: 403 });
    const other = store.createRoom(room.workspaceId, "alice", "another");
    await assert.rejects(manager.startSession({ ...input, roomId: other.roomId }), { statusCode: 403 });
    await assert.rejects(manager.startSession({ ...input, workingDirectory: "another" }), { statusCode: 400 });
    const starts = await Promise.allSettled([manager.startSession(input), manager.startSession(input)]);
    assert.equal(starts[0].status, "fulfilled");
    assert.equal(starts[1].status, "rejected");
    const resumed = starts[0].value;
    assert.notEqual(resumed.session.sessionId, initial.session.sessionId);
    assert.equal(resumed.acpSessionId, initial.acpSessionId);
    assert.equal(resumed.workingDirectory, initial.workingDirectory);
    assert.equal(resumed.session.messagingEnabled, false);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("ACP resume requires negotiated support and provider IDs must be own properties", async () => {
  const { directory, room, manager } = createManager();
  const base = { roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "reload" };
  try {
    await assert.rejects(manager.startSession({ ...base, provider: "constructor" }), { statusCode: 400 });
    const initial = await manager.startSession(base);
    await manager.stopSession(initial.session.sessionId, "alice");
    await assert.rejects(manager.startSession({ ...base, resumeFromSessionId: initial.session.sessionId }), { statusCode: 409 });
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a forced ACP stop by the room owner cannot be undone through resume", async () => {
  const { directory, store, room, manager } = createManager({}, true);
  try {
    store.addWorkspaceMember(room.workspaceId, "alice", "bob", WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);
    const input = { roomId: room.roomId, actorUserId: "bob", provider: "gemini", label: "forced stop" };
    const active = await manager.startSession(input);
    const stopped = await manager.stopSession(active.session.sessionId, "alice");
    assert.equal(manager.canResume(stopped, "bob"), false);
    await assert.rejects(manager.startSession({ ...input, resumeFromSessionId: active.session.sessionId }), { statusCode: 409 });
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a failed BUSY status write does not wedge the managed prompt slot", async () => {
  const { directory, store, room, manager } = createManager();
  try {
    const { session } = await manager.startSession({
      roomId: room.roomId, actorUserId: "alice", provider: "gemini", label: "retry",
    });
    const update = store.updateAgentSessionStatus.bind(store);
    let failed = false;
    store.updateAgentSessionStatus = (id, actor, status) => {
      if (!failed && status === SessionStatus.BUSY) {
        failed = true;
        throw new Error("fixture status write failed");
      }
      return update(id, actor, status);
    };
    await assert.rejects(manager.prompt(session.sessionId, "alice", "one"), /fixture status write failed/);
    await manager.prompt(session.sessionId, "alice", "retry prompt");
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("ACP cancels outstanding and same-chunk late permission requests at prompt completion", async () => {
  const {directory,room,manager}=createManager();
  try {
    const {session}=await manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"permission expiry"});
    const id=session.sessionId;
    const result=await manager.prompt(id,"alice","permission-across-completion");
    assert.equal(result.stopReason,"end_turn");
    assert.equal(manager.listPendingPermissions(id,"alice").length,0);
    const audit=await manager.prompt(id,"alice","permission-completion-audit");
    assert.deepEqual(JSON.parse(audit.response),["cancelled","cancelled"]);
    const newPrompt=manager.prompt(id,"alice","ask-permission");
    await waitUntil(()=>manager.listPendingPermissions(id,"alice").length===1);
    const pending=manager.listPendingPermissions(id,"alice")[0]!;
    manager.resolvePermissionRequest(id,"alice",pending.permissionId,"allow-once");
    assert.equal((await newPrompt).response,"permission granted");
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP transient downgrade and re-promotion do not resurrect a permission or disclose the prompt result", async () => {
  const {directory,store,room,manager}=createManager();
  try {
    store.addWorkspaceMember(room.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    const {session}=await manager.startSession({roomId:room.roomId,actorUserId:"bob",provider:"gemini",label:"review"});
    const id=session.sessionId;
    const prompt=manager.prompt(id,"bob","ask-permission"); void prompt.catch(()=>{});
    await waitUntil(()=>manager.listPendingPermissions(id,"bob").length===1);
    const permission=manager.listPendingPermissions(id,"bob")[0]!;
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    assert.deepEqual(manager.listPendingPermissions(id,"bob"),[]);
    assert.throws(()=>manager.resolvePermissionRequest(id,"bob",permission.permissionId,"allow-once"),AccessDeniedError);
    await assert.rejects(prompt,/authorization changed/);
    assert.equal(store.getAgentSession(id,"bob").status,SessionStatus.FAILED);
    assert.deepEqual(manager.listSessionEvents(id,"bob"),[]);
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP refuses ambiguous, oversized and empty provider option IDs without showing approval cards", async () => {
  const {directory,room,manager}=createManager();
  try {
    const {session}=await manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"invalid choices"});
    for (const suffix of ["duplicate","long-id","many-options","empty-id"]) {
      const result=await manager.prompt(session.sessionId,"alice","permission-shape-"+suffix);
      assert.deepEqual(JSON.parse(result.response),{outcome:{outcome:"cancelled"}});
      assert.deepEqual(manager.listPendingPermissions(session.sessionId,"alice"),[]);
    }
    const prompt=manager.prompt(session.sessionId,"alice","permission-shape-large-locations");
    await waitUntil(()=>manager.listPendingPermissions(session.sessionId,"alice").length===1);
    const [permission]=manager.listPendingPermissions(session.sessionId,"alice");
    assert.deepEqual(permission.toolCall.locations,[]);
    assert.equal(permission.toolCall.locationsTruncated,true);
    (permission.toolCall.rawInput as {command:string}).command="mutated by caller";
    assert.deepEqual(manager.listPendingPermissions(session.sessionId,"alice")[0].toolCall.rawInput,{command:"synthetic fixture"});
    manager.resolvePermissionRequest(session.sessionId,"alice",permission.permissionId,"allow-once");
    assert.equal(JSON.parse((await prompt).response).outcome.optionId,"allow-once");
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP cancels excess pending permission requests and releases capacity", async () => {
  const {directory,room,manager}=createManager();
  try {
    const {session}=await manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"request burst"});
    const id=session.sessionId;
    const prompt=manager.prompt(id,"alice","permission-burst");
    await waitUntil(()=>manager.listPendingPermissions(id,"alice").length===16);
    const pending=manager.listPendingPermissions(id,"alice");
    assert.equal(pending.length,16);
    for (const p of pending) manager.resolvePermissionRequest(id,"alice",p.permissionId,"allow-once");
    const results=JSON.parse((await prompt).response) as string[];
    assert.equal(results.filter(x=>x==="selected").length,16);
    assert.equal(results.filter(x=>x==="cancelled").length,4);
    assert.deepEqual(manager.listPendingPermissions(id,"alice"),[]);
    assert.equal((await manager.prompt(id,"alice","reused")).response,"fake reply: reused");
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP terminates duplicate outstanding provider RPC IDs without affecting siblings", async () => {
  const {directory,store,room,manager}=createManager();
  try {
    const args={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"fixture"};
    const first=await manager.startSession(args);
    const other=await manager.startSession(args);
    await assert.rejects(manager.prompt(first.session.sessionId,"alice","permission-rpc-duplicate"),/invalid or oversized JSON-RPC/);
    assert.equal(store.getAgentSession(first.session.sessionId,"alice").status,SessionStatus.FAILED);
    assert.deepEqual(manager.listPendingPermissions(first.session.sessionId,"alice"),[]);
    assert.equal((await manager.prompt(other.session.sessionId,"alice","still live")).response,"fake reply: still live");
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP large event data is replaced by a bounded marker and small nested updates are copied", async () => {
  const {directory,room,manager}=createManager();
  try {
    const {session}=await manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"event size"});
    const id=session.sessionId;
    assert.equal((await manager.prompt(id,"alice","large-session-event")).response,"fake reply: large-session-event");
    const events=manager.listSessionEvents(id,"alice");
    assert.deepEqual(events[0].update,{sessionUpdate:"tool_call",truncated:true});
    (events[1].update.content as {text:string}).text="changed caller copy";
    assert.equal((manager.listSessionEvents(id,"alice")[1].update.content as {text:string}).text,"fake reply: large-session-event");
    assert.ok(Buffer.byteLength(JSON.stringify(events),"utf8")<2000);
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP starts exactly one fresh moved configuration and never revives its retired source", async () => {
  const {directory,store,room,manager}=createManager({maxSessions:1});
  try {
    const destination=store.createRoom(room.workspaceId,"alice","Destination");
    store.addWorkspaceMember(room.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    store.addRoomMember(destination.roomId,"alice","bob",RoomRole.EDITOR);
    const created=store.createAgentSession(room.roomId,"bob","gemini","Fresh config");
    const moved=store.moveCreatedAgentSession(created.sessionId,"bob",destination.roomId);
    assert.notEqual(moved.session.sessionId,created.sessionId);
    await assert.rejects(manager.startExistingSession(created.sessionId,"bob"),{statusCode:409});
    await assert.rejects(manager.startExistingSession(moved.session.sessionId,"alice"),{statusCode:403});
    store.addRoomMember(destination.roomId,"alice","bob",RoomRole.VIEWER);
    await assert.rejects(manager.startExistingSession(moved.session.sessionId,"bob"),{statusCode:403});
    store.addRoomMember(destination.roomId,"alice","bob",RoomRole.EDITOR);
    const first=manager.startExistingSession(moved.session.sessionId," bob ");
    assert.equal(store.getAgentSession(moved.session.sessionId,"bob").status,SessionStatus.CONNECTING);
    await assert.rejects(manager.startExistingSession(moved.session.sessionId,"bob"),{statusCode:409});
    assert.throws(()=>store.moveCreatedAgentSession(moved.session.sessionId,"bob",room.roomId),{statusCode:409});
    const ready=await first;
    assert.equal(ready.sessionId,moved.session.sessionId);
    assert.equal(ready.roomId,destination.roomId);
    assert.equal(ready.messagingEnabled,false);
    assert.equal(ready.status,SessionStatus.READY);
    assert.deepEqual(manager.listSessionEvents(ready.sessionId,"bob"),[]);
    assert.deepEqual(manager.listPendingPermissions(ready.sessionId,"bob"),[]);
    assert.equal((await manager.prompt(ready.sessionId,"bob","fresh")).response,"fake reply: fresh");
    assert.equal(store.listRoomSessions(destination.roomId,"bob").length,1);
    assert.equal(store.getAgentSession(created.sessionId,"bob").status,SessionStatus.STOPPED);
    await manager.stopSession(ready.sessionId,"bob");
    await assert.rejects(manager.startExistingSession(ready.sessionId,"bob"),{statusCode:409});
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP existing startup rechecks continuous room authorization after provider spawn", async () => {
  const {directory,store,room,manager}=createManager({maxSessions:1},false,["--slow-session-new"]);
  try {
    store.addWorkspaceMember(room.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    const config=store.createAgentSession(room.roomId,"bob","gemini","Authorization race");
    const pending=manager.startExistingSession(config.sessionId,"bob"); void pending.catch(()=>{});
    await waitUntil(()=>manager.managedSessionIds("bob").length===1);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    await assert.rejects(pending,/başlatma yetkisi değişti/);
    assert.equal(store.getAgentSession(config.sessionId,"bob").status,SessionStatus.FAILED);
    assert.deepEqual(manager.managedSessionIds("bob"),[]);
    await assert.rejects(manager.startExistingSession(config.sessionId,"bob"),{statusCode:409});
    const fresh=store.createAgentSession(room.roomId,"bob","gemini","Fresh after failure");
    assert.equal((await manager.startExistingSession(fresh.sessionId,"bob")).status,SessionStatus.READY);
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP existing startup failure is visible and frees capacity without exposing provider error payload", async () => {
  const {directory,store,room,manager}=createManager({maxSessions:1},false,["--fail-session-new"]);
  try {
    for(let i=0;i<2;i++){
      const config=store.createAgentSession(room.roomId,"alice","gemini","Failed startup "+i);
      await assert.rejects(manager.startExistingSession(config.sessionId,"alice"),error=>{
        assert.equal((error as {statusCode:number}).statusCode,503);
        assert.match((error as Error).message,/ACP başlatması doğrulanmadı/);
        assert.doesNotMatch(String(error),/private fixture diagnostics/);
        return true;
      });
      assert.equal(store.getAgentSession(config.sessionId,"alice").status,SessionStatus.FAILED);
      assert.deepEqual(manager.managedSessionIds("alice"),[]);
    }
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP missing provider command gives a safe install diagnostic and never reports ready", async () => {
  const sensitiveExecutable = join(tmpdir(), "uap-private-workspace-marker", "missing-provider-command");
  const {directory,store,room,manager}=createManager({},false,[],sensitiveExecutable);
  try {
    await assert.rejects(manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"Missing provider"}),error=>{
      assert.equal((error as {statusCode:number}).statusCode,503);
      assert.match((error as Error).message,/Gemini ACP komutu bulunamadı/);
      assert.match((error as Error).message,/kurulu.*PATH/);
      assert.doesNotMatch((error as Error).message,/uap-private-workspace-marker|missing-provider-command|ENOENT|spawn/);
      return true;
    });
    const [failed]=store.listRoomSessions(room.roomId,"alice");
    assert.equal(failed?.status,SessionStatus.FAILED);
    assert.deepEqual(manager.managedSessionIds("alice"),[]);
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP provider authorization rejection is actionable without exposing provider error details", async () => {
  const {directory,store,room,manager}=createManager({},false,["--auth-fail"]);
  try {
    await assert.rejects(manager.startSession({roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"Auth fixture"}),error=>{
      assert.equal((error as {statusCode:number}).statusCode,503);
      assert.match((error as Error).message,/yerel oturum açma veya erişim yetkisini doğrulamadı/);
      assert.match((error as Error).message,/kendi CLI'sinde oturum aç/);
      assert.doesNotMatch((error as Error).message,/synthetic-private-secret|synthetic\/private\/workspace|Unauthorized|api_key/);
      return true;
    });
    const [failed]=store.listRoomSessions(room.roomId,"alice");
    assert.equal(failed?.status,SessionStatus.FAILED);
    assert.deepEqual(manager.managedSessionIds("alice"),[]);
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP starts a persisted moved configuration after local store restart with fresh runtime state", async () => {
  const directory=mkdtempSync(join(tmpdir(),"uap-acp-start-sqlite-"));
  const path=join(directory,"state.sqlite");
  let store=new SQLitePlatformStore(path);
  let manager:ACPPlatformSessionManager|undefined;
  try {
    const workspace=store.createWorkspace("Persistent ACP configuration","alice");
    const source=store.createRoom(workspace.workspaceId,"alice","Source");
    const destination=store.createRoom(workspace.workspaceId,"alice","Destination");
    const config=store.createAgentSession(source.roomId,"alice","gemini","Move after restart");
    const moved=store.moveCreatedAgentSession(config.sessionId,"alice",destination.roomId);
    store.close();
    store=new SQLitePlatformStore(path);
    manager=new ACPPlatformSessionManager(store,{
      workspaceRoot:join(directory,"workspaces"),startupTimeoutMs:5_000,promptTimeoutMs:5_000,
      providerCommands:{gemini:{providerId:"gemini",executable:process.execPath,args:[fakeAgentPath],installHint:"fixture"}},
    });
    const freshId=moved.session.sessionId;
    assert.equal(store.getAgentSession(freshId,"alice").status,SessionStatus.CREATED);
    await assert.rejects(manager.startExistingSession(config.sessionId,"alice"),{statusCode:409});
    assert.deepEqual(manager.managedSessionIds("alice"),[]);
    assert.equal((await manager.startExistingSession(freshId,"alice")).status,SessionStatus.READY);
    assert.deepEqual(manager.listSessionEvents(freshId,"alice"),[]);
    assert.equal((await manager.prompt(freshId,"alice","persisted")).response,"fake reply: persisted");
    await manager.stopSession(freshId,"alice");
    await manager.stopAll();
    manager=undefined;
    store.close();
    store=new SQLitePlatformStore(path);
    assert.equal(store.getAgentSession(freshId,"alice").status,SessionStatus.STOPPED);
    assert.equal(store.getAgentSession(config.sessionId,"alice").status,SessionStatus.STOPPED);
  } finally {
    try { if(manager) await manager.stopAll(); } finally { store.close(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
  }
});

test("ACP startup auth loss during handshake blocks a subsequent session/new dispatch", async () => {
  const {directory,store,room,manager}=createManager({},false,["--slow-initialize","--mark-session-new"]);
  try {
    store.addWorkspaceMember(room.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    const config=store.createAgentSession(room.roomId,"bob","gemini","Handshake race");
    const pending=manager.startExistingSession(config.sessionId,"bob"); void pending.catch(()=>{});
    await waitUntil(()=>manager.managedSessionIds("bob").length===1);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    await assert.rejects(pending,/başlatma yetkisi değişti/);
    const marker=join(directory,"workspaces","room-"+createHash("sha256").update(room.roomId).digest("hex").slice(0,24),"session-new-marker");
    assert.equal(existsSync(marker),false);
    assert.equal(store.getAgentSession(config.sessionId,"bob").status,SessionStatus.FAILED);
    assert.deepEqual(manager.managedSessionIds("bob"),[]);
  } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
});

test("ACP prompt failure still terminates its process when terminal status writes fail", async () => {
  const {directory, store, room, manager}=createManager({maxSessions:2});
  const input={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"fixture"};
  const originalUpdate=store.updateAgentSessionStatus.bind(store);
  try {
    const failing=await manager.startSession(input);
    const sibling=await manager.startSession(input);
    const id=failing.session.sessionId;
    // Inject failures *after* the provider has completed its prompt, then
    // during failure-state persistence. Neither failure may skip cleanup.
    store.updateAgentSessionStatus=(sessionId,actor,status)=>{
      if(sessionId===id && (status===SessionStatus.READY || status===SessionStatus.FAILED)) {
        throw new Error("synthetic-private-status-write-details");
      }
      return originalUpdate(sessionId,actor,status);
    };
    const outcome=await Promise.allSettled([manager.prompt(id,"alice","valid fixture prompt")]);
    assert.equal(outcome[0].status,"rejected");
    assert.ok(!manager.managedSessionIds("alice").includes(id),"failed persistence must not leave a live managed provider");
    if(process.platform!=="win32" && failing.processId!==null) {
      assert.throws(()=>process.kill(failing.processId!,0),{code:"ESRCH"});
    }
    const failure=outcome[0].reason;
    assert.ok(failure instanceof Error && /ACP prompt failed/.test(failure.message) &&
      !failure.message.includes("synthetic-private-status-write-details") &&
      "statusCode" in failure && failure.statusCode===503);
    assert.equal(manager.activePrompt(id,"alice"),null);
    assert.deepEqual(manager.listPendingPermissions(id,"alice"),[]);
    assert.throws(()=>manager.assertNotStopping(id),/stopping/);
    // The confirmed-close reservation has been released; the unrelated
    // provider remains usable and a replacement occupies the freed slot.
    assert.equal((await manager.prompt(sibling.session.sessionId,"alice","sibling")).response,"fake reply: sibling");
    const replacement=await manager.startSession(input);
    await manager.stopSession(replacement.session.sessionId,"alice");
    store.updateAgentSessionStatus=originalUpdate;
    assert.equal((await manager.stopSession(id,"alice")).status,SessionStatus.STOPPED);
    assert.doesNotThrow(()=>manager.assertNotStopping(id));
  } finally {
    store.updateAgentSessionStatus=originalUpdate;
    await manager.stopAll();
    rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("ACP resume grants cannot survive loss and restoration of room authority", async () => {
  const {directory,store,room,manager}=createManager({},true);
  try {
    store.addWorkspaceMember(room.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    const input={roomId:room.roomId,actorUserId:"bob",provider:"gemini",label:"resume fence"};
    const active=await manager.startSession(input);
    const stopped=await manager.stopSession(active.session.sessionId,"bob");
    assert.equal(manager.canResume(stopped,"bob"),true);
    // A no-op role assignment must not invalidate an uninterrupted grant.
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    assert.equal(manager.canResume(stopped,"bob"),true);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
    assert.equal(manager.canResume(stopped,"bob"),false);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    assert.equal(manager.canResume(stopped,"bob"),false,"promotion must not revive the old remote session");
    await assert.rejects(manager.startSession({...input,resumeFromSessionId:stopped.sessionId}),{statusCode:409});
    // Fresh provider sessions remain possible after explicit restoration.
    assert.equal((await manager.startSession(input)).session.status,SessionStatus.READY);
  } finally {
    await manager.stopAll();
    rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("ACP room owner revokes both previously stopped and concurrently retiring resume grants",async()=>{
  const {directory,store,room,manager}=createManager({},true);
  try {
    store.addWorkspaceMember(room.workspaceId,"alice","bob",WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,"alice","bob",RoomRole.EDITOR);
    const input={roomId:room.roomId,actorUserId:"bob",provider:"gemini",label:"force resume fence"};
    const first=await manager.startSession(input);
    const stopped=await manager.stopSession(first.session.sessionId,"bob");
    assert.equal(manager.canResume(stopped,"bob"),true);
    await manager.stopSession(stopped.sessionId,"alice");
    assert.equal(manager.canResume(stopped,"bob"),false);
    await assert.rejects(manager.startSession({...input,resumeFromSessionId:stopped.sessionId}),{statusCode:409});
    const second=await manager.startSession(input);
    const [ownerStopped,forcedStopped]=await Promise.all([
      manager.stopSession(second.session.sessionId,"bob"),
      manager.stopSession(second.session.sessionId,"alice"),
    ]);
    assert.equal(ownerStopped.status,SessionStatus.STOPPED);
    assert.equal(forcedStopped.status,SessionStatus.STOPPED);
    assert.equal(manager.canResume(ownerStopped,"bob"),false);
    await assert.rejects(manager.startSession({...input,resumeFromSessionId:ownerStopped.sessionId}),{statusCode:409});
  } finally {
    await manager.stopAll();
    rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("ACP explicit stop closes a busy provider and cancels its pending permission even if consent persistence fails", async()=>{
  const {directory,store,room,manager}=createManager({maxSessions:2});
  const input={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"explicit stop fixture"};
  const originalMessaging=store.setAgentMessaging.bind(store);
  let outstanding:Promise<unknown>|undefined;
  try {
    const target=await manager.startSession(input);
    const sibling=await manager.startSession(input);
    const id=target.session.sessionId;
    store.setAgentMessaging(id,"alice",true);
    outstanding=manager.prompt(id,"alice","ask-permission");
    void outstanding.catch(()=>{});
    await waitUntil(()=>manager.listPendingPermissions(id,"alice").length===1);
    const permissionId=manager.listPendingPermissions(id,"alice")[0].permissionId;
    let failedConsentWrites=0;
    store.setAgentMessaging=(sessionId,actor,enabled)=>{
      if(sessionId===id && !enabled){ failedConsentWrites++; throw new Error("synthetic-private-consent-write-details"); }
      return originalMessaging(sessionId,actor,enabled);
    };
    const [outcome]=await Promise.allSettled([manager.stopSession(id,"alice")]);
    assert.equal(failedConsentWrites,1);
    assert.ok(!manager.managedSessionIds("alice").includes(id),"consent-write failure must not leave target provider live");
    if(process.platform!=="win32"&&target.processId!==null)assert.throws(()=>process.kill(target.processId!,0),{code:"ESRCH"});
    assert.equal(outcome.status,"fulfilled","confirmed STOPPED commit can reconcile the earlier consent write");
    assert.equal(outcome.value.status,SessionStatus.STOPPED);
    assert.equal(outcome.value.messagingEnabled,false);
    await assert.rejects(outstanding,/ACP prompt failed/);
    assert.deepEqual(manager.listPendingPermissions(id,"alice"),[]);
    assert.throws(()=>manager.resolvePermissionRequest(id,"alice",permissionId,"allow-once"),/not found/);
    assert.equal(manager.activePrompt(id,"alice"),null);
    assert.equal((await manager.prompt(sibling.session.sessionId,"alice","sibling")).response,"fake reply: sibling");
    // The stopped process released its capacity reservation; it cannot
    // wedge the sibling or replacement slot merely because consent failed.
    await manager.startSession(input);
  } finally {
    store.setAgentMessaging=originalMessaging;
    await manager.stopAll();
    await outstanding?.catch(()=>{});
    rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("ACP explicit stop closes a provider despite both consent and terminal persistence failures, retaining the stop fence until retry",async()=>{
  const {directory,store,room,manager}=createManager({maxSessions:1},true);
  const input={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"stop state recovery fixture"};
  const originalMessaging=store.setAgentMessaging.bind(store);
  const originalUpdate=store.updateAgentSessionStatus.bind(store);
  try {
    const target=await manager.startSession(input);
    const id=target.session.sessionId;
    store.setAgentMessaging(id,"alice",true);
    store.setAgentMessaging=(sessionId,actor,enabled)=>{
      if(sessionId===id && !enabled)throw new Error("synthetic-private-consent-write-details");
      return originalMessaging(sessionId,actor,enabled);
    };
    let failedStops=0;
    store.updateAgentSessionStatus=(sessionId,actor,status)=>{
      if(sessionId===id && status===SessionStatus.STOPPED){failedStops++;throw new Error("synthetic-private-stop-write-details");}
      return originalUpdate(sessionId,actor,status);
    };
    const [outcome]=await Promise.allSettled([manager.stopSession(id,"alice")]);
    assert.ok(!manager.managedSessionIds("alice").includes(id),"both failed writes must not leave the managed provider alive");
    if(process.platform!=="win32"&&target.processId!==null)assert.throws(()=>process.kill(target.processId!,0),{code:"ESRCH"});
    assert.equal(failedStops,1,"terminal reconciliation attempted after the failed consent write");
    assert.equal(outcome.status,"rejected","uncommitted STOPPED state must not report success");
    assert.ok(outcome.reason instanceof Error&&"statusCode" in outcome.reason&&outcome.reason.statusCode===503);
    assert.ok(!outcome.reason.message.includes("synthetic-private"));
    assert.equal(store.getAgentSession(id,"alice").status,SessionStatus.READY);
    assert.throws(()=>manager.assertNotStopping(id),/stopping/);
    assert.equal(manager.canResume(store.getAgentSession(id,"alice"),"alice"),false);
    await assert.rejects(manager.prompt(id,"alice","blocked"),/stopping/);
    // Capacity follows verified process closure, not an unavailable DB row.
    const replacement=await manager.startSession(input);
    await manager.stopSession(replacement.session.sessionId,"alice");
    store.setAgentMessaging=originalMessaging;
    store.updateAgentSessionStatus=originalUpdate;
    const stopped=await manager.stopSession(id,"alice");
    assert.equal(stopped.status,SessionStatus.STOPPED);
    assert.equal(stopped.messagingEnabled,false);
    assert.doesNotThrow(()=>manager.assertNotStopping(id));
    assert.equal(manager.canResume(stopped,"alice"),false,"no old resume grant after uncertain persistence");
    await assert.rejects(manager.startSession({...input,resumeFromSessionId:id}),{statusCode:409});
  } finally {
    store.setAgentMessaging=originalMessaging;
    store.updateAgentSessionStatus=originalUpdate;
    await manager.stopAll();
    rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("ACP graceful stop with a failed consent write never mints a resume grant even if the final stop commits",async()=>{
  const {directory,store,room,manager}=createManager({},true);
  const input={roomId:room.roomId,actorUserId:"alice",provider:"gemini",label:"revoke before resume fixture"};
  const originalMessaging=store.setAgentMessaging.bind(store);
  try {
    const target=await manager.startSession(input);
    const id=target.session.sessionId;
    store.setAgentMessaging(id,"alice",true);
    store.setAgentMessaging=(sessionId,actor,enabled)=>{
      if(sessionId===id && !enabled)throw new Error("synthetic-private-consent-write-details");
      return originalMessaging(sessionId,actor,enabled);
    };
    const [outcome]=await Promise.allSettled([manager.stopSession(id,"alice")]);
    assert.equal(outcome.status,"fulfilled");
    assert.equal(outcome.value.status,SessionStatus.STOPPED);
    assert.equal(outcome.value.messagingEnabled,false);
    assert.equal(manager.canResume(outcome.value,"alice"),false);
    await assert.rejects(manager.startSession({...input,resumeFromSessionId:id}),{statusCode:409});
  } finally {
    store.setAgentMessaging=originalMessaging;
    await manager.stopAll();
    rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});


test("ACP startup safely distinguishes handshake failure without claiming authentication failure", async () => {
  for (const [flag, expected] of [
    ["--startup-protocol-mismatch", /ACP protokolü doğrulanmadı/],
    ["--startup-initialize-rejected", /ACP ilk bağlantı isteğini reddetti/],
    ["--startup-malformed", /ACP protokolü doğrulanmadı/],
    ["--startup-no-response", /başlatma yanıtı zamanında alınamadı/],
    ["--startup-early-exit", /ACP işlemi bağlantı kurulmadan kapandı/],
  ] as const) {
    const {directory,store,room,manager}=createManager({startupTimeoutMs:flag==="--startup-no-response"?1000:5000},false,[flag]);
    try {
      const config=store.createAgentSession(room.roomId,"alice","gemini","Handshake fixture");
      await assert.rejects(manager.startExistingSession(config.sessionId,"alice"),error=>{
        assert.equal((error as PlatformError).statusCode,503);
        assert.match((error as Error).message,expected);
        assert.equal(publicExistingAcpStartupDiagnostic(error),(error as Error).message);
        assert.doesNotMatch(String(error),/synthetic-private-secret|private\/workspace|code=42|erişim yetkisini doğrulamadı/);
        return true;
      });
      assert.equal(store.getAgentSession(config.sessionId,"alice").status,SessionStatus.FAILED);
      assert.deepEqual(manager.managedSessionIds("alice"),[]);
    } finally { await manager.stopAll(); rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
  }
});

test("existing ACP startup public diagnostic admits exact safe categories only", () => {
  const auth = "Codex sağlayıcısı yerel oturum açma veya erişim yetkisini doğrulamadı. Sağlayıcının kendi CLI'sinde oturum açıp gerekli yetkiyi kontrol edin; UAP bu bağlantıyı hazır olarak işaretlemedi.";
  const missing = "Gemini ACP komutu bulunamadı. Sağlayıcı CLI/ACP köprüsünün kurulu olduğunu ve uygulama ortamında PATH üzerinden erişildiğini kontrol edin.";
  const permissions = "Claude ACP komutu için yerel çalıştırma izni yok. Sağlayıcı kurulumunu ve işletim sistemi izinlerini kontrol edin.";
  const protocol = "Gemini ACP protokolü doğrulanmadı. CLI/ACP köprüsünün sürüm 1 uyumunu kontrol edin; bağlantı hazır olarak işaretlenmedi.";
  const timeout = "Codex ACP başlatma yanıtı zamanında alınamadı. Yerel sağlayıcının durumunu ve sürümünü kontrol edin; bağlantı hazır olarak işaretlenmedi.";
  const exit = "Claude ACP işlemi bağlantı kurulmadan kapandı. CLI/ACP köprüsünü ve yerel hesap durumunu kendi terminalinizde kontrol edin; kapanma nedeni doğrulanmadı.";
  const rejected = "Codex ACP ilk bağlantı isteğini reddetti. CLI/ACP köprüsünün kurulumunu ve yerel sağlayıcı durumunu kontrol edin; ret nedeni doğrulanmadı.";
  for(const fixed of [auth,missing,permissions,protocol,timeout,exit,rejected]) {
    assert.equal(publicExistingAcpStartupDiagnostic(new PlatformError(fixed,503)),fixed);
    assert.equal(publicExistingAcpStartupDiagnostic(new PlatformError(fixed+" secret/path",503)),undefined);
    assert.equal(publicExistingAcpStartupDiagnostic(new PlatformError(fixed,403)),undefined);
    assert.equal(publicExistingAcpStartupDiagnostic(new Error(fixed)),undefined);
  }
  assert.equal(publicExistingAcpStartupDiagnostic(new PlatformError("ACP başlatma başarısız; sağlayıcı sürecinin kapanışı henüz doğrulanmadı.",503)),undefined);
  assert.equal(publicExistingAcpStartupDiagnostic(new PlatformError("private provider error",503)),undefined);
});
