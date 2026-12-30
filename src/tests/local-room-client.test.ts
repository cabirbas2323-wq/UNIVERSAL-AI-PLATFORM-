import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/local-room-client.js";
import { RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";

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

test("typed room client works against the real local routes with explicit side effects", async () => {
  process.env.NODE_ENV = "test";
  const { app, store, mcpManager } = await import("../server.js");
  let failReadAfterMove=false,movePosts=0,moveCommitted=false;
  const server = createServer((req,res)=>{
    if(req.method==="POST" && req.url?.endsWith("/move")) {
      movePosts++;
      if(failReadAfterMove) res.once("finish",()=>{moveCommitted=true;});
    }
    if(failReadAfterMove && moveCommitted && req.method==="GET" && req.url?.endsWith("/configuration")){
      res.writeHead(502,{"content-type":"application/json"});res.end('{"error":"synthetic readback failure"}');return;
    }
    app(req,res);
  });
  const baseUrl = await listen(server);
  try {
    const owner = "sdk-owner";
    const peer = "sdk-peer";
    const workspace = store.createWorkspace("SDK fixture", owner);
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: owner } });
    const outsider = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: "sdk-outsider" } });
    const catalog = await client.listTemplates();
    assert.ok(catalog.some((template) => template.templateId === "video-editing"));
    assert.deepEqual((await client.roomOverview(workspace.workspaceId)).rooms, []);
    await assert.rejects(outsider.roomOverview(workspace.workspaceId), { code: "http", status: 403 });
    await assert.rejects(outsider.instantiate(workspace.workspaceId, "video-editing@1"), { code: "http", status: 403 });
    assert.deepEqual(store.listRooms(workspace.workspaceId, owner), []);

    const recommendation = await client.recommendTemplates(workspace.workspaceId, {
      tools: [{ toolId: "fixture", capabilities: ["media.read"] }], resources: ["editing-brief"],
    });
    assert.equal(recommendation.recommendations[0].templateVersionId, "video-editing@1");
    assert.ok(recommendation.recommendations[0].rooms.some((room) => room.roomKey === "assets"));
    assert.deepEqual(store.listRooms(workspace.workspaceId, owner), []);
    await assert.rejects(outsider.recommendTemplates(workspace.workspaceId, { tools: [] }), { code: "http", status: 403 });

    const catalogWorkspace = store.createWorkspace("Catalog fixture", owner);
    const catalogRoom = store.createRoom(catalogWorkspace.workspaceId, owner, "Catalog");
    const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
    const registered = await mcpManager.registerServer(catalogRoom.roomId, owner, {
      name: "sdk fixture", command: process.execPath, args: [fixture],
    });
    const mcpInput = { declarations: [{ toolName: "echo", capabilities: ["media.read", "video.render"] }] };
    const mcp = await client.recommendMcpTemplates(catalogRoom.roomId, registered.serverId, mcpInput);
    assert.equal(mcp.recommendations[0].templateVersionId, "video-editing@1");
    assert.equal(mcp.permissionReview[0].effectHint, "possible_write_or_execution");
    assert.equal(mcp.permissionReview[0].requiresSeparateAuthorization, true);
    assert.equal(mcp.toolsExecuted, false);
    assert.equal(mcp.rulesetVersion, 1);
    const v2 = await client.recommendMcpTemplates(catalogRoom.roomId, registered.serverId, { ...mcpInput, rulesetVersion: 2 });
    assert.equal(v2.rulesetVersion, 2);
    assert.deepEqual(v2.recommendations, mcp.recommendations);
    assert.equal(v2.permissionsGranted, false);
    assert.deepEqual(await client.recommendMcpTemplates(catalogRoom.roomId, registered.serverId, {
      ...mcpInput, expectedCatalogRevision: mcp.catalogRevision,
    }), mcp);
    await assert.rejects(client.recommendMcpTemplates(catalogRoom.roomId, registered.serverId, {
      ...mcpInput, expectedCatalogRevision: mcp.catalogRevision + 1,
    }), { code: "http", status: 409 });
    await assert.rejects(outsider.recommendMcpTemplates(catalogRoom.roomId, registered.serverId, mcpInput),
      { code: "http", status: 403 });

    const selection = { roomKeys: ["review", "assets"], idempotencyKey: "sdk-room-set" };
    const created = await client.instantiate(workspace.workspaceId, "video-editing@1", selection);
    assert.deepEqual(created.rooms.map((room) => room.name), ["Media Assets", "Export Review"]);
    assert.deepEqual(await client.instantiate(workspace.workspaceId, "video-editing@1", selection), created);
    const [source, target] = created.rooms;
    store.addWorkspaceMember(workspace.workspaceId, owner, peer, WorkspaceRole.EDITOR);
    store.addRoomMember(target.roomId, owner, peer, RoomRole.EDITOR);
    const original = store.createAgentSession(source.roomId, owner, "local", "Move candidate");
    const overview = await client.roomOverview(workspace.workspaceId);
    assert.equal(overview.rooms.find((room) => room.roomId === source.roomId)?.sessionCount, 1);
    assert.equal(store.getAgentSession(original.sessionId, owner).status, SessionStatus.CREATED);
    const moved = await client.moveCreatedSession(original.sessionId, target.roomId);
    assert.equal(moved.sourceSession.status, SessionStatus.STOPPED);
    assert.equal(moved.session.status, SessionStatus.CREATED);
    assert.equal(moved.session.roomId, target.roomId);

    await assert.rejects(outsider.moveCreatedSessionVerified({ workspaceId: workspace.workspaceId,
      sourceRoomId: source.roomId, destinationRoomId: target.roomId, sessionId: moved.session.sessionId }),
    { code: "http", status: 403 });
    const wrongScopeSource = store.createAgentSession(source.roomId, owner, "local", "Wrong scope fixture");
    const foreignWorkspace = store.createWorkspace("Foreign move scope", owner);
    const foreignRoom = store.createRoom(foreignWorkspace.workspaceId, owner, "Foreign destination");
    await assert.rejects(client.moveCreatedSessionVerified({ workspaceId: workspace.workspaceId,
      sourceRoomId: source.roomId, destinationRoomId: foreignRoom.roomId, sessionId: wrongScopeSource.sessionId }),
    { code: "http", status: 403 });
    assert.equal(store.getAgentSession(wrongScopeSource.sessionId, owner).status, SessionStatus.CREATED);
    const verifiedSource = store.createAgentSession(source.roomId, owner, "local", "Verified move candidate");
    const verified = await client.moveCreatedSessionVerified({ workspaceId: workspace.workspaceId,
      sourceRoomId: source.roomId, destinationRoomId: target.roomId, sessionId: verifiedSource.sessionId });
    assert.equal(verified.status, "verified");
    if (verified.status === "verified") {
      assert.equal(verified.sourceSession.sessionId, verifiedSource.sessionId);
      assert.equal(verified.sourceSession.status, SessionStatus.STOPPED);
      assert.equal(verified.sourceSession.messagingEnabled, false);
      assert.equal(verified.session.roomId, target.roomId);
      assert.equal(verified.session.ownerUserId, owner);
      assert.equal(verified.session.provider, verifiedSource.provider);
      assert.equal(verified.session.label, verifiedSource.label);
      assert.equal(verified.session.status, SessionStatus.CREATED);
      assert.equal(verified.session.messagingEnabled, false);
    }

    const uncertainSource = store.createAgentSession(source.roomId, owner, "local", "Unknown readback fixture");
    const priorPosts=movePosts;failReadAfterMove=true;moveCommitted=false;
    const uncertain = await client.moveCreatedSessionVerified({ workspaceId: workspace.workspaceId,
      sourceRoomId: source.roomId, destinationRoomId: target.roomId, sessionId: uncertainSource.sessionId });
    assert.equal(uncertain.status,"unknown");assert.equal(movePosts,priorPosts+1);
    assert.equal(store.getAgentSession(uncertainSource.sessionId,owner).status,SessionStatus.STOPPED);
    failReadAfterMove=false;
    const deniedUrl=baseUrl+"/api/sessions/"+verifiedSource.sessionId+"/configuration";
    assert.equal((await fetch(deniedUrl,{headers:{"x-actor-user-id":"sdk-outsider"}})).status,403);

    const removedActor="sdk-move-removed";
    store.addWorkspaceMember(workspace.workspaceId,owner,removedActor,WorkspaceRole.EDITOR);
    store.addRoomMember(source.roomId,owner,removedActor,RoomRole.EDITOR);
    const removedSession=store.createAgentSession(source.roomId,removedActor,"local","Removed access");
    const removedUrl=baseUrl+"/api/sessions/"+removedSession.sessionId+"/configuration";
    assert.equal((await fetch(removedUrl,{headers:{"x-actor-user-id":removedActor}})).status,200);
    store.removeRoomMember(source.roomId,owner,removedActor);
    assert.equal((await fetch(removedUrl,{headers:{"x-actor-user-id":removedActor}})).status,403);
    const recipient = store.createAgentSession(target.roomId, peer, "local", "Handoff receiver");
    for (const session of [moved.session, recipient]) {
      store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.CONNECTING);
      store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.READY);
    }
    const peerClient = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: peer } });
    const offer = { recipientSessionId: recipient.sessionId, body: "first", idempotencyKey: "sdk-forward" };
    await assert.rejects(client.offerHandoff(moved.session.sessionId, offer), { code: "http", status: 403 });
    assert.equal((await client.setMessaging(moved.session.sessionId, true)).messagingEnabled, true);
    await assert.rejects(client.offerHandoff(moved.session.sessionId, offer), { code: "http", status: 403 });
    await assert.rejects(outsider.setMessaging(recipient.sessionId, true), { code: "http", status: 403 });
    assert.equal((await peerClient.setMessaging(recipient.sessionId, true)).messagingEnabled, true);

    const forward = await client.offerHandoff(moved.session.sessionId, offer);
    assert.equal((await client.offerHandoff(moved.session.sessionId, offer)).taskId, forward.taskId);
    await assert.rejects(client.offerHandoff(moved.session.sessionId, { ...offer, body: "changed" }), { code: "http", status: 409 });
    await client.offerHandoff(moved.session.sessionId, { ...offer, body: "second", idempotencyKey: "sdk-second" });
    const page = await client.listHandoffs(moved.session.sessionId, { state: "offered", direction: "sent", limit: 1 });
    assert.equal(page.tasks[0].body, "first");
    assert.equal(page.nextOffset, 1);
    const tail = await client.listHandoffs(moved.session.sessionId, { state: "offered", direction: "sent", limit: 1, offset: 1 });
    assert.equal(tail.tasks[0].body, "second");
    assert.equal(tail.nextOffset, null);
    await assert.rejects(outsider.listHandoffs(moved.session.sessionId), { code: "http", status: 403 });
    await assert.rejects(client.decideHandoff(moved.session.sessionId, forward.taskId, { decision: "accept" }),
      { code: "http", status: 403 });
    await assert.rejects(peerClient.decideHandoff(recipient.sessionId, forward.taskId, { decision: "complete", result: "early" }),
      { code: "http", status: 409 });
    assert.equal((await peerClient.decideHandoff(recipient.sessionId, forward.taskId, { decision: "accept" })).state, "accepted");
    assert.equal((await peerClient.decideHandoff(recipient.sessionId, forward.taskId, { decision: "complete", result: "done" })).result, "done");

    const back = await peerClient.offerHandoff(recipient.sessionId, {
      recipientSessionId: moved.session.sessionId, body: "return", idempotencyKey: "sdk-back",
    });
    assert.equal((await client.listHandoffs(moved.session.sessionId, { direction: "received" })).tasks[0].taskId, back.taskId);
    assert.equal((await client.decideHandoff(moved.session.sessionId, back.taskId, { decision: "decline" })).state, "declined");
    await peerClient.setMessaging(recipient.sessionId, false);
    assert.deepEqual((await client.listHandoffs(moved.session.sessionId)).tasks, []);
    await assert.rejects(client.offerHandoff(moved.session.sessionId, offer), { code: "http", status: 403 });
    await peerClient.setMessaging(recipient.sessionId, true);
    await assert.rejects(client.offerHandoff(moved.session.sessionId, offer), { code: "http", status: 409 });
  } finally {
    await mcpManager.stopAll();
    await close(server);
  }
});

