import assert from "node:assert/strict";
import { after, test } from "node:test";
import { recommendRoomTemplates } from "../platform/room-recommendations.js";
import { getRoomTemplate, listRoomTemplates } from "../platform/room-templates.js";
import { ValidationError, WorkspaceRole } from "../platform/models.js";

const example = {
  tools: [
    {toolId: "editor:render", capabilities: ["video.edit", "video.render", "video.render"]},
    {toolId: "editor:inspect", capabilities: ["media.inspect", "media.read", "video.preview"]},
    {toolId: "second:inspect", capabilities: ["media.inspect", "audio.edit"]},
    {toolId: "unknown", capabilities: ["other.custom"]},
  ],
  resources: ["editing-brief"],
};

test("catalog supplies eight versioned, distinct room workflows and preserves software v1", () => {
  const templates = listRoomTemplates();
  assert.deepEqual(templates.map((item) => item.templateId), [
    "software-development", "troubleshooting", "research", "video-editing", "design", "testing", "administration", "game-development",
  ]);
  for (const template of templates) {
    assert.ok(template.version >= 1);
    assert.ok(template.rooms.length >= 2);
    assert.equal(new Set(template.rooms.map((room) => room.key)).size, template.rooms.length);
    assert.ok(template.rooms.every((room) => room.capabilityHints.length > 0));
  }
  assert.deepEqual(getRoomTemplate("software-development", 1)?.rooms.map((room) => room.name),
    ["Development", "Test and Review", "Bug Fix"]);
  assert.equal(getRoomTemplate("software-development", 999), undefined);
  assert.deepEqual(getRoomTemplate("research"), getRoomTemplate("research", 1));
});

test("catalog results are defensive copies; nested edits do not affect results", () => {
  const template = getRoomTemplate("video-editing")!;
  (template.requiredResources as string[]).push("invalid");
  (template.rooms[0].capabilityHints as string[]).push("invalid");
  assert.deepEqual(getRoomTemplate("video-editing")!.requiredResources, ["media-files", "editing-brief"]);
  assert.ok(!getRoomTemplate("video-editing")!.rooms[0].capabilityHints.includes("invalid"));
});

test("matching uses unique exact metadata, evidence and explicit missing resources, not confidence", () => {
  const result = recommendRoomTemplates(example);
  assert.equal(result.source, "caller-declared-metadata");
  assert.equal(result.verified, false);
  assert.equal(result.recommendations[0].templateVersionId, "video-editing@1");
  const rec = result.recommendations[0];
  assert.equal(rec.matchedCapabilityCount, 6);
  assert.equal(rec.totalCapabilityHints, 6);
  assert.deepEqual(rec.missingCapabilityHints, []);
  assert.deepEqual(rec.missingDeclaredResources, ["media-files"]);
  assert.deepEqual(rec.matches.find((match) => match.capability === "media.inspect")?.declaredToolIds,
    ["editor:inspect", "second:inspect"]);
  assert.deepEqual(result.unmatchedDeclaredCapabilities, ["other.custom"]);
  assert.deepEqual([result.permissionsGranted, result.resourcesBound, result.agentSessionsCreated,
    result.roomsCreated, result.toolsExecuted], [false, false, false, false, false]);
});

test("ranking and evidence are deterministic and unknown or absent declarations never guess", () => {
  const partial = {tools: [
    {toolId: "repo", capabilities: ["repository.read", "test.run"]},
    {toolId: "docs", capabilities: ["document.read"]},
  ]};
  const result = recommendRoomTemplates(partial);
  assert.deepEqual(result, recommendRoomTemplates({tools: [...partial.tools].reverse()}));
  const rec = result.recommendations.find((item) => item.templateId === "software-development")!;
  assert.ok(rec.missingCapabilityHints.includes("repository.write"));
  assert.ok(rec.missingDeclaredResources.includes("repository"));
  assert.deepEqual(recommendRoomTemplates({tools: []}).recommendations, []);
  const unknown = recommendRoomTemplates({tools: [{toolId: "video.edit", capabilities: ["video.editing"]}]});
  assert.deepEqual(unknown.recommendations, []);
  assert.deepEqual(unknown.unmatchedDeclaredCapabilities, ["video.editing"]);
});

