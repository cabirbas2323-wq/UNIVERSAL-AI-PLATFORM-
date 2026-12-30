import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/local-room-client.js";
import { RoomRole, ValidationError, WorkspaceRole } from "../platform/models.js";
import type { ProviderCommand } from "../adapters/acp.js";
import { ActionStatus, PrincipalType } from "../platform/security.js";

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

test("ACP SDK exercises the actual loopback workflow with a mock stdio provider", async (t) => {
  const fixtureRoot = mkdtempSync(join(tmpdir(), "uap-acp-sdk-"));
  const fixture = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
  const priorWorkspaceRoot = process.env.UAP_WORKSPACE_ROOT;
  const priorNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  process.env.UAP_WORKSPACE_ROOT = join(fixtureRoot, "workspaces");
  mkdirSync(process.env.UAP_WORKSPACE_ROOT);
  try {
    const { app, store, acpManager, policy } = await import("../server.js");
    // The same directly trusted executable profile used by ACP manager tests:
    // real local child process + JSON-RPC stdio + real HTTP routing, without
    // relying on the installed provider or OS-specific PATH/shebang/.cmd files.
    // Only this node:test context can replace the private resolver in memory;
    // no production code, application configuration, environment override or
    // request field exposes this fixture selection.
    const resolver = acpManager as unknown as { profileForProvider(provider: string): ProviderCommand };
    const fixtureProfile = t.mock.method(resolver, "profileForProvider", (provider: string): ProviderCommand => {
      if (provider.trim().toLowerCase() !== "gemini") throw new ValidationError("No mock profile for requested provider.");
      return { providerId: "gemini", executable: process.execPath, args: [fixture, "--load-session"], installHint: "fixture" };
    });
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
      // Raw HTTP cannot inject its own process profile. Even explicitly
      // supplied executable/arguments are ignored by the deployed endpoint;
      // only the trusted in-process resolver supplies the fixture command.
      const injected = await fetch(baseUrl+"/api/acp/sessions",{
        method:"POST",headers:{"Content-Type":"application/json","X-Actor-User-Id":editor},
        body:JSON.stringify({roomId:room.roomId,provider:"gemini",label:"Injection check",executable:"must-not-launch",args:["must-not-run"],providerCommands:{gemini:{executable:"must-not-launch"}}}),
      });
      assert.equal(injected.status,201,`Trusted mock ACP start failed (${process.platform}; HTTP ${injected.status})`);
      const injectedSession=(await injected.json()).session;
      assert.equal((await client.promptAcpSession(injectedSession.sessionId,{text:"trusted fixture",clientRequestId:randomUUID()})).response,"fake reply: trusted fixture");
      await client.stopAcpSession(injectedSession.sessionId);
      assert.ok(fixtureProfile.mock.callCount()>=1);
      const started = await client.startAcpSession(room.roomId, "gemini", "Fake ACP").catch((error: unknown) => {
        // Report only the safe HTTP code/status/phase, never provider errors,
        // runtime paths, account data or response bodies.
        if (error instanceof LocalRoomClientError) {
          throw new Error(`Mock ACP start failed (${process.platform}; code=${error.code}; status=${error.status ?? "none"})`);
        }
        throw error;
      });
      const id = started.sessionId;
      const providerCallsBeforeBulk = fixtureProfile.mock.callCount();
      assert.deepEqual(started, { sessionId: id, roomId: room.roomId, provider: "gemini", label: "Fake ACP", status: "ready" });
      const selectedConfig = store.createAgentSession(room.roomId, editor, "gemini", "Selected configuration");
      const sibling = store.createAgentSession(room.roomId, editor, "gemini", "Unaffected sibling");
      const bulk = await ownerClient.stopSelectedAcpSessions(room.roomId, [selectedConfig.sessionId], true);
      assert.deepEqual(bulk, { roomId: room.roomId, results: [{ sessionId: selectedConfig.sessionId, outcome: "stopped" }] });
      assert.equal(fixtureProfile.mock.callCount(), providerCallsBeforeBulk, "bulk stop must never start a provider");
      assert.equal(store.getAgentSession(sibling.sessionId, editor).status, "created");
      assert.equal(store.getAgentSession(id, editor).status, "ready");
      const denied = await another.stopSelectedAcpSessions(room.roomId, [sibling.sessionId], true);
      assert.deepEqual(denied.results, [{ sessionId: sibling.sessionId, outcome: "denied" }]);
      const foreign = store.createAgentSession(hidden.roomId, owner, "gemini", "Other room");
      const wrongRoom = await ownerClient.stopSelectedAcpSessions(room.roomId, [foreign.sessionId], true);
      assert.deepEqual(wrongRoom.results, [{ sessionId: foreign.sessionId, outcome: "denied" }]);
      assert.equal(store.getAgentSession(foreign.sessionId, owner).status, "created");
      const bulkLive = await client.startAcpSession(room.roomId, "gemini", "Permanent bulk live");
      const stoppedLive = await client.stopSelectedAcpSessions(room.roomId, [bulkLive.sessionId], true);
      assert.deepEqual(stoppedLive.results, [{ sessionId: bulkLive.sessionId, outcome: "stopped" }]);
      assert.equal(acpManager.canResume(store.getSessionInternal(bulkLive.sessionId)!, editor), false);
      await assert.rejects(acpManager.startSession({ roomId: room.roomId, actorUserId: editor, provider: "gemini",
        label: "No bulk resume", resumeFromSessionId: bulkLive.sessionId }), { statusCode: 409 });
      const priorResume = await client.startAcpSession(room.roomId, "gemini", "Room owner revoke");
      const graceful = await client.stopAcpSession(priorResume.sessionId);
      assert.equal(acpManager.canResume(store.getSessionInternal(priorResume.sessionId)!, editor), true);
      const revokedPrior = await ownerClient.stopSelectedAcpSessions(room.roomId, [priorResume.sessionId], true);
      assert.deepEqual(revokedPrior.results, [{ sessionId: priorResume.sessionId, outcome: "already_stopped" }]);
      assert.equal(acpManager.canResume(store.getSessionInternal(graceful.sessionId)!, editor), false);
      await assert.rejects(acpManager.startSession({ roomId: room.roomId, actorUserId: editor, provider: "gemini",
        label: "No forced resume", resumeFromSessionId: priorResume.sessionId }), { statusCode: 409 });
      await assert.rejects(ownerClient.stopSelectedAcpSessions(room.roomId, [id, id], true), { code: "input" });
      await assert.rejects(ownerClient.stopSelectedAcpSessions(room.roomId, [" " + id], true), { code: "input" });
      await assert.rejects(ownerClient.stopSelectedAcpSessions(room.roomId, [id + " "], true), { code: "input" });
      await assert.rejects(ownerClient.stopSelectedAcpSessions(room.roomId, Array.from({length:51},(_,i)=>`unknown-${i}`), true), { code: "input" });
      const retryTarget = store.createAgentSession(room.roomId, editor, "gemini", "Retry target");
      const nextTarget = store.createAgentSession(room.roomId, editor, "gemini", "Next target");
      const stopSession = acpManager.stopSession.bind(acpManager);
      const stopCalls: string[] = [];
      let failOnce = true;
      let revokeAfterFirst: string | undefined;
      t.mock.method(acpManager, "stopSession", async (sessionId: string, actorId: string, options?: { permanent?: boolean }) => {
        stopCalls.push(sessionId);
        if (sessionId === retryTarget.sessionId && failOnce) { failOnce = false; throw new Error("synthetic stop uncertainty"); }
        const stopped = await stopSession(sessionId, actorId, options);
        if (sessionId === revokeAfterFirst) {
          revokeAfterFirst = undefined;
          store.removeRoomMember(room.roomId, owner, editor);
        }
        return stopped;
      });
      const partial = await ownerClient.stopSelectedAcpSessions(room.roomId, [retryTarget.sessionId, nextTarget.sessionId], true);
      assert.deepEqual(partial.results, [
        { sessionId: retryTarget.sessionId, outcome: "unverified" },
        { sessionId: nextTarget.sessionId, outcome: "stopped" },
      ]);
      assert.deepEqual((await ownerClient.stopSelectedAcpSessions(room.roomId, [retryTarget.sessionId], true)).results,
        [{ sessionId: retryTarget.sessionId, outcome: "stopped" }]);
      const concurrentTargets = [
        store.createAgentSession(room.roomId, editor, "gemini", "Concurrent A"),
        store.createAgentSession(room.roomId, editor, "gemini", "Concurrent B"),
      ];
      const concurrentStops = await Promise.all(concurrentTargets.map(target =>
        ownerClient.stopSelectedAcpSessions(room.roomId, [target.sessionId], true)));
      assert.ok(concurrentStops.every(receipt => receipt.results[0]?.outcome === "stopped"));
      const fifty = Array.from({length:50},(_,i)=>store.createAgentSession(room.roomId, editor, "gemini", `Cap ${i}`).sessionId);
      const capped = await ownerClient.stopSelectedAcpSessions(room.roomId, fifty, true);
      assert.equal(capped.results.length, 50);
      assert.ok(capped.results.every(result => result.outcome === "stopped"));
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
      // Raw HTTP malformed consent must not resolve/cancel a live request.
      // The same pending ID remains available after every rejected body.
      const permissionUrl=baseUrl+"/api/acp/sessions/"+id+"/permissions/"+pending.permissionId;
      const marker="synthetic-private-consent-marker";
      const malformed: Array<{body?:string|Buffer;contentType?:string;encoding?:string;status?:number}>=[
        {body:"{}"},{body:'{"optionID":"'+marker+'"}'},{body:'{"optionId":42}'},{body:'{"optionId":false}'},
        {body:'{"optionId":{}}'},{body:'{"optionId":[]}'},{body:'{"optionId":""}'},{body:'{"optionId":"   "}'},
        {body:'{"optionId":"'+ "a".repeat(129)+'"}'},{body:'{"optionId":"x\\u0000"}'},{body:'null'},{body:'[]'},
        {body:'{"optionId":null,"extra":"'+marker+'"}'},
        {body:'{"optionId":null,"optionId":"allow-once"}'},
        {body:'{"optionId":"allow-once","\\u006fptionId":null}'},{body:'{"optionId":'},
        {body:Buffer.from([0xff,0xfe])},{body:marker,contentType:"text/plain"},
        {body:marker,encoding:"gzip"},{body:" ".repeat(2050)+marker,status:413},{},
      ];
      for(const bad of malformed){
        const response=await fetch(permissionUrl,{method:"POST",headers:{"X-Actor-User-Id":editor,
          "Content-Type":bad.contentType??"application/json",...(bad.encoding?{"Content-Encoding":bad.encoding}:{})},
          body:bad.body as BodyInit|undefined});
        assert.equal(response.status,bad.status??400);
        assert.doesNotMatch(await response.text(),new RegExp(marker));
        assert.equal((await client.listAcpPermissions(id))[0]?.permissionId,pending.permissionId);
      }
      const selected = { decision: "allow-once", optionId: "allow-once" } as const;
      await assert.rejects(another.decideAcpPermission(id, pending.permissionId, selected), { code: "http", status: 403 });
      const unrelated = store.createAgentSession(room.roomId, editor, "local", "Other session");
      await assert.rejects(client.decideAcpPermission(unrelated.sessionId, pending.permissionId, selected), { code: "conflict", status: 409 });
      await assert.rejects(client.decideAcpPermission(id, pending.permissionId, { ...selected, optionId: "allow-always" }),
        { code: "conflict", status: 409 });
      await assert.rejects(client.decideAcpPermission(id, pending.permissionId, { ...selected, optionId: "reject-once" }),
        { code: "conflict", status: 409 });
      const receipt = await client.decideAcpPermission(id, pending.permissionId, selected);
      assert.deepEqual(receipt, { permissionId: pending.permissionId, decision: "allow-once", recorded: true });
      assert.equal((await permissionPrompt).response, "permission granted");
      await assert.rejects(client.decideAcpPermission(id, pending.permissionId, selected), { code: "conflict", status: 409 });
      assert.deepEqual(await client.listAcpPermissions(id), []);

      for (const decision of [{ decision: "reject-once", optionId: "reject-once" }, { decision: "cancel" }] as const) {
        const prompt = client.promptAcpSession(id, { text: "ask-permission", clientRequestId: randomUUID(), timeoutMs: 10_000 });
        void prompt.catch(() => {});
        const fresh = await waitFor(async () => (await client.listAcpPermissions(id))[0]);
        assert.notEqual(fresh.permissionId, pending.permissionId);
        assert.equal((await client.decideAcpPermission(id, fresh.permissionId, decision)).recorded, true);
        assert.equal((await prompt).response, "permission rejected");
      }

      const principal = {
        roomId: room.roomId, principalType: PrincipalType.USER, principalId: editor, resourceType: "fixture",
        resourceId: "/private/provider-input", operation: "read",
      };
      policy.grantActionPermission({ ...principal, actorUserId: owner });
      const action = policy.beginAction({ ...principal, actorUserId: editor, idempotencyKey: "private-idempotency" });
      const running = await ownerClient.readRoomAudit(room.roomId, 1);
      assert.deepEqual(running.observedActions.map(({ actionId, status }) => ({ actionId, status })),
        [{ actionId: action.actionId, status: "running" }]);
      policy.finishAction({ actionId: action.actionId, actorUserId: editor, status: ActionStatus.UNVERIFIED,
        evidenceRef: "/private/evidence-path" });
      const policyBeforeAudit = policy.exportSnapshot();
      const audit = await ownerClient.readRoomAudit(room.roomId);
      assert.equal(audit.roomId, room.roomId);
      assert.equal(audit.source, "room-audit-window");
      assert.deepEqual(audit.observedActions.map(({ actionId, status }) => ({ actionId, status })),
        [{ actionId: action.actionId, status: "unverified" }]);
      assert.ok(audit.events.some((event) => event.category === "permission.granted"));
      assert.doesNotMatch(JSON.stringify(audit), /private|actorUserId|mcp-sdk|details/);
      await assert.rejects(client.readRoomAudit(room.roomId), { code: "http", status: 403 });
      await assert.rejects(client.readRoomAudit(hidden.roomId), { code: "http", status: 403 });
      assert.deepEqual(policy.exportSnapshot(), policyBeforeAudit);

      const next = await client.promptAcpSession(id, { text: "reuse after cancel", clientRequestId: randomUUID() });
      assert.equal(next.response, "fake reply: reuse after cancel");
      assert.equal(next.session.sessionId, id);
      assert.equal((await client.stopAcpSession(id)).status, "stopped");
      assert.equal(await client.activeAcpPrompt(id), null);
      // The moved configuration is a distinct, unstarted session; source
      // permissions stay attached to the terminal source identity.
      const destination = store.createRoom(workspace.workspaceId, owner, "Destination room");
      store.addRoomMember(destination.roomId, owner, editor, RoomRole.EDITOR);
      const created = store.createAgentSession(room.roomId, editor, "gemini", "Move and start");
      const sourceGrant={roomId:room.roomId,principalType:PrincipalType.SESSION,principalId:created.sessionId,
        resourceType:"fixture",resourceId:"source-only",operation:"read"};
      policy.grantActionPermission({...sourceGrant,actorUserId:owner});
      const moved = await client.moveCreatedSession(created.sessionId,destination.roomId);
      const movedId=moved.session.sessionId;
      assert.equal(moved.sourceSession.status,"stopped");
      await assert.rejects(client.startExistingAcpSession(created.sessionId),{code:"http",status:409});
      await assert.rejects(ownerClient.startExistingAcpSession(movedId),{code:"http",status:403});
      const forbiddenOverride = await fetch(baseUrl+`/api/acp/sessions/${movedId}/start`,{
        method:"POST",headers:{"Content-Type":"application/json","X-Actor-User-Id":editor},
        body:JSON.stringify({workingDirectory:"../outside",provider:"other",resumeFromSessionId:created.sessionId}),
      });
      assert.equal(forbiddenOverride.status,400);
      assert.equal(store.getAgentSession(movedId,editor).status,"created");
      const concurrent = await Promise.allSettled([client.startExistingAcpSession(movedId),client.startExistingAcpSession(movedId)]);
      assert.equal(concurrent.filter(result=>result.status==="fulfilled").length,1);
      assert.equal(concurrent.filter(result=>result.status==="rejected" && result.reason.status===409).length,1);
      const live = concurrent.find(result=>result.status==="fulfilled");
      assert.deepEqual(live?.status==="fulfilled" ? live.value : null,{sessionId:movedId,roomId:destination.roomId,provider:"gemini",label:"Move and start",status:"ready"});
      assert.equal(policy.authorizeAction({...sourceGrant,roomId:destination.roomId,principalId:movedId,actorUserId:editor}).allowed,false);
      assert.deepEqual(await client.listAcpEvents(movedId),[]);
      assert.equal((await client.promptAcpSession(movedId,{text:"new provider session",clientRequestId:randomUUID()})).response,"fake reply: new provider session");
      assert.equal((await client.stopAcpSession(movedId)).status,"stopped");
      // Root prompt continuity hardening invalidates an earlier permission
      // even if the owner is re-promoted before deciding. Test separately.
      const revoked = await client.startAcpSession(room.roomId, "gemini", "Revoked ACP");
      const revokedPrompt = client.promptAcpSession(revoked.sessionId, {text:"ask-permission",clientRequestId:randomUUID(),timeoutMs:10_000});
      void revokedPrompt.catch(()=>{});
      const oldPermission = await waitFor(async()=> (await client.listAcpPermissions(revoked.sessionId))[0]);
      const revokedRun = await waitFor(()=>client.activeAcpPrompt(revoked.sessionId));
      store.addRoomMember(room.roomId, owner, editor, RoomRole.VIEWER);
      await assert.rejects(client.decideAcpPermission(revoked.sessionId, oldPermission.permissionId, selected), {code:"http",status:403});
      store.addRoomMember(room.roomId, owner, editor, RoomRole.EDITOR);
      assert.deepEqual(await client.listAcpPermissions(revoked.sessionId),[]);
      await assert.rejects(client.decideAcpPermission(revoked.sessionId, oldPermission.permissionId, selected),{code:"conflict",status:409});
      await client.cancelAcpPrompt(revoked.sessionId,revokedRun.promptRunId);
      await assert.rejects(revokedPrompt,{code:"http",status:502});
      const concurrentLive = await client.startAcpSession(room.roomId, "gemini", "Concurrent bulk stop");
      const concurrentReceipts = await Promise.all([
        ownerClient.stopSelectedAcpSessions(room.roomId, [concurrentLive.sessionId], true),
        ownerClient.stopSelectedAcpSessions(room.roomId, [concurrentLive.sessionId], true),
      ]);
      assert.ok(concurrentReceipts.every(receipt => ["stopped", "already_stopped"].includes(receipt.results[0]!.outcome)));
      assert.equal(store.getAgentSession(concurrentLive.sessionId, editor).status, "stopped");

      const revokedFirst = store.createAgentSession(room.roomId, editor, "gemini", "Revoked first");
      const revokedNext = store.createAgentSession(room.roomId, editor, "gemini", "Revoked next");
      const callsBeforeRevocation = stopCalls.length;
      revokeAfterFirst = revokedFirst.sessionId;
      const revokedReceipt = await client.stopSelectedAcpSessions(room.roomId, [revokedFirst.sessionId, revokedNext.sessionId], true);
      assert.deepEqual(revokedReceipt.results, [
        { sessionId: revokedFirst.sessionId, outcome: "stopped" },
        { sessionId: revokedNext.sessionId, outcome: "denied" },
      ]);
      assert.deepEqual(stopCalls.slice(callsBeforeRevocation), [revokedFirst.sessionId]);
      store.addRoomMember(room.roomId, owner, editor, RoomRole.EDITOR);
      assert.deepEqual(acpManager.managedSessionIds(editor), []);
    } finally {
      try { await acpManager.stopAll(); } finally { await close(server); }
    }
  } finally {
    if (priorNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = priorNodeEnv;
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
    response = {session};
    assert.deepEqual(await client.startExistingAcpSession("session_sdk"),{
      sessionId:"session_sdk",roomId:"room_sdk",provider:"gemini",label:"SDK",status:"ready",
    });
    response = {session:{...session,sessionId:"wrong-id"}};
    await assert.rejects(client.startExistingAcpSession("session_sdk"),{code:"response"});
    response = {session:{...session,messagingEnabled:true}};
    await assert.rejects(client.startExistingAcpSession("session_sdk"),{code:"response"});
    response = launch;
    await assert.rejects(client.startExistingAcpSession("session_sdk"),{code:"response"});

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

    const permissionId = randomUUID();
    const options = [{ optionId: "fake", name: "Allow Once", kind: "allow_once" }];
    const tool = { title: "fixture", name: "fixture", kind: "execute" };
    const permission = { permissionId, sessionId: session.sessionId, createdAt: "fixture", options };
    const expected = [{ ...permission, tool }];
    response = { requests: [{ ...permission, toolCall: tool }] };
    assert.deepEqual(await client.listAcpPermissions(session.sessionId), expected);
    response = { requests: [{ ...permission, toolCall: {
      ...tool, locations: [{ path: "/private/path" }], locationsTruncated: true,
    } }] };
    assert.deepEqual(await client.listAcpPermissions(session.sessionId), expected);
    for (const locationsTruncated of [false, null, "true", 1]) {
      response = { requests: [{ ...permission, toolCall: { ...tool, locationsTruncated } }] };
      await assert.rejects(client.listAcpPermissions(session.sessionId), { code: "response" });
    }
  } finally {
    await close(server);
  }
});

