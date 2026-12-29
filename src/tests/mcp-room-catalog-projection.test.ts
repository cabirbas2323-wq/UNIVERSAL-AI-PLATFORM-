import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { RoomRole, WorkspaceRole } from "../platform/models.js";

test("direct MCP catalog projections never expose process configuration or raw tool metadata; async membership checked again",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"uap-direct-mcp-catalog-"));
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
  process.env.UAP_WORKSPACE_ROOT=dir;
  const {app,store,mcpManager,acpManager,policy}=await import("../server.js");
  const listener=app.listen(0,"127.0.0.1");await once(listener,"listening");
  const address=listener.address();
  assert.ok(address&&typeof address!=="string");
  const base="http://127.0.0.1:"+address.port;
  const owner="projection_owner",viewer="projection_viewer",outsider="projection_outsider";
  const workspace=store.createWorkspace("Projection fixture",owner);
  const room=store.createRoom(workspace.workspaceId,owner,"Fixture");
  const other=store.createRoom(workspace.workspaceId,owner,"Other fixture");
  store.addWorkspaceMember(workspace.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
  store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
  const call=t.mock.method(mcpManager,"callTool");
  const req=async(actor:string,path:string,status=200)=>{
    const response=await fetch(base+path,{headers:{"x-actor-user-id":actor},signal:AbortSignal.timeout(10000)});
    assert.equal(response.status,status);
    assert.equal(response.headers.get("cache-control"),"no-store");
    const data=await response.json();
    assert.doesNotMatch(JSON.stringify(data),/inputSchema|description|command|args|workingDirectory|envKeys|serverInfo|fake-mcp-server\.mjs|PRIVATE_CATALOG_ERROR/);
    return data;
  };
  try{
    const fixture=fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs",import.meta.url));
    const registered=await mcpManager.registerServer(room.roomId,owner,{
      name:"Fixture MCP",command:process.execPath,args:[fixture],envKeys:[],
    });
    const roomPath="/api/rooms/"+room.roomId+"/mcp";
    const list=roomPath+"/catalog";
    const tools=roomPath+"/servers/"+registered.serverId+"/catalog";
    const expectedServers=[{serverId:registered.serverId,name:"Fixture MCP"}];
    for(const [actor,role] of [[owner,"owner"],[viewer,"viewer"]]){
      assert.deepEqual(await req(actor,list),{roomId:room.roomId,role,servers:expectedServers});
      const catalog=await req(actor,tools);
      assert.deepEqual(catalog,{roomId:room.roomId,serverId:registered.serverId,role,
        catalogRevision:catalog.catalogRevision,toolNames:["echo","fail","add-tool"],executionRequiresGrant:true});
      assert.ok(Number.isSafeInteger(catalog.catalogRevision)&&catalog.catalogRevision>=0);
    }
    await req(outsider,list,403);await req(outsider,tools,403);
    await req(owner,"/api/rooms/"+other.roomId+"/mcp/servers/"+registered.serverId+"/catalog",404);
    const actual=mcpManager.readCatalog.bind(mcpManager);
    let entered!:()=>void,release!:()=>void;
    const entering=new Promise<void>(resolve=>{entered=resolve;});
    const ending=new Promise<void>(resolve=>{release=resolve;});
    const gate=t.mock.method(mcpManager,"readCatalog",async(...args:Parameters<typeof actual>)=>{
      const catalog=await actual(...args);
      if(args[2]===viewer){entered();await ending;}
      return catalog;
    });
    const awaiting=req(viewer,tools,403);
    try{
      await entering;store.removeRoomMember(room.roomId,owner,viewer);
    }finally{release();}
    await awaiting;gate.mock.restore();
    const broken=t.mock.method(mcpManager,"readCatalog",async()=>{throw Error("PRIVATE_CATALOG_ERROR");});
    await req(owner,tools,502);broken.mock.restore();
    assert.equal(call.mock.callCount(),0);
    assert.deepEqual(policy.listActionPermissionGrants(room.roomId,owner),[]);
  }finally{
    await Promise.allSettled([mcpManager.stopAll(),acpManager.stopAll()]);
    listener.closeAllConnections();await new Promise<void>(resolve=>listener.close(()=>resolve()));
    rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
