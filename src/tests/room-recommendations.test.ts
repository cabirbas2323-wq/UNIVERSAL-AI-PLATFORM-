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

test("catalog supplies seven versioned, distinct room workflows and preserves software v1", () => {
  const templates = listRoomTemplates();
  assert.deepEqual(templates.map((item) => item.templateId), [
    "software-development", "troubleshooting", "research", "video-editing", "design", "testing", "administration",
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