test("room client rejects redirects, unsafe destinations and invalid or oversized responses", async () => {
  const token = "A".repeat(43);
  const seen: { path: string | undefined; token: string | undefined; actor: unknown }[] = [];
  let mode = "success";
  const server = createServer((req, res) => {
    seen.push({ path: req.url, token: req.headers.authorization, actor: req.headers["x-actor-user-id"] });
    res.setHeader("content-type", "application/json");
    switch (mode) {
      case "success": res.end('{"templates":[]}'); break;
      case "redirect": res.writeHead(302, { location: "/must-not-follow" }).end(); break;
      case "unauthorized": res.writeHead(401).end(JSON.stringify({ error: token })); break;
      case "invalid-json": res.end("{"); break;
      case "invalid-shape": res.end('{"templates":[{"templateId":"test"}]}'); break;
      case "invalid-utf8": res.end(Buffer.from([0xff])); break;
      case "non-json": res.setHeader("content-type", "text/plain").end('{"templates":[]}'); break;
      case "length": res.writeHead(200, { "content-length": 2 * 1024 * 1024 + 1 }).end("x"); break;
      case "chunked":
        res.write(Buffer.alloc(1024 * 1024, 32));
        res.write(Buffer.alloc(1024 * 1024, 32));
        res.end("x");
        break;
      case "stall":
        res.write('{"templates":');
        break;
    }
  });
  const baseUrl = await listen(server);
  try {
    const auth = { mode: "bearer", token } as const;
    const client = new LocalRoomClient({ baseUrl, auth });
    assert.equal(seen.length, 0);
    assert.deepEqual(await client.listTemplates(), []);
    assert.deepEqual(seen[0], { path: "/api/room-templates", token: `Bearer ${token}`, actor: undefined });
    for (const url of ["http://localhost:3210", "https://127.0.0.1", "http://127.0.0.1.evil", "http://127.0.0.1/path", "http://user@127.0.0.1"]) {
      assert.throws(() => new LocalRoomClient({ baseUrl: url, auth }), { code: "input" });
    }
    await assert.rejects(client.roomOverview(".."), { code: "input" });
    await assert.rejects(client.roomOverview("room/escape"), { code: "input" });
    assert.equal(seen.length, 1);

    mode = "redirect";
    await assert.rejects(client.listTemplates(), { code: "redirect", status: 302 });
    assert.equal(seen.length, 2);
    assert.equal(seen[1].path, "/api/room-templates");
    mode = "unauthorized";
    await assert.rejects(client.listTemplates(), (error) =>
      error instanceof LocalRoomClientError && error.status === 401 && error.code === "http" && !error.message.includes(token)
    );
    for (mode of ["invalid-json", "invalid-shape", "invalid-utf8", "non-json"]) {
      await assert.rejects(client.listTemplates(), { code: "response" });
    }
    for (mode of ["length", "chunked"]) {
      await assert.rejects(client.listTemplates(), { code: "response_size" });
    }
    mode = "stall";
    const fast = new LocalRoomClient({ baseUrl, auth, timeoutMs: 100 });
    await assert.rejects(fast.listTemplates(), { code: "timeout" });
  } finally {
    await close(server);
  }
});

