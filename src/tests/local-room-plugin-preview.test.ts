import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { LocalRoomClient } from "../sdk/local-room-client.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test listener did not bind.");
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test("selected plugin manifest preview is bounded, authorized, hash-bound, and read-only", async () => {
  process.env.NODE_ENV = "test";
  const { app, store } = await import("../server.js");
  const server = createServer(app);
  const baseUrl = await listen(server);
  try {
    const ownerId = "preview-owner";
    const editorId = "preview-editor";
    const editorViewerId = "preview-editor-viewer";
    const viewerId = "preview-viewer";
    const viewerEditorId = "preview-viewer-editor";
    const outsiderId = "preview-outsider";
    const workspace = store.createWorkspace("Preview fixture", ownerId);
    const room = store.createRoom(workspace.workspaceId, ownerId, "Preview room");
    store.addWorkspaceMember(workspace.workspaceId, ownerId, editorId, WorkspaceRole.EDITOR);
    store.addWorkspaceMember(workspace.workspaceId, ownerId, editorViewerId, WorkspaceRole.EDITOR);
    store.addWorkspaceMember(workspace.workspaceId, ownerId, viewerId, WorkspaceRole.VIEWER);
    store.addWorkspaceMember(workspace.workspaceId, ownerId, viewerEditorId, WorkspaceRole.VIEWER);
    store.addRoomMember(room.roomId, ownerId, editorId, RoomRole.EDITOR);
    store.addRoomMember(room.roomId, ownerId, editorViewerId, RoomRole.VIEWER);
    store.addRoomMember(room.roomId, ownerId, viewerId, RoomRole.VIEWER);
    store.addRoomMember(room.roomId, ownerId, viewerEditorId, RoomRole.EDITOR);
    const client = (actorId: string) => new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId } });
    const manifestBytes = Buffer.from(JSON.stringify({
      format: "uap-plugin-descriptor", schemaVersion: 1,
      descriptor: { pluginId: "video-editor", tools: [{ toolId: "read", capabilities: ["media.read"] }], resources: ["editing-brief"] },
    }), "utf8");
    const hash = createHash("sha256").update(manifestBytes).digest("hex");
    const beforeRooms = store.listRooms(workspace.workspaceId, ownerId);
    const beforeSessions = store.listRoomSessions(room.roomId, ownerId);

    const preview = await client(ownerId).previewPluginManifest(room.roomId, "video-editor", manifestBytes);
    assert.equal(preview.roomId, room.roomId);
    assert.equal(preview.manifest.manifestSha256, hash);
    assert.equal(preview.manifest.manifestSizeBytes, manifestBytes.byteLength);
    assert.equal(preview.manifest.source, "explicit-host-provided-manifest");
    assert.equal(preview.recommendations.source, "host-declared-plugin-metadata");
    assert.equal(preview.recommendations.recommendations[0]?.templateVersionId, "video-editing@1");
    assert.equal(preview.manifest.verified, false);
    assert.equal(preview.recommendations.permissionsGranted, false);
    assert.equal(preview.recommendations.resourcesBound, false);
    assert.equal(preview.recommendations.toolsExecuted, false);
    assert.deepEqual(await client(editorId).previewPluginManifest(room.roomId, "video-editor", manifestBytes), preview);
    await assert.rejects(client(viewerId).previewPluginManifest(room.roomId, "video-editor", manifestBytes), { code: "http", status: 403 });
    await assert.rejects(client(editorViewerId).previewPluginManifest(room.roomId, "video-editor", manifestBytes), { code: "http", status: 403 });
    await assert.rejects(client(viewerEditorId).previewPluginManifest(room.roomId, "video-editor", manifestBytes), { code: "http", status: 403 });
    await assert.rejects(client(outsiderId).previewPluginManifest(room.roomId, "video-editor", manifestBytes), { code: "http", status: 403 });
    await assert.rejects(client(ownerId).previewPluginManifest(room.roomId, "other-plugin", manifestBytes), { code: "input" });
    await assert.rejects(client(ownerId).previewPluginManifest(room.roomId, "video-editor", Buffer.alloc(192 * 1024)), { code: "input" });

    const request = async (body: unknown) => fetch(`${baseUrl}/api/rooms/${room.roomId}/plugin-manifest-preview`, {
      method: "POST", headers: { "content-type": "application/json", "x-actor-user-id": ownerId }, body: JSON.stringify(body),
    });
    const validWire = { pluginId: "video-editor", manifestBase64url: manifestBytes.toString("base64url") };
    const duplicate = Buffer.from('{"format":"uap-plugin-descriptor","schemaVersion":1,"schemaVersion":1,"descriptor":{"pluginId":"video-editor","tools":[],"resources":[]}}').toString("base64url");
    const duplicateResponse = await request({ ...validWire, manifestBase64url: duplicate });
    assert.equal(duplicateResponse.status, 400);
    const malformedResponse = await request({ ...validWire, unexpected: true });
    assert.equal(malformedResponse.status, 400);
    const noncanonicalResponse = await request({ ...validWire, manifestBase64url: `${validWire.manifestBase64url}=` });
    assert.equal(noncanonicalResponse.status, 400);
    const secret = "/private/fixture/credential-path";
    const secretResponse = await request({ ...validWire, manifestBase64url: Buffer.from(secret).toString("base64url") });
    assert.equal(secretResponse.status, 400);
    assert.equal((await secretResponse.text()).includes(secret), false);

    const malformedServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...preview, manifest: { ...preview.manifest, manifestSha256: "0".repeat(64) } }));
    });
    const malformedBaseUrl = await listen(malformedServer);
    try {
      await assert.rejects(
        new LocalRoomClient({ baseUrl: malformedBaseUrl, auth: { mode: "development", actorId: ownerId } })
          .previewPluginManifest(room.roomId, "video-editor", manifestBytes),
        { code: "response" },
      );
      const tamperedDescriptor = {
        ...preview,
        manifest: {
          ...preview.manifest,
          descriptor: { ...preview.manifest.descriptor, tools: [{ toolId: "read", capabilities: ["media.write"] }] },
        },
      };
      const wrongEvidence = {
        ...preview,
        recommendations: {
          ...preview.recommendations,
          candidates: preview.recommendations.candidates.map((candidate) => ({
            ...candidate, pluginId: "foreign-plugin", evidenceToolId: "plugin.foreign-plugin.read",
          })),
        },
      };
      for (const tampered of [tamperedDescriptor, wrongEvidence]) {
        const tamperedServer = createServer((_req, res) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(tampered));
        });
        const tamperedBaseUrl = await listen(tamperedServer);
        try {
          await assert.rejects(
            new LocalRoomClient({ baseUrl: tamperedBaseUrl, auth: { mode: "development", actorId: ownerId } })
              .previewPluginManifest(room.roomId, "video-editor", manifestBytes),
            { code: "response" },
          );
        } finally {
          await close(tamperedServer);
        }
      }
    } finally {
      await close(malformedServer);
    }
    let rejectedInputRequests = 0;
    const inputServer = createServer((_req, res) => {
      rejectedInputRequests++;
      res.writeHead(500).end();
    });
    const inputBaseUrl = await listen(inputServer);
    try {
      const inputClient = new LocalRoomClient({ baseUrl: inputBaseUrl, auth: { mode: "development", actorId: ownerId } });
      let proxyTraps = 0;
      const proxied = new Proxy(manifestBytes, { get() { proxyTraps++; throw new Error("trap should not run"); } });
      await assert.rejects(inputClient.previewPluginManifest(room.roomId, "video-editor", proxied), { code: "input" });
      const shared = new Uint8Array(new SharedArrayBuffer(manifestBytes.byteLength));
      await assert.rejects(inputClient.previewPluginManifest(room.roomId, "video-editor", shared), { code: "input" });
      class SubclassManifest extends Uint8Array {}
      await assert.rejects(inputClient.previewPluginManifest(room.roomId, "video-editor", new SubclassManifest(manifestBytes)), { code: "input" });
      assert.equal(proxyTraps, 0);
      assert.equal(rejectedInputRequests, 0);
    } finally {
      await close(inputServer);
    }
    assert.deepEqual(store.listRooms(workspace.workspaceId, ownerId), beforeRooms);
    assert.deepEqual(store.listRoomSessions(room.roomId, ownerId), beforeSessions);
  } finally {
    await close(server);
  }
});
