import assert from "node:assert/strict";
import { after, test } from "node:test";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { registerMcpRoomRecommendationApi } from "../platform/mcp-room-api.js";
import { PlatformError, RoomRole, WorkspaceRole } from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { ActionPolicy } from "../platform/security.js";
import { McpPlatformManager } from "../adapters/mcp-stdio.js";

const dir=mkdtempSync(join(tmpdir(),"uap-mcp-room-api-"));
const store=new InMemoryPlatformStore(), policy=new ActionPolicy(store);
const workspace=store.createWorkspace("MCP recommendation test","alice");
const room=store.createRoom(workspace.workspaceId,"alice","Catalog");
const otherRoom=store.createRoom(workspace.workspaceId,"alice","Other");
store.addWorkspaceMember(workspace.workspaceId,"alice","bob",WorkspaceRole.VIEWER);
store.addRoomMember(room.roomId,"alice","bob",RoomRole.VIEWER);
const manager=new McpPlatformManager(store,{workspaceRoot:join(dir,"workspaces")});
const fixture=fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs",import.meta.url));
const registered=await manager.registerServer(room.roomId,"alice",{
  name:"fixture",command:process.execPath,args:[fixture],
});
let listCalls=0, forbiddenToolCalls=0;
const actualCall = manager.callTool.bind(manager);
manager.callTool=async () => { forbiddenToolCalls++; throw new Error("test forbids tool execution"); };
const app=express();
app.use(express.json({limit:"256kb"}));
registerMcpRoomRecommendationApi(app,{
  actorFrom:(req:Request) => {
    const actor=req.header("x-actor-user-id");
    if(!actor)throw new PlatformError("identity required",401);
    return actor;
  },
  requireRoomRole:(roomId,actor,roles)=>store.requireRoomRole(roomId,actor,roles),
  readCatalog:async (roomId,serverId,actor)=>{
    listCalls++;
    // Normal production wiring delegates exactly to the checked manager.
    if(serverId==="secret-error-fixture")throw new PlatformError("raw plugin secret TOKEN-123",503);
    if(serverId==="redaction-fixture")return {catalogRevision:2,tools:[
      {name:"render_video",description:"raw description TOKEN-DESC",inputSchema:{secret:"TOKEN-SCHEMA"}},
      {name:"unclassified-TOKEN-NAME",description:"TOKEN-UNKNOWN",inputSchema:{}},
    ]};
    return manager.readCatalog(roomId,serverId,actor);
  },
});
app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{
  res.status(error instanceof PlatformError ? error.statusCode : error instanceof SyntaxError ? 400 : 500)
    .json({error:error instanceof Error?error.message:"unknown"});
});
const server=app.listen(0,"127.0.0.1");
await new Promise<void>((resolve,reject)=>{
  server.once("listening",resolve);server.once("error",reject);
});
const address=server.address();
if(!address || typeof address==="string")throw new Error("listener failed");
const base=`http://127.0.0.1:${address.port}`;
const endpoint=(r=room.roomId,s=registered.serverId)=>base+"/api/rooms/"+r+"/mcp/servers/"+s+"/room-template-recommendations";
function post(actor:string|undefined,body:unknown,url=endpoint()){
  return fetch(url,{method:"POST",headers:{"content-type":"application/json",
    ...(actor?{"x-actor-user-id":actor}:{})},body:JSON.stringify(body)});
}
after(async()=>{
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  await manager.stopAll();
  rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
});

test("registration requires all authentication/lookup dependencies",()=>{
  assert.throws(()=>registerMcpRoomRecommendationApi(express(),{} as never),TypeError);
});

test("anonymous and outsider denied without lookup; same-room server lookup enforced",async()=>{
  const n=listCalls;
  assert.equal((await post(undefined,{})).status,401);
  assert.equal((await post("uninvited",{})).status,403);
  assert.equal(listCalls,n);
  assert.equal((await post("alice",{},endpoint(otherRoom.roomId))).status,404);
  assert.equal((await post("alice",{},endpoint(room.roomId,"not-registered"))).status,404);
});