test("room client rejects extra fields, reflected credentials and mixed or mis-scoped success responses", async () => {
  const token = "A".repeat(43);
  let response: unknown;
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    assert.equal(req.headers["x-actor-user-id"], undefined);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });
  const baseUrl = await listen(server);
  try {
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token } });
    const assertSafeFailure = (promise: Promise<unknown>) => assert.rejects(promise, (error) =>
      error instanceof LocalRoomClientError && error.code === "response" &&
      !error.message.includes(token) && !error.message.includes("secret fixture")
    );
    const overview = { source: "local-platform-registry", workspaceId: "ws_expected", rooms: [], nextOffset: null };
    response = { ...overview, secret: "secret fixture" };
    await assertSafeFailure(client.roomOverview("ws_expected"));
    response = { ...overview, workspaceId: "ws_other" };
    await assertSafeFailure(client.roomOverview("ws_expected"));
    response = { ...overview, rooms: [{
      roomId: "room_test", name: token, selfRole: "viewer", templateId: null,
      templateInCatalog: null, sessionCount: 0, sessions: [], sessionsTruncated: false,taskCount:0,completedTaskCount:0,
    }] };
    await assertSafeFailure(client.roomOverview("ws_expected"));
    const validRoom={roomId:"room_test",name:"Visible room",selfRole:"viewer",templateId:null,
      templateInCatalog:null,sessionCount:0,sessions:[],sessionsTruncated:false,taskCount:2,completedTaskCount:1};
    response={...overview,rooms:[validRoom]};
    assert.deepEqual((await client.roomOverview("ws_expected")).rooms,[validRoom]);
    for(const invalid of [{...validRoom,taskCount:101},{...validRoom,completedTaskCount:3},
      {...validRoom,completedTaskCount:-1},{...validRoom,completedTaskCount:0.5},
      {...validRoom,taskCount:undefined},{...validRoom,taskTitle:"secret fixture"}]){
      response={...overview,rooms:[invalid]};
      await assertSafeFailure(client.roomOverview("ws_expected"));
    }

    const session = { sessionId: "session_new", roomId: "room_target", ownerUserId: "owner", label: "test",
      provider: "local", status: "created", messagingEnabled: false, createdAt: "test", updatedAt: "test" };
    const sourceSession = { ...session, sessionId: "session_unrelated", roomId: "room_source", status: "stopped" };
    response = { sourceSession, session };
    await assertSafeFailure(client.moveCreatedSession("session_expected", "room_target"));
    response = { sourceSession: { ...sourceSession, sessionId: "session_expected" }, session };
    await assertSafeFailure(client.moveCreatedSession("session_expected", "room_wrong"));
    response = { session: { ...session, messagingEnabled: true } };
    await assertSafeFailure(client.setMessaging("session_expected", true));

    const task = { taskId: "task_a", roomId: "room_test", senderSessionId: "session_expected",
      recipientSessionId: "session_peer", body: "fixture", state: "offered", expiresAt: 1 };
    response = { tasks: [task, { ...task, taskId: "task_b", secret: "secret fixture" }], nextOffset: null };
    await assertSafeFailure(client.listHandoffs("session_expected", { direction: "sent" }));
    response = { tasks: [task, { ...task, taskId: "task_c", senderSessionId: "session_other" }], nextOffset: null };
    await assertSafeFailure(client.listHandoffs("session_expected", { direction: "sent" }));
    response = { task };
    await assertSafeFailure(client.offerHandoff("session_expected", { recipientSessionId: "session_wrong", body: "fixture" }));
    response = { task: { ...task, state: "accepted" } };
    await assertSafeFailure(client.decideHandoff("session_peer", "task_wrong", { decision: "accept" }));
    response = { task: { ...task, state: "accepted", body: token } };
    await assertSafeFailure(client.decideHandoff("session_peer", "task_a", { decision: "accept" }));

    const before = requests;
    await assert.rejects(client.recommendTemplates("workspace", { tools: [{ toolId: "bad identifier", capabilities: [] }] }), { code: "input" });
    await assert.rejects(client.recommendMcpTemplates("room", "server", { expectedCatalogRevision: -1 }), { code: "input" });
    await assert.rejects(client.offerHandoff("source", { recipientSessionId: "target", body: "a".repeat(4001) }), { code: "input" });
    await assert.rejects(client.decideHandoff("source", "task", { decision: "complete", result: " " }), { code: "input" });
    assert.equal(requests, before);
  } finally {
    await close(server);
  }
});
