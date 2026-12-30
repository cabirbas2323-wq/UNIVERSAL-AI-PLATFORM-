import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import express from "express";
import { LocalRoomClient, LocalRoomClientError } from "../sdk/local-room-client.js";
import { PlatformError, RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";
import { SQLitePlatformStore } from "../platform/sqlite.js";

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

test("message SDK rejects mock scope attacks, duplicate pages, and unknown POST results", async () => {
  let mode = "good", postCount=0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    res.setHeader("content-type", "application/json");
    const message = { messageId: "msg_fixture", roomId: "room_exact", senderSessionId: "session_sender",
      recipientSessionId: "session_peer", body: "selected text", createdAt: "2026-01-01T00:00:00.000Z" };
    if (req.method === "POST") {
      postCount++;
      assert.equal(req.url,"/api/rooms/room_exact/messages");
      assert.deepEqual(body,{senderSessionId:"session_sender",recipientSessionId:"session_peer",body:"selected text"});
      if (mode === "missing-scoped-route") {res.statusCode=404;res.end("{}");return;}
      if (mode === "duplicate-key-post") {res.statusCode=201;res.end('{"message":null,"\\u006dessage":'+JSON.stringify(message)+'}');return;}
      if (mode === "error-body") { res.statusCode = 403; res.end(JSON.stringify({ error: "secret-token-fixture" })); return; }
      if (mode === "unknown-post") { res.statusCode = 202; res.end(JSON.stringify({ message })); return; }
      const returned = mode === "wrong-peer" ? { ...message, recipientSessionId: "session_other" } : message;
      res.statusCode = 201;
      res.end(JSON.stringify({ message: returned }));
      return;
    }
    assert.equal(req.url, mode==="cursor-repeat"?"/api/sessions/session_peer/messages?limit=2&before=msg_fixture":"/api/sessions/session_peer/messages?limit=2");
    if(mode==="unknown-get"){res.statusCode=202;res.end(JSON.stringify({messages:[message],nextBefore:null}));return;}
    if(mode==="duplicate-key-get"){res.end('{"messages":[],"\\u006dessages":'+JSON.stringify([message])+',"nextBefore":null}');return;}
    if(mode==="fingerprint-echo"){res.end(JSON.stringify({messages:[{...message,body:createHash("sha256").update("A".repeat(43)).digest("hex").toUpperCase()}],nextBefore:null}));return;}
    if(mode==="oversized-id"){res.end(JSON.stringify({messages:[{...message,messageId:"X".repeat(129)}],nextBefore:null}));return;}
    const rows = mode === "wrong-session" ? [{ ...message, senderSessionId: "session_other", recipientSessionId: "another_session" }] :
      mode === "duplicate" ? [message, { ...message }] : [message];
    res.end(JSON.stringify({ messages: mode === "wrong-room" ? [{ ...message, roomId: "room_other" }] : rows, nextBefore: null }));
    void body;
  });
  const baseUrl = await listen(server);
  try {
    const client = new LocalRoomClient({ baseUrl, auth: { mode: "bearer", token: "A".repeat(43) } });
    const input = { roomId: "room_exact", senderSessionId: "session_sender", recipientSessionId: "session_peer", body: "selected text" };
    assert.deepEqual(await client.sendMessage(input), {
      messageId: "msg_fixture", roomId: "room_exact", senderSessionId: "session_sender",
      recipientSessionId: "session_peer", body: "selected text", createdAt: "2026-01-01T00:00:00.000Z",
    });
    mode = "missing-scoped-route";
    await assert.rejects(client.sendMessage(input),{code:"http",status:404});
    assert.equal(postCount,2,"no fallback to older unscoped route");
    mode = "duplicate-key-post";
    await assert.rejects(client.sendMessage(input),{code:"response"});
    mode = "wrong-peer";
    await assert.rejects(client.sendMessage(input), { code: "response" });
    mode = "unknown-post";
    await assert.rejects(client.sendMessage(input), { code: "response" });
    mode = "error-body";
    await assert.rejects(client.sendMessage(input), error => error instanceof LocalRoomClientError &&
      error.code === "http" && error.status === 403 && !error.message.includes("secret-token-fixture"));
    mode = "wrong-session";
    await assert.rejects(client.listMessages("session_peer", { limit: 2 }), { code: "response" });
    mode = "duplicate";
    await assert.rejects(client.listMessages("session_peer", { limit: 2 }), { code: "response" });
    mode = "wrong-room";
    await assert.rejects(client.listMessages("session_peer", { limit: 2, expectedRoomId: "room_exact" }), { code: "response" });
    for(const invalidMode of ["unknown-get","duplicate-key-get","fingerprint-echo","oversized-id"]){
      mode=invalidMode;await assert.rejects(client.listMessages("session_peer",{limit:2}),{code:"response"});
    }
    mode="cursor-repeat";
    await assert.rejects(client.listMessages("session_peer",{limit:2,before:"msg_fixture"}),{code:"response"});
    const beforeInvalid=postCount;
    await assert.rejects(client.sendMessage({ ...input, recipientSessionId: "session_sender" }), { code: "input" });
    await assert.rejects(client.sendMessage({...input,body:"a".repeat(43)}),{code:"input"});
    assert.equal(postCount,beforeInvalid);
  } finally {
    await close(server);
  }
});

