import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { RoomRole, SessionStatus, WorkspaceRole } from "../platform/models.js";

test("loopback handoff capacity is scoped to originating user and room, retaining authorized retry proof and revocation", async () => {
  process.env.NODE_ENV = "test";
  delete process.env.UAP_TOUCHPOINT_ENABLED;
  const { app, store } = await import("../server.js");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server failed to bind.");
    const origin = `http://127.0.0.1:${address.port}`;
    const roomPair = (owner: string, peer: string) => {
      const workspace = store.createWorkspace("Capacity HTTP", owner);
      const room = store.createRoom(workspace.workspaceId, owner, "Capacity room");
      store.addWorkspaceMember(workspace.workspaceId, owner, peer, WorkspaceRole.EDITOR);
      store.addRoomMember(room.roomId, owner, peer, RoomRole.EDITOR);
      const session = (actor: string) => {
        const s = store.createAgentSession(room.roomId, actor, "local", "Fixture");
        store.updateAgentSessionStatus(s.sessionId, actor, SessionStatus.CONNECTING);
        store.updateAgentSessionStatus(s.sessionId, actor, SessionStatus.READY);
        store.setAgentMessaging(s.sessionId, actor, true);
        return s;
      };
      return { a: session(owner), b: session(peer), session };
    };
    const owner = "capacity-private-owner";
    const peer = "capacity-private-peer";
    const first = roomPair(owner, peer);
    const second = roomPair(owner, peer);
    const other = roomPair("capacity-other-owner", "capacity-other-peer");
    const request = (session: typeof first.a, suffix = "", body?: object, method = body ? "POST" : "GET") =>
      fetch(`${origin}/api/sessions/${session.sessionId}/handoffs${suffix}`, {
        method,
        headers: {"x-actor-user-id":session.ownerUserId,"content-type":"application/json"},
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const offer = (a: typeof first.a, b: typeof first.b, idempotencyKey: string) =>
      request(a, "", { recipientSessionId: b.sessionId, body: "Fixture task", idempotencyKey });

    const created = await offer(first.a,first.b,"first");
    assert.equal(created.status,201);
    const initial = (await created.json()).task;
    const path = "/" + initial.taskId + "/decision";
    assert.equal((await request(first.b,path,{decision:"accept"})).status,200);
    const finished = await request(first.b,path,{decision:"complete",result:"Original fixture result"});
    assert.equal(finished.status,200);
    const proof = await finished.json();
    const sender2 = first.session(owner);
    for (let i=1;i<64;i++) {
      const response = await offer(sender2,first.b,"key-"+i);
      assert.equal(response.status,201);
      await response.json();
    }
    for (const candidate of [first, second]) {
      const response = await offer(candidate.a,candidate.b,"blocked");
      assert.equal(response.status,429);
      const denial = await response.text();
      assert.doesNotMatch(denial, /capacity-private-owner|capacity-private-peer|Fixture task|first|key-/);
    }
    assert.equal((await offer(other.a,other.b,"unrelated")).status,201);
    assert.equal((await offer(first.b,first.a,"peer-originating")).status,201);
    const replay = await offer(first.a,first.b,"first");
    assert.equal(replay.status,200);
    assert.deepEqual(await replay.json(),proof);
    const consent = (enabled: boolean) => fetch(`${origin}/api/sessions/${first.b.sessionId}/messaging`,{
      method:"PATCH",headers:{"x-actor-user-id":peer,"content-type":"application/json"},
      body:JSON.stringify({enabled}),
    });
    assert.equal((await consent(false)).status,200);
    assert.equal((await consent(true)).status,200);
    assert.deepEqual(await (await request(first.a)).json(),{tasks:[]});
    assert.equal((await offer(first.a,first.b,"first")).status,409);
    assert.equal((await offer(second.a,second.b,"new-key")).status,429);
    // Revocation frees task record capacity, but old key receipts retain their
    // original TTL. A deliberate unkeyed request remains possible.
    const unkeyed = await request(second.a,"",{recipientSessionId:second.b.sessionId,body:"Intentional new offer"});
    assert.equal(unkeyed.status,201);
    const visible = await unkeyed.text();
    assert.doesNotMatch(visible,/senderOwnerUserId|authorityRevision|idempotencyKey|first/);
    assert.equal((await offer(other.a,other.b,"more-unrelated")).status,201);
  } finally {
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
});
