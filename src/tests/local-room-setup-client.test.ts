import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/index.js";
import { localBearerFingerprint } from "../platform/local-identity.js";
import { RoomRole, SessionStatus, ValidationError, WorkspaceRole } from "../platform/models.js";
import type { ProviderCommand } from "../adapters/acp.js";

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

test("workspace setup SDK uses actual bearer auth and starts only the explicitly selected configuration", async (t) => {
  const owner = "user_owner";
  const peer = "sdk_setup_peer";
  const ownerToken = randomBytes(32).toString("base64url");
  const peerToken = randomBytes(32).toString("base64url");
  const fixture = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
  const root = mkdtempSync(join(tmpdir(), "uap-setup-"));
  const prior = { ...process.env };
  process.env.NODE_ENV = "test";
  process.env.HOST = "127.0.0.1";
  process.env.UAP_WORKSPACE_ROOT = root;
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.UAP_LOCAL_AUTH_JSON = JSON.stringify([
    { actorId: owner, sha256: localBearerFingerprint(ownerToken) },
    { actorId: peer, sha256: localBearerFingerprint(peerToken) },
  ]);
  try {
    const { app, store, policy, acpManager } = await import("../server.js");
    const resolver = acpManager as unknown as { profileForProvider(provider: string): ProviderCommand };
    const providerRequests = t.mock.method(resolver, "profileForProvider", (provider: string): ProviderCommand => {
      if (provider !== "gemini") throw new ValidationError("Unexpected fixture provider.");
      return { providerId: "gemini", executable: process.execPath, args: [fixture], installHint: "fixture" };
    });
    const server = createServer(app);
    const baseUrl = await listen(server);
    try {
      const sdk = (token: string) => new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token } });
      const client = sdk(ownerToken);
      const viewer = sdk(peerToken);
      const context = await client.createWorkspace(" Review workshop ");
      assert.deepEqual(context, { workspaceId: context.workspaceId, name: "Review workshop", selfRole: "owner" });
      assert.ok((await client.listWorkspaces()).some((entry) => entry.workspaceId === context.workspaceId));
      assert.deepEqual(await viewer.listWorkspaces(), []);
      await assert.rejects(viewer.listRooms(context.workspaceId), { code: "http", status: 403 });

      const custom = await client.createRoom(context.workspaceId, " Manual room ");
      assert.deepEqual(custom, {
        workspaceId: context.workspaceId, roomId: custom.roomId, name: "Manual room", templateId: null, selfRole: "owner",
      });
      const instantiated = await client.instantiate(context.workspaceId, "video-editing@1", {
        roomKeys: ["assets"], idempotencyKey: "setup-fixture",
      });
      assert.equal(instantiated.rooms.length, 1);
      const [templateRoom] = instantiated.rooms;
      assert.equal((await client.listRooms(context.workspaceId)).length, 2);
      store.addWorkspaceMember(context.workspaceId, owner, peer, WorkspaceRole.VIEWER);
      store.addRoomMember(custom.roomId, owner, peer, RoomRole.VIEWER);
      assert.deepEqual(await viewer.listWorkspaces(), [{ ...context, selfRole: "viewer" }]);
      assert.deepEqual(await viewer.listRooms(context.workspaceId), [{ ...custom, selfRole: "viewer" }]);
      await assert.rejects(viewer.createRoom(context.workspaceId, "Denied room"), { code: "http", status: 403 });
      await assert.rejects(viewer.listRoomSessions(templateRoom.roomId), { code: "http", status: 403 });
      await assert.rejects(viewer.createSessionConfiguration(custom.roomId, "gemini", "Denied config"), { code: "http", status: 403 });
      await assert.rejects(viewer.createSessionConfigurationVerified({workspaceId:context.workspaceId,roomId:custom.roomId,
        sessionId:"session_viewer_denied",provider:"gemini",label:"Denied"}),{code:"http",status:403});

      const first = await client.createSessionConfiguration(custom.roomId, " GEMINI ", " Research ");
      const second = await client.createSessionConfiguration(custom.roomId, "gemini", "Review");
      const third = await client.createSessionConfiguration(templateRoom.roomId, "gemini", "Assets");
      const exact = await client.createSessionConfigurationVerified({workspaceId:context.workspaceId,roomId:custom.roomId,
        sessionId:"session_caller_selected",provider:" GEMINI ",label:" Caller selected "});
      assert.deepEqual(exact,{status:"verified",sessionId:"session_caller_selected",roomId:custom.roomId,
        configuration:{sessionId:"session_caller_selected",roomId:custom.roomId,provider:"gemini",label:"Caller selected",status:"created"}});
      const observation=await client.recoverSessionConfiguration({workspaceId:context.workspaceId,roomId:custom.roomId,
        sessionId:"session_caller_selected",provider:"gemini",label:"Caller selected"});
      assert.deepEqual(observation,{...exact,status:"observed"});
      await assert.rejects(client.createSessionConfigurationVerified({workspaceId:context.workspaceId,roomId:custom.roomId,
        sessionId:exact.sessionId,provider:"gemini",label:"Caller selected"}),{code:"http",status:409});
      await assert.rejects(client.createSessionConfigurationVerified({workspaceId:context.workspaceId,roomId:templateRoom.roomId,
        sessionId:exact.sessionId,provider:"gemini",label:"Caller selected"}),{code:"http",status:409});
      assert.equal(providerRequests.mock.callCount(), 0);
      assert.notEqual(first.sessionId, second.sessionId);
      assert.deepEqual(first, { sessionId: first.sessionId, provider: "gemini", label: "Research", status: "created", roomId: custom.roomId });
      assert.deepEqual(new Set((await viewer.listRoomSessions(custom.roomId)).map((entry) => entry.sessionId)),
        new Set([first.sessionId, second.sessionId, exact.sessionId]));
      assert.deepEqual(await client.listRoomSessions(templateRoom.roomId), [{...third, ownedBySelf:true}]);
      const sharedAgentStatus=await viewer.listRoomSessions(custom.roomId);
      assert.ok(sharedAgentStatus.every(entry=>entry.ownedBySelf===false&&!Object.hasOwn(entry,"label")&&!Object.hasOwn(entry,"ownerUserId")));
      const wire=await fetch(baseUrl+"/api/rooms/"+custom.roomId+"/session-summaries",{headers:{Authorization:"Bearer "+peerToken}});
      assert.equal(wire.status,200);
      assert.equal(wire.headers.get("cache-control"),"no-store");
      const wireText=await wire.text();
      assert.doesNotMatch(wireText,/Research|Review|ownerUserId|messagingEnabled|createdAt|canResume/);
      assert.deepEqual(JSON.parse(wireText),{sessions:sharedAgentStatus});
      assert.equal(providerRequests.mock.callCount(), 0);
      assert.deepEqual(acpManager.managedSessionIds(owner), []);
      assert.deepEqual(policy.listActionPermissionGrants(custom.roomId, owner), []);
      assert.ok(store.listRoomSessions(custom.roomId, owner).every((session) =>
        session.status === SessionStatus.CREATED && session.messagingEnabled === false));

      await assert.rejects(viewer.startExistingAcpSession(first.sessionId), { code: "http", status: 403 });
      const ready = await client.startExistingAcpSession(first.sessionId);
      assert.deepEqual(ready, { ...first, status: "ready" });
      assert.equal(providerRequests.mock.callCount(), 1);
      assert.equal(store.getAgentSession(second.sessionId, owner).status, SessionStatus.CREATED);
      assert.equal(store.getAgentSession(third.sessionId, owner).status, SessionStatus.CREATED);
      assert.equal(store.getAgentSession(first.sessionId, owner).messagingEnabled, false);
      await client.stopAcpSession(first.sessionId);
    } finally {
      try { await acpManager.stopAll(); } finally { await close(server); }
    }
  } finally {
    for (const key of ["NODE_ENV", "HOST", "UAP_WORKSPACE_ROOT", "UAP_ENABLE_INSECURE_DEV_AUTH", "UAP_LOCAL_AUTH_JSON"]) {
      if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key];
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("workspace setup SDK rejects escaped scope, incoherent roles, leaked fields and incomplete creates", async () => {
  const token = randomBytes(32).toString("base64url");
  const now = "2026-12-28T12:00:00.000Z";
  let identity = { actorId: "sdk_setup_owner", mode: "local-bearer" };
  let reply: unknown;
  let status = 200;
  let requests = 0;
  let writes = 0;
  const server = createServer((req, res) => {
    requests++;
    if (req.method === "POST") writes++;
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.headers["x-actor-user-id"], undefined);
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/identity") res.end(JSON.stringify(identity));
    else res.writeHead(status).end(JSON.stringify(reply));
  });
  const baseUrl = await listen(server);
  try {
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token } });
    const workspace = { workspaceId: "ws_test", name: "Manual", ownerUserId: identity.actorId, createdAt: now };
    reply = { workspace };
    await assert.rejects(client.createWorkspace("Manual"), { code: "response", status: 200 });
    assert.equal(writes, 1);
    status = 201;
    reply = { workspace: { ...workspace, ownerUserId: "another_actor" } };
    await assert.rejects(client.createWorkspace("Manual"), { code: "response" });
    reply = { workspace };
    assert.deepEqual(await client.createWorkspace("Manual"), { workspaceId: "ws_test", name: "Manual", selfRole: "owner" });
    identity = { ...identity, mode: "development-header" };
    await assert.rejects(client.createWorkspace("Manual"), { code: "response" });
    assert.equal(writes, 3);
    identity = { ...identity, mode: "local-bearer" };

    status = 200;
    reply = { workspaces: [{ ...workspace, selfRole: "viewer" }] };
    await assert.rejects(client.listWorkspaces(), { code: "response" });
    reply = { workspaces: Array.from({ length: 1001 }, (_, i) =>
      ({ ...workspace, workspaceId: `ws_${i}`, selfRole: "owner" })) };
    await assert.rejects(client.listWorkspaces(), { code: "response" });
    const room = { roomId: "room_ok", workspaceId: "ws_other", name: "Manual", ownerUserId: identity.actorId,
      templateId: null, createdAt: now };
    reply = { rooms: [{ ...room, selfRole: "owner" }] };
    await assert.rejects(client.listRooms("ws_test"), { code: "response" });
    status = 201;
    reply = { room };
    await assert.rejects(client.createRoom("ws_test", "Manual"), { code: "response" });
    reply = { room: { ...room, workspaceId: "ws_test", templateId: "unrequested@1" } };
    await assert.rejects(client.createRoom("ws_test", "Manual"), { code: "response" });

    const session = { sessionId: "session_test", roomId: "room_ok", ownerUserId: identity.actorId,
      provider: "gemini", label: "Research", status: "created", messagingEnabled: false, createdAt: now, updatedAt: now };
    reply = { session: { ...session, status: "ready" } };
    await assert.rejects(client.createSessionConfiguration("room_ok", "gemini", "Research"), { code: "response" });
    reply = { session: { ...session, messagingEnabled: true } };
    await assert.rejects(client.createSessionConfiguration("room_ok", "gemini", "Research"), { code: "response" });
    reply = { session: { ...session, label: token } };
    await assert.rejects(client.createSessionConfiguration("room_ok", "gemini", "Research"), (error) =>
      error instanceof LocalRoomClientError && error.code === "response" && !error.message.includes(token));
    status = 200;
    const summary={sessionId:"session_test",roomId:"room_ok",provider:"gemini",status:"created",ownedBySelf:true,label:"Research"};
    reply = { sessions: [summary, { ...summary, sessionId: "session_other", roomId: "room_other" }] };
    await assert.rejects(client.listRoomSessions("room_ok"), { code: "response" });
    reply = { sessions: [{ ...summary, promptHistory: ["hidden"] }] };
    await assert.rejects(client.listRoomSessions("room_ok"), { code: "response" });
    reply = { sessions: [{ ...session, canResume: false }] };
    await assert.rejects(client.listRoomSessions("room_ok"), { code: "response" }); // raw private metadata
    reply = { sessions: [summary] };
    assert.deepEqual(await client.listRoomSessions("room_ok"), [summary]);
    reply={sessions:[{...summary,ownedBySelf:false,label:"private room label"}]};
    await assert.rejects(client.listRoomSessions("room_ok"),{code:"response"});
    reply={sessions:[{sessionId:"session_test",roomId:"room_ok",provider:"gemini",status:"created",ownedBySelf:false}]};
    assert.deepEqual(await client.listRoomSessions("room_ok"),[
      {sessionId:"session_test",roomId:"room_ok",provider:"gemini",status:"created",ownedBySelf:false},
    ]);
    status=201; reply={session:{...session,createdAt:"2026-02-30T12:00:00.000Z"}};
    await assert.rejects(client.createSessionConfiguration("room_ok","gemini","Research"),{code:"response"});
    const before = requests;
    await assert.rejects(client.createWorkspace(""), { code: "input" });
    await assert.rejects(client.createRoom("../secret", "Manual"), { code: "input" });
    await assert.rejects(client.createSessionConfiguration("room_ok", "/secret/executable", "Motion"), { code: "input" });
    assert.equal(requests, before);
  } finally {
    await close(server);
  }
});

