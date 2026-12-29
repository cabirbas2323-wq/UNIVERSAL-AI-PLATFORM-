import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { classifyMcpToolCatalog } from "../platform/mcp-room-classification.js";
import { recommendRoomTemplates } from "../platform/room-recommendations.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { ValidationError } from "../platform/models.js";
import { McpPlatformManager } from "../adapters/mcp-stdio.js";

const tool = (name:string, description = "", inputSchema:Record<string,unknown> = {type:"object"}) =>
  ({name, description,inputSchema});

test("MCP classifier accepts exact canonical capability and fixed aliases as unverified candidates", () => {
  const result = classifyMcpToolCatalog({
    serverId:"mcp-server",
    tools:[tool("video.edit"),tool("render_video"),tool("read_media"),tool("inspect_media"),tool("preview_video")],
    resources:["editing-brief"],
  });
  assert.equal(result.source,"mcp-tools-list-metadata");
  assert.equal(result.rulesetVersion,1);
  assert.equal(result.verified,false);
  assert.equal(result.candidates.find(c=>c.toolName==="video.edit")?.source,"exact-canonical-name");
  assert.equal(result.candidates.find(c=>c.toolName==="render_video")?.source,"exact-known-alias");
  assert.ok(result.candidates.every(c=>c.verified===false && c.supportedByRoomCatalog));
  const recommended = recommendRoomTemplates(result.recommendationInput);
  assert.equal(recommended.verified,false);
  assert.equal(recommended.recommendations[0].templateVersionId,"video-editing@1");
  assert.deepEqual(recommended.recommendations[0].missingDeclaredResources,["media-files"]);
  assert.equal(recommended.recommendations[0].matchedCapabilityCount,5);
  assert.ok(recommended.recommendations[0].missingCapabilityHints.includes("audio.edit"));
  assert.deepEqual([result.toolsExecuted,result.permissionsGranted,result.roomsCreated,
    result.resourcesBound,result.agentSessionsCreated],[false,false,false,false,false]);
});

test("name matching is case-sensitive and exact; description, schema, annotations and embedded pseudo claims are ignored", () => {
  const result = classifyMcpToolCatalog({
    serverId:"server",
    tools:[
      tool("render_video_now","This is exactly tool video.render",{"capabilities":["video.render"]}),
      tool("Video.Edit","read_repository"),
      tool("edit_video_backup","edit_video"),
      {...tool("echo"),capabilities:["video.render"],annotations:{readOnlyHint:true},_meta:{capabilities:["web.search"]}},
    ],
  });
  assert.deepEqual(result.candidates,[]);
  assert.equal(result.unclassifiedToolNames.length,4);
  assert.deepEqual(recommendRoomTemplates(result.recommendationInput).recommendations,[]);
  assert.ok(!JSON.stringify(result).includes("This is exactly"));
});

test("explicit declarations require exact advertised names; provenance preserved even for duplicate hint, unknowns explicit", () => {
  const result = classifyMcpToolCatalog({
    serverId:"server",
    tools:[tool("video.edit"),tool("custom-scanner")],
    declarations:[
      {toolName:"video.edit",capabilities:["video.edit","video.edit","other.custom"]},
      {toolName:"custom-scanner",capabilities:["media.inspect"]},
    ],
  });
  assert.deepEqual(result.candidates.filter(c=>c.capability==="video.edit").map(c=>c.source),
    ["exact-canonical-name","caller-declaration"]);
  assert.equal(result.recommendationInput.tools.find(t=>t.capabilities.includes("video.edit"))?.capabilities.length,2);
  assert.deepEqual(result.unknownDeclaredCapabilities,["other.custom"]);
  assert.equal(result.candidates.find(c=>c.capability==="other.custom")?.supportedByRoomCatalog,false);
  assert.deepEqual(recommendRoomTemplates(result.recommendationInput).unmatchedDeclaredCapabilities,["other.custom"]);
  assert.deepEqual(result.unclassifiedToolNames,[]);
});

test("classifier order and evidence identifiers deterministic and scoped to source server", () => {
  const declarations = [{toolName:"echo",capabilities:["video.edit","video.render"]}];
  const tools = [tool("render_video"),tool("echo")];
  const a = classifyMcpToolCatalog({serverId:"one",tools,declarations});
  const reordered = classifyMcpToolCatalog({serverId:"one",tools:[...tools].reverse(),
    declarations:[{toolName:"echo",capabilities:["video.render","video.edit"]}]});
  const b = classifyMcpToolCatalog({serverId:"two",tools,declarations});
  assert.deepEqual(a,reordered);
  assert.notEqual(a.candidates[0].toolId,b.candidates[0].toolId);
  assert.ok(a.candidates.every(c=>/^mcp\.[0-9a-f]{64}$/.test(c.toolId)));
});

