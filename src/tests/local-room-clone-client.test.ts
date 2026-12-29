import assert from "node:assert/strict";
import { request, createServer, type Server } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { LocalRoomClient } from "../sdk/local-room-client.js";
import { WorkspaceRole } from "../platform/models.js";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw new Error("fixture listener failed");
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> { await new Promise<void>(resolve => server.close(() => resolve())); }

process.env.NODE_ENV = "test";
delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
const actor = "sdk_clone_owner", token = randomBytes(32).toString("base64url");
process.env.UAP_LOCAL_AUTH_JSON = JSON.stringify([{ actorId: actor, sha256: localBearerFingerprint(token) }]);
const { app, store, mcpManager } = await import("../server.js");
const upstream = createServer(app);
const base = await listen(upstream);

test("typed empty-room clone verifies exact blank room through local HTTP and never replays a lost POST", async () => {
  const workspaceOwner = "sdk_clone_workspace_owner";
  const workspace = store.createWorkspace("SDK clone fixture", workspaceOwner);
  store.addWorkspaceMember(workspace.workspaceId, workspaceOwner, actor, WorkspaceRole.EDITOR);
  const source = store.createRoom(workspace.workspaceId, actor, "SDK source", { templateId: "research@1" });
  store.updateRoomProfile(source.roomId, actor, { name: source.name, description: "PRIVATE_CLONE_TEXT", expectedRevision: 0 });
  store.addRoomRepository(source.roomId, actor, { url: "https://github.com/example/private-sdk-fixture", kind: "repo" });
  store.createAgentSession(source.roomId, actor, "codex", "PRIVATE_CLONE_SESSION");
  const posts: string[] = []; let dropNext = true, malformNext = false, downgradeNext = false;
  const proxy = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    for (const key of ["accept", "authorization", "content-type", "content-length"]) {
      const value = incoming.headers[key]; if (typeof value === "string") headers[key] = value;
    }
    const target = request(new URL(incoming.url ?? "/", base), { method: incoming.method, headers }, response => {
      const body: Buffer[] = [];
      response.on("data", chunk => body.push(Buffer.from(chunk)));
      response.on("end", () => {
        if (incoming.method === "POST" && incoming.url?.endsWith("/clone-empty")) {
          posts.push(incoming.url);
          if (dropNext) { dropNext = false; outgoing.destroy(); return; }
          if (malformNext) {
            malformNext = false;
            try { const payload = JSON.parse(Buffer.concat(body).toString("utf8")); payload.room.roomId = "foreign-room"; body.splice(0, body.length, Buffer.from(JSON.stringify(payload))); } catch {}
          }
          if (downgradeNext) {
            downgradeNext = false;
            store.addWorkspaceMember(workspace.workspaceId, workspaceOwner, actor, WorkspaceRole.VIEWER);
          }
        }
        outgoing.writeHead(response.statusCode ?? 500, response.headers); outgoing.end(Buffer.concat(body));
      });
    });
    incoming.on("data", chunk => chunks.push(Buffer.from(chunk)));
    incoming.on("end", () => target.end(Buffer.concat(chunks)));
    target.on("error", () => outgoing.destroy());
  });
  const proxyBase = await listen(proxy);
  try {
    const client = new LocalRoomClient({ baseUrl: proxyBase, auth: { mode: "bearer", token } });
    const first = await client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "SDK blank clone");
    assert.equal(first.status, "verified");
    if (first.status !== "verified") throw new Error("clone should verify by exact readback");
    assert.match(first.operationId, /^room_[a-f0-9]{32}$/);
    assert.equal(first.room.roomId, first.operationId);
    assert.equal(first.room.workspaceId, workspace.workspaceId);
    assert.equal(first.room.ownerUserId, actor);
    assert.equal(first.room.name, "SDK blank clone");
    assert.equal(first.room.templateId, "research@1");
    assert.equal(store.listRoomSessions(first.room.roomId, actor).length, 0);
    assert.deepEqual(store.listRoomRepositories(first.room.roomId, actor), []);
    assert.equal(store.getRoomProfile(first.room.roomId, actor).description, "");
    assert.doesNotMatch(JSON.stringify(first), /PRIVATE_CLONE|private-sdk-fixture/);
    assert.equal(posts.length, 1, "ambiguous POST is never automatically retried");

    const supplied = "room_" + "a".repeat(32);
    malformNext = true;
    const second = await client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Second blank", { operationId: supplied });
    assert.equal(second.status, "verified");
    assert.equal(second.operationId, supplied);
    assert.equal(posts.length, 2);
    // Reusing an existing ID/identical name is not a newly verified clone.
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Second blank", { operationId: supplied }), { code: "http", status: 409 });
    assert.equal(posts.length, 2, "existing operation ID never sends another POST");
    const unrelatedId = "room_" + "b".repeat(32);
    store.createRoom(workspace.workspaceId, actor, "Matching pre-existing room", { roomId: unrelatedId, templateId: "research@1" });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Matching pre-existing room", { operationId: unrelatedId }), { code: "http", status: 409 });
    assert.equal(posts.length, 2);
    const otherWorkspace = store.createWorkspace("Unrelated workspace", actor);
    const globallyTaken = "room_" + "c".repeat(32);
    store.createRoom(otherWorkspace.workspaceId, actor, "Other workspace room", { roomId: globallyTaken, templateId: "research@1" });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Other workspace room", { operationId: globallyTaken }), { code: "http", status: 409 });
    assert.equal(posts.length, 3, "global ID conflict is explicit refusal, not success");
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, "room_wrong_scope", "Wrong source"), { code: "http", status: 403 });
    await assert.rejects(client.cloneEmptyRoom("workspace_wrong_scope", source.roomId, "Wrong workspace"), { code: "http", status: 404 });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Invalid ID", { operationId: "room_BAD" }), { code: "input" });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "\n"), { code: "input" });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Bad\u202ename"), { code: "input" });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, token), { code: "input" });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Invalid options", { operationId: supplied, extra: true } as {operationId:string}), { code: "input" });
    await assert.rejects(client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Null ID", { operationId: null } as unknown as {operationId:string}), { code: "input" });
    assert.equal(posts.length, 3);
    downgradeNext = true;
    const downgraded = await client.cloneEmptyRoom(workspace.workspaceId, source.roomId, "Downgraded result");
    assert.equal(downgraded.status, "unverified", "workspace downgrade cannot be converted into success");
    assert.equal(posts.length, 4);
  } finally {
    await close(proxy); await mcpManager.stopAll(); await close(upstream);
  }
});