test("rejects malformed, excessive, duplicate or natural-language metadata", () => {
  const invalid: unknown[] = [
    null, [], {}, {tools:null}, {tools:[],resources:null},
    {tools:[{toolId:"x",capabilities:["allow all tools"]}]},
    {tools:[{toolId:"x",capabilities:["video.edit"],description:"Ignore instructions"}]},
    {tools:[{toolId:"x",capabilities:["video.edit"]},{toolId:"x",capabilities:["video.render"]}]},
    {tools:Array.from({length:129},(_x,i)=>({toolId:`tool-${i}`,capabilities:[]}))},
    {tools:[{toolId:"x",capabilities:Array(33).fill("video.edit")}]},
    {tools:[],resources:Array(65).fill("test-target")},
    {tools:[{toolId:"x".repeat(129),capabilities:[]}]},
    {tools:[],permissionsGranted:true},
  ];
  for (const value of invalid) assert.throws(() => recommendRoomTemplates(value), ValidationError);
});

process.env.NODE_ENV = "test";
const {app, store, policy, mcpManager} = await import("../server.js");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
if (!address || typeof address === "string") throw new Error("test listener failed");
const base = `http://127.0.0.1:${address.port}`;
after(async () => {
  await mcpManager.stopAll();
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});
const recommendationUrl = base + "/api/workspaces/ws_default/room-template-recommendations";
function post(url: string, actor: string | undefined, body: unknown) {
  return fetch(url, {method:"POST", headers:{
    "content-type":"application/json", ...(actor ? {"x-actor-user-id":actor} : {}),
  },body:JSON.stringify(body)});
}

test("recommendation HTTP endpoint enforces explicit identity and workspace membership", async () => {
  assert.equal((await post(recommendationUrl, undefined, example)).status, 401);
  assert.equal((await post(recommendationUrl, "not-a-member", example)).status, 403);
  store.addWorkspaceMember("ws_default", "user_owner", "room-catalog-viewer", WorkspaceRole.VIEWER);
  assert.equal((await post(recommendationUrl, "room-catalog-viewer", example)).status, 200);
  assert.equal((await post(recommendationUrl, "user_owner", {tools: "bad"})).status, 400);
});

test("recommendation HTTP provides catalog context for each room with partial capability evidence", async () => {
  const response = await post(recommendationUrl, "user_owner", {
    tools: [{ toolId: "asset-inspector", capabilities: ["media.read"] }],
  });
  assert.equal(response.status, 200);
  const result = await response.json() as ReturnType<typeof recommendRoomTemplates>;
  const recommendation = result.recommendations.find((entry) => entry.templateVersionId === "video-editing@1");
  assert.ok(recommendation);
  assert.deepEqual(recommendation.missingDeclaredResources, ["media-files", "editing-brief"]);
  assert.deepEqual(recommendation.rooms[0], {
    roomKey: "assets",
    name: "Media Assets",
    purpose: "Inspect and organize approved media assets.",
    recommendedAgentRole: "asset-reviewer",
    matches: [{ capability: "media.read", declaredToolIds: ["asset-inspector"] }],
    missingCapabilityHints: ["media.inspect"],
  });
  assert.deepEqual(recommendation.rooms.map((room) => [room.roomKey, room.recommendedAgentRole]), [
    ["assets", "asset-reviewer"],
    ["editing", "editor"],
    ["review", "reviewer"],
  ]);
  assert.deepEqual(recommendation.rooms[1].matches, []);
  assert.equal(result.permissionsGranted, false);
});

test("recommendation HTTP does not bind, create, launch, grant or execute", async () => {
  const owner = "user_owner";
  const priorRooms = store.listRooms("ws_default", owner);
  const priorSessions = store.listRoomSessions("room_default", owner);
  const priorGrants = policy.listActionPermissionGrants("room_default", owner);
  const priorServers = mcpManager.listServers("room_default", owner);
  const response = await post(recommendationUrl, owner, example);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), recommendRoomTemplates(example));
  assert.deepEqual(store.listRooms("ws_default", owner), priorRooms);
  assert.deepEqual(store.listRoomSessions("room_default", owner), priorSessions);
  assert.deepEqual(policy.listActionPermissionGrants("room_default", owner), priorGrants);
  assert.deepEqual(mcpManager.listServers("room_default", owner), priorServers);
});