test("ACP decision SDK never posts an ambiguous choice and audit rejects mixed-room success responses", async () => {
  const permissionId = randomUUID();
  const runId = randomUUID();
  const token = "D".repeat(43);
  let mode = "duplicate";
  let posts = 0;
  let selectedBody: unknown;
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST") {
      posts++;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        selectedBody = JSON.parse(Buffer.concat(chunks).toString());
        res.writeHead(404).end(JSON.stringify({ error: token }));
      });
    } else if (req.url?.endsWith("/permissions")) {
      const one = { optionId: "picked", name: "Allow once", kind: "allow_once" };
      const options = mode === "duplicate" ? [one, { ...one, kind: "reject_once" }] : [one];
      res.end(JSON.stringify({ requests: [{ permissionId, sessionId: "local", createdAt: "fixture",
        toolCall: { title: "fixture", name: "fixture", kind: "execute" }, options }] }));
    } else if (req.url?.endsWith("/active-prompt")) {
      res.end(JSON.stringify({ activePrompt: { promptRunId: runId, cancelRequested: false, clientRequestId: null } }));
    } else {
      const event = {
        eventId: `audit_${"1".repeat(32)}`, roomId: "local", actorUserId: "private-actor", eventType: "action.started",
        details: { action_id: `action_${"2".repeat(32)}`, status: "running", raw: "private details" }, createdAt: "2026-01-01T00:00:00.000Z",
      };
      const wrongRoom = { ...event, eventId: `audit_${"3".repeat(32)}`, roomId: "other" };
      res.end(JSON.stringify({ events: mode === "wrong" ? [event, wrongRoom] : [event] }));
    }
  });
  const baseUrl = await listen(server);
  try {
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token } });
    const input = { decision: "allow-once", optionId: "picked" } as const;
    await assert.rejects(client.decideAcpPermission("local", permissionId, input), { code: "conflict", status: 409 });
    assert.equal(posts, 0);
    mode = "stale-after-read";
    await assert.rejects(client.decideAcpPermission("local", permissionId, input), (error) =>
      error instanceof LocalRoomClientError && error.code === "http" && error.status === 404 && !error.message.includes(token)
    );
    assert.equal(posts, 1);
    assert.deepEqual(selectedBody, { optionId: "picked" });
    const projected = await client.readRoomAudit("local", 1);
    assert.equal(projected.observedActions[0].status, "running");
    assert.doesNotMatch(JSON.stringify(projected), /private|actorUserId|details/);
    mode = "wrong";
    await assert.rejects(client.readRoomAudit("local"), { code: "response" });
    await assert.rejects(client.readRoomAudit("local", 101), { code: "input" });
    assert.equal(posts, 1);
  } finally {
    await close(server);
  }
});
