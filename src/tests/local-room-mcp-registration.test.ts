import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { LocalRoomClient, type LocalMcpRegistrationInput } from "../sdk/index.js";
import { RoomRole, WorkspaceRole } from "../platform/models.js";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));

test("explicit MCP registration starts a fake local process only for the owner and returns a safe exact readback", async () => {
  process.env.NODE_ENV = "test";
  const {app, mcpManager, store, policy} = await import("../server.js");
  const host = createServer(app);
  const baseUrl = await listen(host);
  try {
    const owner = "mcp-registration-owner";
    const editor = "mcp-registration-editor";
    const workspace = store.createWorkspace("SDK registration", owner);
    const room = store.createRoom(workspace.workspaceId, owner, "One MCP fixture");
    store.addWorkspaceMember(workspace.workspaceId,owner,editor,WorkspaceRole.EDITOR);
    store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
    const sdk = (actorId:string) => new LocalRoomClient({baseUrl,auth:{mode:"development",actorId}});
    const input:LocalMcpRegistrationInput = {confirmLocalProcessStart:true,name:"SDK fixture",command:process.execPath,args:[fixture],envKeys:["UAP_FIXTURE_UNUSED"],workingDirectory:"sdk-registration-fixture"};
    const ownerClient = sdk(owner);
    assert.deepEqual(await ownerClient.listMcpServers(room.roomId),[]);
    await assert.rejects(sdk(editor).registerMcpServer(room.roomId,input),{code:"http",status:403});
    await assert.rejects(sdk("outsider").registerMcpServer(room.roomId,input),{code:"http",status:403});
    assert.equal(mcpManager.listServers(room.roomId,owner).length,0);
    const receipt = await ownerClient.registerMcpServer(room.roomId,input);
    assert.equal(receipt.status,"verified");
    assert.ok(receipt.serverId);
    assert.deepEqual(Object.keys(receipt).sort(),["roomId","serverId","status","toolCount"]);
    assert.equal(receipt.toolCount,3);
    assert.ok(!JSON.stringify(receipt).includes(fixture));
    const records = mcpManager.listServers(room.roomId,owner);
    assert.equal(records.length,1);
    assert.equal(records[0].serverId,receipt.serverId);
    assert.equal(records[0].state,"connected");
    assert.ok("workingDirectory" in records[0] && records[0].workingDirectory.endsWith("sdk-registration-fixture"));
    const safe = await ownerClient.listMcpServers(room.roomId);
    assert.equal(safe[0].serverId,receipt.serverId);
    assert.equal(policy.listActionPermissionGrants(room.roomId,owner).length,0);
    assert.equal((await ownerClient.readMcpCatalog(room.roomId,receipt.serverId)).executionRequiresGrant,true);
    await assert.rejects(ownerClient.stopMcpServer(room.roomId,receipt.serverId,false as true),{code:"input"});
    await assert.rejects(sdk(editor).stopMcpServer(room.roomId,receipt.serverId,true),{code:"http",status:403});
    assert.equal(mcpManager.listServers(room.roomId,owner).some(server=>server.serverId===receipt.serverId),true);
    assert.deepEqual(await ownerClient.stopMcpServer(room.roomId,receipt.serverId,true),{
      roomId:room.roomId,serverId:receipt.serverId,status:"verified",registrationRemoved:true,processStopped:true});
    assert.equal(mcpManager.listServers(room.roomId,owner).some(server=>server.serverId===receipt.serverId),false);
  } finally {
    await mcpManager.stopAll();
    await close(host);
  }
});