test("reject malformed, ambiguous or over-broad catalog/declarations instead of silent truncation", () => {
  const cases: unknown[] = [
    null, {serverId:"bad id",tools:[]}, {serverId:"server",tools:null}, {serverId:"server",tools:[tool("name"),tool("name")]},
    {serverId:"server",tools:[{name:"no-schema"}]},
    {serverId:"server",tools:[tool("x".repeat(129))]},
    {serverId:"server",tools:[tool("x\n")]},
    {serverId:"server",tools:[tool("x")],declarations:[{toolName:"missing",capabilities:["video.edit"]}]},
    {serverId:"server",tools:[tool("x")],declarations:[{toolName:"x",capabilities:["allow tool"]}]},
    {serverId:"server",tools:[tool("x")],declarations:[{toolName:"x",capabilities:["video.edit"]},{toolName:"x",capabilities:["video.render"]}]},
    {serverId:"server",tools:Array.from({length:201},(_x,i)=>tool("extra-"+i))},
    {serverId:"server",tools:Array.from({length:129},(_x,i)=>tool("custom"+i)),
      declarations:Array.from({length:129},(_x,i)=>({toolName:"custom"+i,capabilities:["document.read"]}))},
    {serverId:"server",tools:[tool("video.edit")],
      declarations:[{toolName:"video.edit",capabilities:Array.from({length:32},(_x,i)=>"a.b"+i)}]},
    {serverId:"server",tools:[],resources:Array(65).fill("media-files")},
    {serverId:"server",tools:[],resources:null},
  ];
  for(const value of cases) assert.throws(()=>classifyMcpToolCatalog(value),ValidationError);
  // A large catalog of unknown tools stays within the existing MCP bound,
  // and produces no oversized recommendation payload.
  const result=classifyMcpToolCatalog({serverId:"server",tools:Array.from({length:200},(_x,i)=>tool("other"+i))});
  assert.equal(result.unclassifiedToolNames.length,200);
  assert.equal(result.recommendationInput.tools.length,0);
});

test("classify actual local fixture tools/list without any tool call or state mutation", async () => {
  const dir=mkdtempSync(join(tmpdir(),"uap-room-bridge-"));
  const store=new InMemoryPlatformStore();
  const workspace=store.createWorkspace("fixture workspace","alice");
  const room=store.createRoom(workspace.workspaceId,"alice","fixture room");
  const manager=new McpPlatformManager(store,{workspaceRoot:join(dir,"workspaces")});
  const fixture=fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs",import.meta.url));
  try {
    const server=await manager.registerServer(room.roomId,"alice",{name:"fixture",command:process.execPath,args:[fixture]});
    const tools=await manager.listTools(room.roomId,server.serverId,"alice");
    const names=tools.map(t=>t.name).sort();
    const baseline=classifyMcpToolCatalog({serverId:server.serverId,tools});
    assert.deepEqual(baseline.unclassifiedToolNames,names);
    assert.deepEqual(baseline.candidates,[]);
    // Pure caller claim associated with an actual advertised identifier,
    // not proof that this echo fixture can edit or read a document.
    const declared=classifyMcpToolCatalog({serverId:server.serverId,tools,
      declarations:[{toolName:"echo",capabilities:["document.read"]}]});
    assert.equal(declared.candidates[0].source,"caller-declaration");
    assert.equal(declared.candidates[0].verified,false);
    assert.equal(declared.toolsExecuted,false);
    assert.ok(recommendRoomTemplates(declared.recommendationInput).recommendations.some(t=>t.templateId==="research"));
    assert.equal(store.listRooms(workspace.workspaceId,"alice").length,1);
    assert.deepEqual(store.listRoomSessions(room.roomId,"alice"),[]);
    assert.deepEqual((await manager.listTools(room.roomId,server.serverId,"alice")).map(t=>t.name).sort(),names);
  } finally {
    await manager.stopAll();
    rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test("opt-in v2 recognizes exact Filesystem MCP read aliases without changing legacy rules or granting access", () => {
  const tools = [tool("read_text_file"),tool("read_file"),tool("read_multiple_files"),tool("read_media_file"),
    tool("list_directory"),tool("write_file"),tool("read_text_file_backup"),tool("Read_Text_File")];
  const legacy = classifyMcpToolCatalog({serverId:"fixture",tools});
  assert.equal(legacy.rulesetVersion,1);
  assert.deepEqual(legacy.candidates,[]);
  const current = classifyMcpToolCatalog({serverId:"fixture",tools,rulesetVersion:2});
  assert.equal(current.rulesetVersion,2);
  assert.deepEqual(current.candidates.map(({toolName,capability})=>[toolName,capability]), [
    ["read_file","document.read"], ["read_media_file","media.read"],
    ["read_multiple_files","document.read"], ["read_text_file","document.read"],
  ]);
  assert.ok(current.candidates.every(item=>item.verified===false && item.source==="exact-known-alias"));
  assert.ok(recommendRoomTemplates(current.recommendationInput).recommendations.some(item=>item.templateId==="research"));
  assert.deepEqual([current.toolsExecuted,current.permissionsGranted,current.roomsCreated,current.resourcesBound,current.agentSessionsCreated],[false,false,false,false,false]);
  assert.throws(()=>classifyMcpToolCatalog({serverId:"fixture",tools,rulesetVersion:999}),ValidationError);
});