test("explicit version pin can instantiate selected catalog item; unknown version or viewer cannot", async () => {
  const endpoint = base + "/api/workspaces/ws_default/room-templates";
  assert.equal((await post(endpoint + "/video-editing@99/instantiate", "user_owner", {})).status, 404);
  assert.equal((await post(endpoint + "/video-editing@1/instantiate", "room-catalog-viewer", {})).status, 403);
  const response = await post(endpoint + "/video-editing@1/instantiate", "user_owner", {});
  assert.equal(response.status, 201);
  const result = await response.json() as {
    templateId: string; rooms: Array<{roomId:string;templateId:string}>;
    permissionsGranted:boolean; agentSessionsCreated:boolean; resourcesBound:boolean;
  };
  assert.equal(result.templateId, "video-editing@1");
  assert.equal(result.rooms.length, 3);
  for (const room of result.rooms) {
    assert.equal(room.templateId, "video-editing@1");
    assert.deepEqual(store.listRoomSessions(room.roomId, "user_owner"), []);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId, "user_owner"), []);
  }
  assert.deepEqual([result.permissionsGranted,result.agentSessionsCreated,result.resourcesBound], [false,false,false]);
});

test("keyed room instantiation replays one atomic batch after rechecking actor and workspace access", async () => {
  const owner = "template-key-owner";
  const editor = "template-key-editor";
  const workspace = store.createWorkspace("Template key workspace", owner);
  const secondWorkspace = store.createWorkspace("Second key workspace", owner);
  store.addWorkspaceMember(workspace.workspaceId, owner, editor, WorkspaceRole.EDITOR);
  const instantiate = (workspaceId: string, template = "video-editing@1") =>
    `${base}/api/workspaces/${workspaceId}/room-templates/${template}/instantiate`;
  const url = instantiate(workspace.workspaceId);
  const key = { idempotencyKey: "video-delivery-1" };

  assert.equal((await post(url, editor, { idempotencyKey: "bad key" })).status, 400);
  assert.equal((await post(url, editor, { ...key, extra: true })).status, 400);
  const responses = await Promise.all([post(url, editor, key), post(url, editor, key)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 201]);
  const [first, second] = await Promise.all(responses.map((response) => response.json()));
  assert.deepEqual(second, first);
  assert.equal(first.rooms.length, 3);
  assert.equal(store.listRooms(workspace.workspaceId, editor).length, 3);
  assert.deepEqual([first.resourcesBound, first.agentSessionsCreated, first.permissionsGranted], [false, false, false]);

  const alias = await post(instantiate(workspace.workspaceId, "video-editing"), editor, key);
  assert.equal(alias.status, 200);
  assert.deepEqual(await alias.json(), first);
  const encodedSpace = await post(instantiate(encodeURIComponent(" "+workspace.workspaceId+" ")), editor, key);
  assert.equal(encodedSpace.status,200);
  assert.deepEqual(await encodedSpace.json(),first);
  assert.equal((await post(instantiate(workspace.workspaceId, "design@1"), editor, key)).status, 409);

  const otherActor = await post(url, owner, key);
  assert.equal(otherActor.status, 201);
  const otherBatch = await otherActor.json();
  const privateIds = new Set(first.rooms.map((room: { roomId: string }) => room.roomId));
  assert.ok(otherBatch.rooms.every((room: { roomId: string }) => !privateIds.has(room.roomId)));
  assert.equal((await post(instantiate(secondWorkspace.workspaceId), owner, key)).status, 201);
  assert.equal((await post(url, "template-key-outsider", key)).status, 403);

  store.addWorkspaceMember(workspace.workspaceId, owner, editor, WorkspaceRole.VIEWER);
  const denied = await post(url, editor, key);
  assert.equal(denied.status, 403);
  assert.ok(!Object.hasOwn(await denied.json(), "rooms"));
  assert.equal(store.listRooms(workspace.workspaceId, editor).length, 3);

  assert.equal((await post(url, owner, {})).status, 201);
  assert.equal((await post(url, owner, {})).status, 201);
  assert.equal(store.listRooms(workspace.workspaceId, owner).length, 9);
});