test("verified exact session create uses one POST and exact read-only recovery on local HTTP", async () => {
  const token=randomBytes(32).toString("base64url"), actorId="sdk_exact_owner";
  const createdAt="2026-12-28T12:00:00.000Z";
  let session:Record<string,unknown>|null=null, posts=0,
    mode:"bad-status"|"wrong-owner"|"wrong-room"|"wrong-provider"|"wrong-label"|"wrong-status"|"consented"|"missing"|"lost"|"duplicate"="bad-status";
  const ownerSession=()=>({sessionId:"session%raw",roomId:"room%raw",ownerUserId:actorId,provider:"gemini",label:"Exact",
    status:"created",messagingEnabled:false,createdAt,updatedAt:createdAt});
  const server=createServer((req,res)=>{
    assert.equal(req.headers.authorization,`Bearer ${token}`);
    const url=req.url??"";
    res.setHeader("content-type","application/json");
    if(url==="/api/identity") return res.end(JSON.stringify({actorId,mode:"local-bearer"}));
    if(url==="/api/workspaces") return res.end(JSON.stringify({workspaces:[{workspaceId:"ws_exact",name:"Manual",ownerUserId:actorId,
      createdAt,selfRole:"owner"}]}));
    if(url==="/api/workspaces/ws_exact/rooms") return res.end(JSON.stringify({rooms:[{roomId:"room%raw",workspaceId:"ws_exact",name:"Manual",
      ownerUserId:actorId,templateId:null,createdAt,selfRole:"owner"}]}));
    if(url==="/api/rooms/room%25raw/session-summaries") return res.end(JSON.stringify({sessions:session?[{
      sessionId:session.sessionId,roomId:session.roomId,provider:session.provider,status:session.status,ownedBySelf:session.ownerUserId===actorId,
      ...(session.ownerUserId===actorId?{label:session.label}:{})}]:[]}));
    if(url.startsWith("/api/sessions/")&&url.endsWith("/configuration")) {
      if(session) return res.end(JSON.stringify({session}));
      res.statusCode=404;return res.end(JSON.stringify({error:"missing"}));
    }
    if(req.method==="POST") {
      posts++;
      assert.equal(url,"/api/rooms/room%25raw/sessions");
      let body="";req.setEncoding("utf8");req.on("data",chunk=>body+=chunk);req.on("end",()=>{
        const parsed=JSON.parse(body) as {sessionId:string;provider:string;label:string};
        const invalid=mode==="wrong-owner"?{ownerUserId:"other_owner"}:mode==="wrong-room"?{roomId:"elsewhere"}:
          mode==="wrong-provider"?{provider:"claude"}:mode==="wrong-label"?{label:"Different"}:
          mode==="wrong-status"?{status:"ready"}:mode==="consented"?{messagingEnabled:true}:{};
        session=mode==="missing"?null:{...ownerSession(),...parsed,...invalid};
        if(mode==="lost"){res.statusCode=502;return res.end('{"error":"missing response"}')}
        if(mode==="duplicate"){res.statusCode=201;return res.end('{"session":'+JSON.stringify(session)+',"session":'+JSON.stringify(session)+'}')}
        res.statusCode=mode==="bad-status"?200:201;res.end(JSON.stringify({session}));
      });return;
    }
    res.statusCode=404;res.end(JSON.stringify({error:"missing"}));
  });
  const baseUrl=await listen(server);
  try {
    const client=new LocalRoomClient({baseUrl,auth:{mode:"bearer",token}});
    const result=await client.createSessionConfigurationVerified({workspaceId:"ws_exact",roomId:"room%raw",sessionId:"session%raw",provider:" GEMINI ",label:" Exact "});
    assert.deepEqual(result,{status:"unknown",sessionId:"session%raw",roomId:"room%raw",configuration:null});
    const recovered=await client.recoverSessionConfiguration({workspaceId:"ws_exact",roomId:"room%raw",sessionId:"session%raw",provider:"gemini",label:"Exact"});
    assert.deepEqual(recovered,{status:"observed",sessionId:"session%raw",roomId:"room%raw",
      configuration:{sessionId:"session%raw",roomId:"room%raw",provider:"gemini",label:"Exact",status:"created"}});
    assert.equal(posts,1); // only the supplied ID was written, once
    await assert.rejects(client.createSessionConfigurationVerified({workspaceId:"ws_exact",roomId:"room%raw",sessionId:"session%raw",
      provider:"gemini",label:"Exact"}),{code:"http",status:409});
    assert.equal(posts,1); // a pre-existing exact ID never triggers POST
    for(const [index,invalid] of ["wrong-owner","wrong-room","wrong-provider","wrong-label","wrong-status","consented"].entries()) {
      session=null;mode=invalid as typeof mode;
      const wrongInput={workspaceId:"ws_exact",roomId:"room%raw",sessionId:`session_bad_${index}`,provider:"gemini",label:"Exact"};
      assert.equal((await client.createSessionConfigurationVerified(wrongInput)).status,"unknown");
      assert.equal((await client.recoverSessionConfiguration(wrongInput)).status,"unknown");
      assert.equal(posts,index+2); // mismatched wire values never mean success or retry
    }
    session=null;mode="missing";
    const absent={workspaceId:"ws_exact",roomId:"room%raw",sessionId:"session_missing",provider:"gemini",label:"Exact"};
    assert.equal((await client.createSessionConfigurationVerified(absent)).status,"unknown");
    assert.equal((await client.recoverSessionConfiguration(absent)).status,"unknown");
    assert.equal(posts,8); // no exact readback is uncertain, never proof of failure or retry
    for(const transport of ["lost","duplicate"] as const){
      session=null;mode=transport;
      const input={workspaceId:"ws_exact",roomId:"room%raw",sessionId:"session_"+transport,provider:"gemini",label:"Exact"};
      const before:number=posts;assert.equal((await client.createSessionConfigurationVerified(input)).status,"unknown");
      assert.equal((await client.recoverSessionConfiguration(input)).status,"observed");
      assert.equal(posts,before+1);
    }
    session=null;const before:number=posts;
    await assert.rejects(client.createSessionConfigurationVerified({...absent,label:token}),{code:"input"});
    assert.equal(posts,before);
  } finally { await close(server); }
});