test("message SDK uses local HTTP and SQLite with consent, room isolation, private history, and pagination", async () => {
  const directory = await mkdtemp(join(tmpdir(), "uap-message-sdk-"));
  const store = new SQLitePlatformStore(join(directory, "fixture.sqlite"));
  const app = express();
  app.use(express.json());
  const actor = (req: import("express").Request) => {
    const value = req.header("x-actor-user-id");
    if (!value) throw new PlatformError("Identity required.", 401);
    return value;
  };
  app.post("/api/rooms/:roomId/messages", (req, res) => {
    try {
      const { senderSessionId, recipientSessionId, body } = req.body ?? {};
      const allowed = store.validateAgentMessage(senderSessionId, recipientSessionId, actor(req), body);
      if(allowed.roomId!==req.params.roomId)throw new PlatformError("Selected room mismatch",403);
      res.status(201).json({ message: store.sendAgentMessage(senderSessionId, recipientSessionId, actor(req), body) });
    } catch (error) {
      res.status(error instanceof PlatformError ? error.statusCode : 500).json({ error: "request failed" });
    }
  });
  app.get("/api/sessions/:sessionId/messages", (req, res) => {
    try {
      const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
      res.json(store.listAgentMessagePage(req.params.sessionId, actor(req), limit,
        typeof req.query.before === "string" ? req.query.before : undefined));
    } catch (error) {
      res.status(error instanceof PlatformError ? error.statusCode : 500).json({ error: "request failed" });
    }
  });
  const server = createServer(app);
  const baseUrl = await listen(server);
  try {
    const owner = "message-owner";
    const peer = "message-peer";
    const outsider = "message-outsider";
    const workspace = store.createWorkspace("message fixture", owner);
    store.addWorkspaceMember(workspace.workspaceId, owner, peer, WorkspaceRole.EDITOR);
    const room = store.createRoom(workspace.workspaceId, owner, "message room");
    store.addRoomMember(room.roomId, owner, peer, RoomRole.EDITOR);
    const sender = store.createAgentSession(room.roomId, owner, "local", "sender");
    const recipient = store.createAgentSession(room.roomId, peer, "local", "recipient");
    for (const session of [sender, recipient]) {
      store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.CONNECTING);
      store.updateAgentSessionStatus(session.sessionId, session.ownerUserId, SessionStatus.READY);
      store.setAgentMessaging(session.sessionId, session.ownerUserId, true);
    }
    const ownerClient = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: owner } });
    const peerClient = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: peer } });
    const outsiderClient = new LocalRoomClient({ baseUrl, auth: { mode: "development", actorId: outsider } });
    const sent = await ownerClient.sendMessage({ roomId: room.roomId, senderSessionId: sender.sessionId,
      recipientSessionId: recipient.sessionId, body: "one explicit local message" });
    assert.equal(sent.roomId, room.roomId);
    await ownerClient.sendMessage({ roomId: room.roomId, senderSessionId: sender.sessionId,
      recipientSessionId: recipient.sessionId, body: "second explicit local message" });
    const third = await ownerClient.sendMessage({ roomId: room.roomId, senderSessionId: sender.sessionId,
      recipientSessionId: recipient.sessionId, body: "third explicit local message" });
    const latest = await peerClient.listMessages(recipient.sessionId, { limit: 2, expectedRoomId: room.roomId, peerSessionId: sender.sessionId });
    const expected=store.listAgentMessagePage(recipient.sessionId,peer,2);
    assert.deepEqual(latest,expected);
    assert.ok(third.messageId);
    assert.equal(latest.nextBefore, latest.messages[0].messageId);
    const older = await peerClient.listMessages(recipient.sessionId, {
      limit: 2, before: latest.nextBefore, expectedRoomId: room.roomId, peerSessionId: sender.sessionId,
    });
    assert.equal(older.messages.length, 1);
    assert.deepEqual(older,store.listAgentMessagePage(recipient.sessionId,peer,2,latest.nextBefore));
    assert.equal(older.nextBefore, null);
    await assert.rejects(peerClient.sendMessage({ roomId: room.roomId, senderSessionId: sender.sessionId,
      recipientSessionId: recipient.sessionId, body: "spoofed sender" }), { code: "http", status: 403 });
    await assert.rejects(outsiderClient.listMessages(recipient.sessionId), { code: "http", status: 403 });
    const crossRoom = store.createRoom(workspace.workspaceId, owner, "other room");
    // A pair of valid same-room sessions supplied with the WRONG selected
    // room must not write anything, even though a legacy unscoped send could.
    await assert.rejects(ownerClient.sendMessage({roomId:crossRoom.roomId,senderSessionId:sender.sessionId,
      recipientSessionId:recipient.sessionId,body:"wrong selected room"}),{code:"http",status:403});
    assert.equal(store.listAgentMessages(sender.sessionId,owner).length,3);
    const isolated = store.createAgentSession(crossRoom.roomId, owner, "local", "isolated");
    store.updateAgentSessionStatus(isolated.sessionId, owner, SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(isolated.sessionId, owner, SessionStatus.READY);
    store.setAgentMessaging(isolated.sessionId, owner, true);
    await assert.rejects(ownerClient.sendMessage({ roomId: room.roomId, senderSessionId: sender.sessionId,
      recipientSessionId: isolated.sessionId, body: "cross-room" }), { code: "http", status: 403 });
    assert.equal((await ownerClient.listMessages(sender.sessionId, { limit: 1 })).messages.length, 1);
  } finally {
    await close(server);
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("actual UAP route checks the exact selected room before storing; legacy stays compatible",async()=>{
  process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
  const {app,store,acpManager,mcpManager}=await import("../server.js");
  const actor="message_route_owner",peer="message_route_peer";
  const ws=store.createWorkspace("Scoped route fixture",actor);
  store.addWorkspaceMember(ws.workspaceId,actor,peer,WorkspaceRole.EDITOR);
  const room=store.createRoom(ws.workspaceId,actor,"Selected room");
  const other=store.createRoom(ws.workspaceId,actor,"Other room");
  store.addRoomMember(room.roomId,actor,peer,RoomRole.EDITOR);
  const a=store.createAgentSession(room.roomId,actor,"local","Sender");
  const b=store.createAgentSession(room.roomId,peer,"local","Recipient");
  for(const session of [a,b]){
    store.updateAgentSessionStatus(session.sessionId,session.ownerUserId,SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId,session.ownerUserId,SessionStatus.READY);
    store.setAgentMessaging(session.sessionId,session.ownerUserId,true);
  }
  const server=createServer(app);
  const baseUrl=await listen(server);
  const sender=new LocalRoomClient({baseUrl,auth:{mode:"development",actorId:actor}});
  const recipient=new LocalRoomClient({baseUrl,auth:{mode:"development",actorId:peer}});
  const input={roomId:room.roomId,senderSessionId:a.sessionId,recipientSessionId:b.sessionId,body:"Explicit fixture"};
  try{
    await assert.rejects(sender.sendMessage({...input,roomId:other.roomId}),{code:"http",status:403});
    assert.equal(store.listAgentMessages(a.sessionId,actor).length,0);
    await assert.rejects(recipient.sendMessage(input),{code:"http",status:403});
    const invalid=await fetch(baseUrl+`/api/rooms/${room.roomId}/messages`,{method:"POST",
      headers:{"content-type":"application/json","x-actor-user-id":actor},
      body:JSON.stringify({...input})});
    assert.equal(invalid.status,400);await invalid.json();
    assert.equal(store.listAgentMessages(a.sessionId,actor).length,0);
    const message=await sender.sendMessage(input);
    assert.equal(message.roomId,room.roomId);
    assert.equal((await recipient.listMessages(b.sessionId,{expectedRoomId:room.roomId})).messages.length,1);
    const legacy=await fetch(baseUrl+"/api/messages",{method:"POST",headers:{"content-type":"application/json","x-actor-user-id":actor},body:JSON.stringify({senderSessionId:a.sessionId,recipientSessionId:b.sessionId,body:"Legacy fixture"})});
    assert.equal(legacy.status,201);await legacy.json();
    assert.equal(store.listAgentMessages(a.sessionId,actor).length,2);
    store.setAgentMessaging(b.sessionId,peer,false);
    await assert.rejects(sender.sendMessage(input),{code:"http",status:403});
    assert.equal(store.listAgentMessages(a.sessionId,actor).length,2);
  }finally{
    server.closeAllConnections();await close(server);
    await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  }
});