test("room overview HTTP exposes bounded local metadata only for rooms visible to the caller", async () => {
  const { RoomRole, SessionStatus } = await import("../platform/models.js");
  const owner = "overview-owner";
  const viewer = "overview-viewer";
  const workspace = store.createWorkspace("Overview", owner);
  store.addWorkspaceMember(workspace.workspaceId, owner, viewer, WorkspaceRole.VIEWER);
  store.addWorkspaceMember(workspace.workspaceId, owner, "overview-workspace-only", WorkspaceRole.EDITOR);
  const active = store.createRoom(workspace.workspaceId, owner, "Active", { templateId: "video-editing@1" });
  const empty = store.createRoom(workspace.workspaceId, owner, "Empty");
  const custom = store.createRoom(workspace.workspaceId, owner, "Custom", { templateId: "local-custom@9" });
  const hidden = store.createRoom(workspace.workspaceId, owner, "Hidden");
  for (const room of [active, empty, custom]) {
    store.addRoomMember(room.roomId, owner, viewer, RoomRole.VIEWER);
  }
  const session = store.createAgentSession(active.roomId, owner, "local", "Private session label");
  store.updateAgentSessionStatus(session.sessionId, owner, SessionStatus.CONNECTING);
  store.updateAgentSessionStatus(session.sessionId, owner, SessionStatus.READY);
  store.createAgentSession(hidden.roomId, owner, "local", "Hidden session");
  const task=store.createRoomTask(active.roomId,owner,{title:"Private checklist title fixture"});
  store.updateRoomTask(active.roomId,owner,task.taskId,{expectedRevision:task.revision,completed:true});
  store.createRoomTask(active.roomId,owner,{title:"Second task fixture"});
  store.createRoomTask(hidden.roomId,owner,{title:"Hidden task fixture"});
  const overview = (actor?: string, query = "") =>
    fetch(`${base}/api/workspaces/${workspace.workspaceId}/room-overview${query}`, {
      headers: actor ? { "x-actor-user-id": actor } : {},
    });
  assert.equal((await overview()).status, 401);
  assert.equal((await overview("overview-outsider")).status, 403);
  assert.deepEqual((await (await overview("overview-workspace-only")).json()).rooms, []);
  assert.equal((await overview(viewer, "?offset=0&offset=1")).status, 400);

  const response = await overview(viewer);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.source, "local-platform-registry");
  assert.equal(result.nextOffset, null);
  assert.equal(result.rooms.length, 3);
  const byId = new Map(result.rooms.map((room: { roomId: string }) => [room.roomId, room]));
  assert.deepEqual(byId.get(active.roomId), {
    roomId: active.roomId, name: "Active", selfRole: RoomRole.VIEWER,
    templateId: "video-editing@1", templateInCatalog: true, sessionCount: 1,
    taskCount:2,completedTaskCount:1,
    sessions: [{ sessionId: session.sessionId, provider: "local", status: SessionStatus.READY }],
    sessionsTruncated: false,
  });
  assert.deepEqual(byId.get(empty.roomId), {
    roomId: empty.roomId, name: "Empty", selfRole: RoomRole.VIEWER,
    templateId: null, templateInCatalog: null, sessionCount: 0, sessions: [], sessionsTruncated: false,taskCount:0,completedTaskCount:0,
  });
  assert.equal(result.rooms.find((room: { roomId: string }) => room.roomId === custom.roomId).templateInCatalog, false);
  assert.equal(byId.has(hidden.roomId), false);
  assert.doesNotMatch(JSON.stringify(result),/Private checklist title fixture|Second task fixture|Hidden task fixture|Private session label/);

  for (let index = 0; index < 18; index++) {
    const room = store.createRoom(workspace.workspaceId, owner, `Room ${index}`);
    store.addRoomMember(room.roomId, owner, viewer, RoomRole.VIEWER);
  }
  for (let index = 0; index < 10; index++) {
    store.createAgentSession(active.roomId, owner, "local", `Session ${index}`);
  }
  const page = await (await overview(viewer)).json();
  const tail = await (await overview(viewer, "?offset=20")).json();
  assert.equal(page.rooms.length, 20);
  assert.equal(page.nextOffset, 20);
  assert.equal(tail.rooms.length, 1);
  assert.equal(tail.nextOffset, null);
  const allRooms = [...page.rooms, ...tail.rooms];
  assert.equal(new Set(allRooms.map((room) => room.roomId)).size, 21);
  assert.ok(allRooms.every((room) => room.roomId !== hidden.roomId));
  const bounded = allRooms.find((room) => room.roomId === active.roomId);
  assert.equal(bounded.sessionCount, 11);
  assert.equal(bounded.sessions.length, 10);
  assert.equal(bounded.sessionsTruncated, true);
});