test("MCP registration requires exact new ID and independent owner record, rejects unsafe inputs and never retries unknown outcomes", async () => {
  const token = "B".repeat(43);
  const roomId = "room_fixture";
  const serverId = "mcp_" + "a".repeat(32);
  const input:LocalMcpRegistrationInput = {confirmLocalProcessStart:true,name:"Fixture",command:process.execPath,args:[fixture],envKeys:[]};
  const record = {serverId,roomId,name:input.name,state:"connected",protocolVersion:"2025-11-25",toolCount:3,
    createdAt:"2026-01-01T00:00:00.000Z",command:input.command,args:input.args,workingDirectory:join(process.cwd(),"mcp",roomId,serverId),envKeys:[],
    serverInfo:{name:"synthetic-private-name",version:"fixture"}};
  let before:unknown = {servers:[]};
  let after:unknown = {servers:[record]};
  let reply:unknown = {server:record};
  let postStatus = 201;
  let readStatus = 200;
  let rawReply:string|undefined;
  let calls:string[] = [];
  let requestBody:unknown;
  const host = createServer(async (req,res) => {
    calls.push(req.method ?? "");
    assert.equal(req.url,`/api/rooms/${roomId}/mcp/servers`);
    assert.equal(req.headers.authorization,`Bearer ${token}`);
    res.setHeader("content-type","application/json");
    if(req.method === "POST") {
      let body = "";
      for await(const chunk of req) body += chunk;
      requestBody = JSON.parse(body);
      res.statusCode = postStatus;
      res.end(rawReply ?? JSON.stringify(reply));
    } else {
      const first = calls.length === 1;
      res.statusCode = first ? 200 : readStatus;
      res.end(JSON.stringify(first ? before : after));
    }
  });
  const baseUrl = await listen(host);
  try {
    const client = new LocalRoomClient({baseUrl,auth:{mode:"bearer",token}});
    const register = () => client.registerMcpServer(roomId,input);
    const reset = () => {before={servers:[]};after={servers:[record]};reply={server:record};postStatus=201;readStatus=200;rawReply=undefined;calls=[]};
    const unknown = async(expectedCalls:string[]) => {
      assert.deepEqual(await register(),{roomId,status:"unknown",serverId:null,toolCount:null});
      assert.deepEqual(calls,expectedCalls);
    };
    assert.deepEqual(await register(),{roomId,status:"verified",serverId,toolCount:3});
    assert.deepEqual(calls,["GET","POST","GET"]);
    assert.deepEqual(requestBody,{name:input.name,command:input.command,args:input.args,envKeys:[]});

    for (const next of [
      {...input,confirmLocalProcessStart:false},{...input,command:"node"},{...input,command:join(process.cwd(),"..")+"/../node"},{...input,workingDirectory:"../escaped"},
      {...input,envKeys:["NODE_OPTIONS"]},{...input,envValues:{key:"secret"}},{...input,args:[token]},
      {...input,envKeys:["KEY","key"]},{...input,args:new Proxy([fixture],{})},
      Object.defineProperty({...input},"command",{get(){throw new Error("getter executed")}})
    ]) {
      reset();
      await assert.rejects(client.registerMcpServer(roomId,next as LocalMcpRegistrationInput),{code:"input"});
      assert.deepEqual(calls,[]);
    }
    reset(); before={servers:[record]}; await unknown(["GET","POST"]);
    for (const changed of [
      {...record,roomId:"other"},{...record,name:"other"},{...record,args:["different"]},
      {...record,serverId:"bad"},{...record,workingDirectory:process.cwd()},{...record,state:"failed"},{...record,catalogStale:true},
      {...record,serverInfo:{name:token,version:"1"}}
    ]) {
      reset(); reply={server:changed}; await unknown(["GET","POST"]);
    }
    reset(); rawReply=`{"server":${JSON.stringify(record)},"server":${JSON.stringify(record)}}`; await unknown(["GET","POST"]);
    reset(); rawReply="malformed"; await unknown(["GET","POST"]);
    reset(); postStatus=200; await unknown(["GET","POST"]);
    reset(); postStatus=503; reply={error:`sensitive ${fixture} ${token}`}; await unknown(["GET","POST"]);
    reset(); postStatus=403; reply={error:`sensitive ${fixture} ${token}`};
    await assert.rejects(register(),error=>{
      assert.equal((error as {status:number}).status,403);
      assert.ok(!String(error).includes(token));
      assert.ok(!String(error).includes(fixture));
      return true;
    });
    assert.deepEqual(calls,["GET","POST"]);
    for (const changed of [{...record,toolCount:2},{...record,workingDirectory:join(process.cwd(),"different")},{...record,serverInfo:{name:"changed",version:"1"}},{...record,state:"failed"},{...record,args:[]}]) {
      reset(); after={servers:[changed]}; await unknown(["GET","POST","GET"]);
    }
    reset(); after={servers:[]}; await unknown(["GET","POST","GET"]);
    reset(); readStatus=403; await unknown(["GET","POST","GET"]);
    reset(); before={servers:[{...record,roomId:"wrong"}]};
    await assert.rejects(register(),{code:"response"}); assert.deepEqual(calls,["GET"]);
  } finally {await close(host)}
});

