import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AccessDeniedError, RoomRole, ValidationError, WorkspaceRole } from "../platform/models.js";
import { InMemoryPlatformStore } from "../platform/store.js";
import { McpPlatformManager } from "../adapters/mcp-stdio.js";

const fixturePath = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));

function createManager() {
  const directory = mkdtempSync(join(tmpdir(), "uap-mcp-"));
  const store = new InMemoryPlatformStore();
  const workspace = store.createWorkspace("MCP test workspace", "alice");
  const room = store.createRoom(workspace.workspaceId, "alice", "MCP test room");
  const manager = new McpPlatformManager(store, {
    workspaceRoot: join(directory, "workspaces"),
  });
  return { directory, store, workspace, room, manager };
}

test("MCP starts a local stdio server, negotiates, lists tools, calls tools and stops", async () => {
  const { directory, store, room, manager } = createManager();
  let serverId = "";
  try {
    const server = await manager.registerServer(room.roomId, "alice", {
      name: "Fake MCP",
      command: process.execPath,
      args: [fixturePath],
    });
    serverId = server.serverId;

    assert.equal(server.state, "connected");
    assert.equal(server.protocolVersion, "2025-11-25");
    assert.deepEqual(server.serverInfo, { name: "fake-mcp-server", version: "1.0.0" });
    assert.equal(server.toolCount, 3);

    const catalog = await manager.readCatalog(room.roomId, serverId, "alice");
    assert.deepEqual(catalog.tools.map((tool) => tool.name), ["echo", "fail", "add-tool"]);

    const echo = await manager.callTool(room.roomId, serverId, "echo", { text: "hello" }, "alice", () => undefined);
    assert.deepEqual(echo.content, [{ type: "text", text: "echo: hello" }]);

    await assert.rejects(
      manager.callTool(room.roomId, serverId, "echo", { text: "x".repeat(65 * 1024) }, "alice", () => undefined),
      ValidationError
    );

    const failed = await manager.callTool(room.roomId, serverId, "fail", {}, "alice", () => undefined);
    assert.equal(failed.isError, true);

    await manager.callTool(room.roomId, serverId, "add-tool", {}, "alice", () => undefined);
    const updated = await manager.readCatalog(room.roomId, serverId, "alice");
    assert.ok(updated.tools.some((tool) => tool.name === "new-tool"));
    assert.ok(updated.catalogRevision > catalog.catalogRevision);
    let dispatched = false;
    await assert.rejects(manager.callTool(room.roomId, serverId, "echo", {}, "alice", () => {
      dispatched = true;
      return undefined;
    }, catalog.catalogRevision), { statusCode: 409 });
    assert.equal(dispatched, false);
    await manager.callTool(room.roomId, serverId, "echo", {}, "alice", () => undefined, updated.catalogRevision);

    await manager.removeServer(room.roomId, serverId, "alice");
    assert.deepEqual(manager.listServers(room.roomId, "alice"), []);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("MCP registration is owner-only", async () => {
  const { directory, store, workspace, room, manager } = createManager();
  try {
    store.addWorkspaceMember(workspace.workspaceId, "alice", "bob", WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId, "alice", "bob", RoomRole.EDITOR);
    await assert.rejects(
      manager.registerServer(room.roomId, "bob", {
        name: "Not allowed",
        command: process.execPath,
        args: [fixturePath],
      }),
      AccessDeniedError
    );
    assert.deepEqual(manager.listServers(room.roomId, "alice"), []);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("MCP rejects unsafe working directories and invalid command arguments before spawning", async () => {
  const { directory, room, manager } = createManager();
  try {
    await assert.rejects(
      manager.registerServer(room.roomId, "alice", {
        name: "Traversal",
        command: process.execPath,
        args: [fixturePath],
        workingDirectory: "../outside",
      }),
      ValidationError
    );
    await assert.rejects(
      manager.registerServer(room.roomId, "alice", {
        name: "Shell attempt",
        command: process.execPath,
        args: "not-an-argument-array" as unknown as string[],
      }),
      ValidationError
    );
    assert.deepEqual(manager.listServers(room.roomId, "alice"), []);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("MCP environment passthrough exposes names but not secret values", async () => {
  const { directory, room, manager } = createManager();
  const previous = process.env.UAP_MCP_TEST_SECRET;
  process.env.UAP_MCP_TEST_SECRET = "not-for-api-output";
  try {
    const server = await manager.registerServer(room.roomId, "alice", {
      name: "Environment test",
      command: process.execPath,
      args: [fixturePath],
      envKeys: ["UAP_MCP_TEST_SECRET"],
    });
    assert.deepEqual(server.envKeys, ["UAP_MCP_TEST_SECRET"]);
    assert.equal(JSON.stringify(server).includes("not-for-api-output"), false);
  } finally {
    await manager.stopAll();
    if (previous === undefined) delete process.env.UAP_MCP_TEST_SECRET;
    else process.env.UAP_MCP_TEST_SECRET = previous;
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("MCP shutdown closes servers and rejects a registration racing with shutdown", async () => {
  const { directory, room, manager } = createManager();
  const input = { name: "Fake MCP", command: process.execPath, args: [fixturePath] };
  try {
    await manager.registerServer(room.roomId, "alice", input);
    const raced = manager.registerServer(room.roomId, "alice", input);
    const rejection = assert.rejects(raced, /shutting down/);
    await manager.stopAll();
    await rejection;
    assert.deepEqual(manager.listServers(room.roomId, "alice"), []);
    await assert.rejects(manager.registerServer(room.roomId, "alice", input), /shutting down/);
  } finally {
    await manager.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("malformed MCP RPC cannot crash host or sibling and does not expose provider error",async()=>{
 const {directory,room,manager}=createManager();const input={name:"fixture",command:process.execPath,args:[fixturePath]};
 try{const good=await manager.registerServer(room.roomId,"alice",input);
 for(const text of ["malformed-rpc-null","malformed-rpc-error","malformed-rpc-mixed"]){
 const bad=await manager.registerServer(room.roomId,"alice",input);
 await assert.rejects(manager.callTool(room.roomId,bad.serverId,"echo",{text},"alice",()=>undefined),e=>{assert.doesNotMatch(String(e),/private malformed error/);return true;});
 const reply=await manager.callTool(room.roomId,good.serverId,"echo",{text:"still alive"},"alice",()=>undefined);
 assert.deepEqual(reply.content,[{type:"text",text:"echo: still alive"}]);
 await manager.removeServer(room.roomId,bad.serverId,"alice");
 }
 }finally{await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("MCP catalog refresh discards snapshots invalidated during discovery", async () => {
  const {directory,room,manager}=createManager();
  try {
    const server=await manager.registerServer(room.roomId,"alice",{name:"fixture",command:process.execPath,args:[fixturePath]});
    await manager.callTool(room.roomId,server.serverId,"add-tool",{changeDuringCatalog:true},"alice",()=>undefined);
    const tools=await manager.listTools(room.roomId,server.serverId,"alice");
    assert.ok(tools.some(t=>t.name==="fresh-tool"));
    assert.ok(!tools.some(t=>t.name==="fail"));
    let dispatched=false;
    await assert.rejects(manager.callTool(room.roomId,server.serverId,"fail",{},"alice",()=>{dispatched=true;return undefined;}),/not found/);
    assert.equal(dispatched,false);
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("MCP rapidly invalidated catalogs fail closed instead of dispatching stale tools", async () => {
  const {directory,room,manager}=createManager();
  try {
    const server=await manager.registerServer(room.roomId,"alice",{name:"fixture",command:process.execPath,args:[fixturePath]});
    await manager.callTool(room.roomId,server.serverId,"add-tool",{churnCatalog:true},"alice",()=>undefined);
    await assert.rejects(manager.listTools(room.roomId,server.serverId,"alice"),/changing too quickly/);
    let dispatched=false;
    await assert.rejects(manager.callTool(room.roomId,server.serverId,"echo",{},"alice",()=>{dispatched=true;return undefined;}),/changing too quickly/);
    assert.equal(dispatched,false);
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("MCP rejects duplicate and ambiguous tool identifiers at registration", async () => {
  const {directory,room,manager}=createManager();
  try {
    for (const flag of ["--duplicate-tools","--ambiguous-tool"]) {
      await assert.rejects(manager.registerServer(room.roomId,"alice",{name:"bad fixture",command:process.execPath,args:[fixturePath,flag]}),/Could not connect/);
      assert.deepEqual(manager.listServers(room.roomId,"alice"),[]);
    }
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("MCP returned catalog cannot mutate the manager's private cached permissions surface", async () => {
  const {directory,room,manager}=createManager();
  try {
    const server=await manager.registerServer(room.roomId,"alice",{name:"fixture",command:process.execPath,args:[fixturePath]});
    const tools=await manager.listTools(room.roomId,server.serverId,"alice");
    tools[0].inputSchema.type="tampered";
    tools.splice(0,tools.length,{name:"invented-tool",inputSchema:{}});
    const fresh=await manager.listTools(room.roomId,server.serverId,"alice");
    assert.equal(fresh[0].name,"echo");
    assert.equal(fresh[0].inputSchema.type,"object");
    assert.ok(!fresh.some(t=>t.name==="invented-tool"));
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("MCP initial catalog observes change notifications before registration completes", async () => {
  const {directory,room,manager}=createManager();
  try {
    const server=await manager.registerServer(room.roomId,"alice",{name:"fixture",command:process.execPath,args:[fixturePath,"--initial-catalog-change"]});
    const tools=await manager.listTools(room.roomId,server.serverId,"alice");
    assert.ok(tools.some(t=>t.name==="fresh-tool"));
    assert.ok(!tools.some(t=>t.name==="fail"));
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("MCP removal during an in-flight catalog read prevents returning obsolete metadata", async () => {
  const {directory,room,manager}=createManager();
  try {
    const server=await manager.registerServer(room.roomId,"alice",{name:"fixture",command:process.execPath,args:[fixturePath]});
    await manager.callTool(room.roomId,server.serverId,"add-tool",{delayCatalog:true},"alice",()=>undefined);
    const read=manager.listTools(room.roomId,server.serverId,"alice");
    const rejected=assert.rejects(read);
    const start=join(server.workingDirectory,"catalog-refresh.started");
    const deadline=Date.now()+2000;
    while(!existsSync(start) && Date.now()<deadline) await new Promise(r=>setTimeout(r,10));
    assert.ok(existsSync(start));
    await manager.removeServer(room.roomId,server.serverId,"alice");
    await rejected;
    assert.deepEqual(manager.listServers(room.roomId,"alice"),[]);
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("MCP canonical room identifiers share one registration quota and one server listing", async () => {
  const { directory, room, manager } = createManager();
  const input = {name:"quota fixture", command:process.execPath, args:[fixturePath]};
  try {
    const ids=await Promise.all(Array.from({length:12},(_,i)=>manager.registerServer(" ".repeat(i%3)+room.roomId+" ".repeat(i%4), " alice ", input)));
    assert.ok(ids.every(server=>server.roomId===room.roomId));
    assert.equal(manager.listServers(room.roomId,"alice").length,12);
    assert.equal(manager.listServers(" "+room.roomId+" ","alice").length,12);
    await assert.rejects(manager.registerServer("  "+room.roomId+"  ","alice",input),{statusCode:429});
    const server=ids[0];
    const catalog=await manager.readCatalog(" "+room.roomId+" "," "+server.serverId+" "," alice ");
    assert.equal(catalog.tools.length,3);
    assert.deepEqual((await manager.callTool(" "+room.roomId+" "," "+server.serverId+" ","echo",{text:"canonical"}," alice ",()=>undefined)).content,
      [{type:"text",text:"echo: canonical"}]);
    await manager.removeServer(" "+room.roomId+" "," "+server.serverId+" "," alice ");
    assert.equal(manager.listServers(room.roomId,"alice").length,11);
    await manager.registerServer(room.roomId,"alice",input);
    assert.equal(manager.listServers(room.roomId,"alice").length,12);
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test("failed MCP startup keeps its reservation until its actual process closes", async () => {
  if(process.platform==="win32")return; // POSIX signal fixture; Windows tree termination path is separate.
  const {directory,room,manager}=createManager();
  try {
    const failed=manager.registerServer(room.roomId,"alice",{name:"slow failed fixture",command:process.execPath,args:[fixturePath,"--slow-failed-startup"]});
    const rejected=assert.rejects(failed,/Could not connect/);
    const deadline=Date.now()+1000;
    while(!manager.listServers(room.roomId,"alice").some(s=>s.state==="failed")&&Date.now()<deadline) await new Promise(r=>setTimeout(r,10));
    const retiring=manager.listServers(room.roomId,"alice");
    assert.equal(retiring.length,1);assert.equal(retiring[0].state,"failed");
    await rejected;
    assert.deepEqual(manager.listServers(room.roomId,"alice"),[]);
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});


test("MCP idle change notifications mark the catalog stale without unsolicited discovery", async () => {
  const {directory,room,manager}=createManager();
  try {
    const server=await manager.registerServer(room.roomId,"alice",{name:"lazy fixture",command:process.execPath,args:[fixturePath,"--count-catalog-reads"]});
    const count=()=>readFileSync(join(server.workingDirectory,"catalog-reads.log"),"utf8").trim().split("\n").length;
    assert.equal(count(),1);
    const initial=await manager.readCatalog(room.roomId,server.serverId,"alice");
    assert.equal(count(),1);
    await manager.callTool(room.roomId,server.serverId,"add-tool",{notifyBurst:true},"alice",()=>undefined);
    const stale=manager.listServers(room.roomId,"alice")[0];
    assert.equal(stale.catalogStale,true);
    assert.equal(stale.toolCount,3,"last observed, not fresh count");
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(count(),1,"idle burst never triggers unsolicited tools/list");
    const [fresh,second]=await Promise.all([
      manager.readCatalog(room.roomId,server.serverId,"alice"),
      manager.readCatalog(room.roomId,server.serverId,"alice"),
    ]);
    assert.deepEqual(fresh,second);
    assert.equal(count(),2,"concurrent authorized reads coalesce");
    assert.equal(fresh.tools.length,4);
    assert.ok(fresh.catalogRevision>initial.catalogRevision);
    assert.equal(manager.listServers(room.roomId,"alice")[0].catalogStale,undefined);
    let dispatched=false;
    await assert.rejects(manager.callTool(room.roomId,server.serverId,"echo",{},"alice",()=>{dispatched=true;return undefined;},initial.catalogRevision),{statusCode:409});
    assert.equal(dispatched,false);
  } finally {await manager.stopAll();rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});