test("malformed body and caller-forged catalogs rejected before lookup",async()=>{
  const n=listCalls;
  const invalid:unknown[]=[
    null,[],{tools:[{name:"render_video",inputSchema:{}}]},
    {serverId:"spoof"},{actor:"alice"},{permissionsGranted:true},
    {declarations:[{toolName:"echo",capabilities:["run any command"]}]},
    {declarations:[{toolName:"echo",capabilities:["video.edit"]},{toolName:"echo",capabilities:["video.render"]}]},
    {resources:Array(65).fill("media-files")},
    {declarations:Array(201).fill({toolName:"echo",capabilities:[]})},
    {resources:null}, {rulesetVersion:null}, {rulesetVersion:"2"}, {rulesetVersion:3},
  ];
  for(const body of invalid)assert.equal((await post("alice",body)).status,400,JSON.stringify(body));
  assert.equal(listCalls,n);
  // A well-formed declaration for a non-advertised tool is rejected after lookup.
  assert.equal((await post("alice",{declarations:[{toolName:"not-advertised",capabilities:["video.edit"]}]})).status,400);
});

test("authorized owner's and viewer's fake MCP recommendations remain unverified and read-only",async()=>{
  const priorRooms=store.listRooms(workspace.workspaceId,"alice");
  const priorSessions=store.listRoomSessions(room.roomId,"alice");
  const priorGrants=policy.listActionPermissionGrants(room.roomId,"alice");
  const priorServers=manager.listServers(room.roomId,"alice");
  const body={declarations:[{toolName:"echo",capabilities:["document.read","other.custom"]}],resources:["research-question"]};
  for(const actor of ["alice","bob"]) for (const version of [1,2] as const){
    const response=await post(actor,version===1?body:{...body,rulesetVersion:version});
    assert.equal(response.status,200);
    assert.equal(response.headers.get("cache-control"),"no-store");
    const result=await response.json() as {
      source:string; rulesetVersion:1|2; verified:boolean; candidates:Array<{toolId:string;capability:string;source:string;verified:boolean}>;
      unknownDeclaredCapabilities:string[]; unclassifiedToolCount:number;
      recommendations:Array<{templateVersionId:string;missingDeclaredResources:string[]}>;
      toolsExecuted:boolean;permissionsGranted:boolean;roomsCreated:boolean;resourcesBound:boolean;agentSessionsCreated:boolean;
    };
    assert.equal(result.source,"mcp-tools-list-metadata");
    assert.equal(result.rulesetVersion,version);
    assert.equal(result.verified,false);
    assert.ok(result.candidates.every(candidate=>candidate.source==="caller-declaration" && candidate.verified===false &&
      /^mcp\.[0-9a-f]{64}$/.test(candidate.toolId) && !("toolName" in candidate)));
    assert.equal(result.unclassifiedToolCount,2);
    assert.deepEqual(result.unknownDeclaredCapabilities,["other.custom"]);
    assert.ok(result.recommendations.some(item=>item.templateVersionId==="research@1" &&
      item.missingDeclaredResources.length===0));
    assert.deepEqual([result.toolsExecuted,result.permissionsGranted,result.roomsCreated,
      result.resourcesBound,result.agentSessionsCreated],[false,false,false,false,false]);
  }
  assert.deepEqual(store.listRooms(workspace.workspaceId,"alice"),priorRooms);
  assert.deepEqual(store.listRoomSessions(room.roomId,"alice"),priorSessions);
  assert.deepEqual(policy.listActionPermissionGrants(room.roomId,"alice"),priorGrants);
  assert.deepEqual(manager.listServers(room.roomId,"alice"),priorServers);
  assert.equal(forbiddenToolCalls,0);
});

test("redact raw tool metadata/name and server error details",async()=>{
  const response=await post("alice",{},endpoint(room.roomId,"redaction-fixture"));
  assert.equal(response.status,200);
  const text=await response.text();
  assert.ok(!text.includes("TOKEN"));
  assert.ok(!text.includes("render_video"));
  assert.match(text,/exact-known-alias/);
  assert.match(text,/video\.render/);
  const error=await post("alice",{},endpoint(room.roomId,"secret-error-fixture"));
  assert.equal(error.status,503);
  assert.doesNotMatch(await error.text(),/TOKEN|raw plugin secret/);
});