test("typed MCP stop never retries malformed or ambiguous DELETE outcomes", async () => {
  const roomId="room_fixture",serverId="mcp_"+"a".repeat(32);
  const record={serverId,roomId,name:"safe",state:"connected",protocolVersion:"2025-11-25",toolCount:1,createdAt:"2026-01-01T00:00:00.000Z"};
  let calls:string[]=[];let deleteBody="{\"removed\":true}";let deleteStatus=200;let presentAfter=true;let nextRead: string | undefined;let initialRead: string | undefined;
  const host=createServer((req,res)=>{
    calls.push(req.method??"");res.setHeader("content-type","application/json");
    if(req.method==="GET") {
      res.statusCode=200;
      const first=calls.filter(method=>method==="GET").length===1;
      res.end((first?initialRead:nextRead) ?? JSON.stringify({servers:first?[record]:(presentAfter?[record]:[])}));
      return;
    }
    res.statusCode=deleteStatus;res.end(deleteBody);
  });
  const baseUrl=await listen(host);
  try {
    const client=new LocalRoomClient({baseUrl,auth:{mode:"bearer",token:"B".repeat(43)}});
    assert.deepEqual(await client.stopMcpServer(roomId,serverId,true),{
      roomId,serverId,status:"unknown",registrationRemoved:false,processStopped:null});
    assert.deepEqual(calls,["GET","DELETE","GET"]);
    calls=[];deleteBody="malformed";presentAfter=false;
    assert.deepEqual(await client.stopMcpServer(roomId,serverId,true),{
      roomId,serverId,status:"unknown",registrationRemoved:true,processStopped:null});
    assert.deepEqual(calls,["GET","DELETE","GET"]);
    calls=[];deleteStatus=403;deleteBody=JSON.stringify({error:"private detail"});
    await assert.rejects(client.stopMcpServer(roomId,serverId,true),{code:"http",status:403});
    assert.deepEqual(calls,["GET","DELETE"]);
    calls=[];deleteStatus=200;deleteBody=JSON.stringify({removed:true});
    nextRead='{"servers":['+JSON.stringify(record)+'],"servers":[]}';
    assert.deepEqual(await client.stopMcpServer(roomId,serverId,true),{
      roomId,serverId,status:"unknown",registrationRemoved:null,processStopped:null});
    assert.deepEqual(calls,["GET","DELETE","GET"]);
    calls=[];nextRead=undefined;initialRead=JSON.stringify({servers:[{...record,roomId:"wrong_room"}]});
    await assert.rejects(client.stopMcpServer(roomId,serverId,true),{code:"response"});
    assert.deepEqual(calls,["GET"]);
    calls=[];initialRead=JSON.stringify({servers:[record,record]});
    await assert.rejects(client.stopMcpServer(roomId,serverId,true),{code:"response"});
    assert.deepEqual(calls,["GET"]);
    calls=[];initialRead=undefined;
    await assert.rejects(client.stopMcpServer(roomId,undefined as unknown as string,true),{code:"input"});
    assert.deepEqual(calls,[]);
    calls=[];deleteStatus=503;
    assert.deepEqual(await client.stopMcpServer(roomId,serverId,true),{
      roomId,serverId,status:"unknown",registrationRemoved:true,processStopped:null});
    assert.deepEqual(calls,["GET","DELETE","GET"]);
  } finally {await close(host)}
});