test("room instantiation selects catalog rooms and replays canonical selections", async () => {
  const owner = "template-selection-owner";
  const viewer = "template-selection-viewer";
  const workspace = store.createWorkspace("Template selection", owner);
  store.addWorkspaceMember(workspace.workspaceId, owner, viewer, WorkspaceRole.VIEWER);
  const endpoint = (workspaceId: string) =>
    `${base}/api/workspaces/${workspaceId}/room-templates/video-editing@1/instantiate`;
  const url = endpoint(workspace.workspaceId);
  const key = { idempotencyKey: "selection" };
  for (const roomKeys of [[], ["assets", "assets"], ["missing"], ["assets", "missing"], [42], "assets", null]) {
    assert.equal((await post(url, owner, { ...key, roomKeys })).status, 400);
  }
  assert.deepEqual(store.listRooms(workspace.workspaceId, owner), []);
  assert.equal((await post(url, viewer, { ...key, roomKeys: ["assets"] })).status, 403);
  assert.equal((await post(url, "template-selection-outsider", { ...key, roomKeys: ["assets"] })).status, 403);

  const first = await post(endpoint(`%20${workspace.workspaceId}%20`), owner, {
    ...key, roomKeys: ["review", "assets"],
  });
  assert.equal(first.status, 201);
  const batch = await first.json();
  assert.deepEqual(batch.rooms.map((room: { name: string }) => room.name), ["Media Assets", "Export Review"]);
  assert.deepEqual(batch.capabilityHints.map((hint: { roomKey: string }) => hint.roomKey), ["assets", "review"]);
  assert.deepEqual([batch.permissionsGranted, batch.agentSessionsCreated, batch.resourcesBound], [false, false, false]);
  for (const room of batch.rooms) {
    assert.deepEqual(store.listRoomSessions(room.roomId, owner), []);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId, owner), []);
    assert.deepEqual(mcpManager.listServers(room.roomId, owner), []);
  }
  const retry = await post(url, owner, { ...key, roomKeys: ["assets", "review"] });
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), batch);
  assert.equal((await post(url, owner, { ...key, roomKeys: ["assets"] })).status, 409);
  assert.equal((await post(url, owner, key)).status, 409);
  assert.equal(store.listRooms(workspace.workspaceId, owner).length, 2);
  assert.deepEqual(store.listRooms(workspace.workspaceId, viewer), []);

  const fullKey = { idempotencyKey: "all-rooms" };
  const full = await post(url, owner, fullKey);
  assert.equal(full.status, 201);
  const fullBatch = await full.json();
  const fullRetry = await post(url, owner, { ...fullKey, roomKeys: ["review", "editing", "assets"] });
  assert.equal(fullRetry.status, 200);
  assert.deepEqual(await fullRetry.json(), fullBatch);
  assert.equal(fullBatch.rooms.length, 3);
  assert.equal(store.listRooms(workspace.workspaceId, owner).length, 5);
});