test("membership is rechecked after asynchronous listTools",async()=>{
  let allowed=true;
  const secondary=express();
  secondary.use(express.json());
  registerMcpRoomRecommendationApi(secondary,{
    actorFrom:()=>"alice",
    requireRoomRole:()=>{
      if(!allowed)throw new PlatformError("membership revoked",403);
      return RoomRole.OWNER;
    },
    readCatalog:async()=>{allowed=false;return {tools:[{name:"render_video",inputSchema:{}}],catalogRevision:0};},
  });
  secondary.use((error:PlatformError,_req:Request,res:Response,_next:NextFunction)=>res.status(error.statusCode).json({error:error.message}));
  const listener=secondary.listen(0,"127.0.0.1");
  await new Promise<void>((resolve,reject)=>{
    listener.once("listening",resolve); listener.once("error",reject);
  });
  const addr=listener.address();
  try {
    if(!addr || typeof addr==="string")throw new Error("listener failed");
    const response=await fetch("http://127.0.0.1:"+addr.port+
      "/api/rooms/room/mcp/servers/server/room-template-recommendations",{method:"POST"});
    assert.equal(response.status,403);
  } finally {
    await new Promise<void>((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
  }
});

test("revision-bound recommendation rejects stale review after actual fixture catalog notification",async()=>{
  const fresh = await manager.registerServer(room.roomId,"alice",{name:"revision-fixture",command:process.execPath,args:[fixture]});
  const url=endpoint(room.roomId,fresh.serverId);
  try {
    const prior=await (await post("alice",{declarations:[{toolName:"echo",capabilities:["document.read"]}]},url)).json() as any;
    assert.equal(prior.catalogRevision,0);
    assert.equal(prior.permissionReview[0].effectHint,"read_like_unverified");
    assert.equal(prior.permissionReview[0].requiresSeparateAuthorization,true);
    assert.equal(prior.permissionReview[0].verified,false);
    const n=listCalls;
    for(const revision of [-1,1.1,"0",null,Number.MAX_SAFE_INTEGER+1]){
      assert.equal((await post("alice",{expectedCatalogRevision:revision},url)).status,400);
    }
    assert.equal(listCalls,n);
    // Explicit fixture-only mutation, not performed by the recommendation API.
    await actualCall(room.roomId,fresh.serverId,"add-tool",{},"alice",()=>undefined);
    const catalog=await manager.readCatalog(room.roomId,fresh.serverId,"alice");
    assert.ok(catalog.catalogRevision>prior.catalogRevision);
    const stale=await post("alice",{expectedCatalogRevision:prior.catalogRevision},url);
    assert.equal(stale.status,409);
    assert.doesNotMatch(await stale.text(),/toolId|permissionReview|new-tool/);
    const updated=await post("alice",{expectedCatalogRevision:catalog.catalogRevision,declarations:[{toolName:"new-tool",capabilities:["video.edit","media.read"]}]},url);
    assert.equal(updated.status,200);
    const plan=await updated.json() as any;
    assert.equal(plan.catalogRevision,catalog.catalogRevision);
    assert.deepEqual(plan.permissionReview.map((r:any)=>[r.effectHint,r.capabilities,r.requiresSeparateAuthorization,r.verified]),[
      ["possible_write_or_execution",["media.read","video.edit"],true,false],
    ]);
    assert.equal(forbiddenToolCalls,0);
    assert.doesNotMatch(JSON.stringify(plan),/new-tool/);
  } finally {await manager.removeServer(room.roomId,fresh.serverId,"alice");}
});
test("permission review uses unknown for mixed unrecognized hints and never grants tool access",async()=>{
  const before=policy.exportSnapshot();
  const result=await post("bob",{declarations:[{toolName:"echo",capabilities:["document.read","custom.unknown"]}]});
  assert.equal(result.status,200);
  const plan=await result.json() as any;
  assert.equal(plan.permissionReview.length,1);
  assert.deepEqual(plan.permissionReview[0].capabilities,["custom.unknown","document.read"]);
  assert.equal(plan.permissionReview[0].effectHint,"unknown");
  assert.equal(plan.permissionReview[0].requiresSeparateAuthorization,true);
  assert.equal(plan.permissionsGranted,false);
  assert.deepEqual(policy.exportSnapshot(),before);
  assert.equal(forbiddenToolCalls,0);
});
