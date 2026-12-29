import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { createPeerInvitation } from "../collaboration/peer-messages.js";
import worker, { createSignalingHandler, SignalMailboxDurableObject,
  type AtomicSignalingStorage, type SignalingTransaction } from "../collaboration/cloudflare-signaling.js";
import { HttpSignalingProvider, HttpSignalingStatusError } from "../collaboration/http-signaling.js";
import { cleanHttpSignal, MAX_SIGNALING_JSON_BYTES, SIGNALING_BASE_PATH } from "../collaboration/http-signaling-protocol.js";
import type { SignalDescription } from "../collaboration/signaling.js";

const operator = Buffer.alloc(32, 1).toString("base64url");
const invalidToken = Buffer.alloc(32, 2).toString("base64url");
const origin = "https://signal.example.test";
const base = origin + SIGNALING_BASE_PATH;
function sdp(id: string): string {
  return [
    "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0", "a=msid-semantic: WMS",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
    "a=ice-ufrag:" + id, "a=ice-pwd:" + "a".repeat(24), "a=ice-options:trickle",
    "a=fingerprint:sha-256 " + Array.from({length: 32}, () => "AA").join(":"),
    "a=setup:actpass", "a=mid:0", "a=sctp-port:5000", "a=max-message-size:262144",
    "a=candidate:1 1 udp 2122260223 96d9e1c7-9d66-4d19-aa2e-e8953f0774bc.local 51234 typ host generation 0 network-cost 999",
    "a=end-of-candidates", "",
  ].join("\r\n");
}
const offer: SignalDescription = { type: "offer", sdp: sdp("abcd") };
const answer: SignalDescription = { type: "answer", sdp: sdp("efgh").replace("actpass", "active") };
class FakeAtomicStorage implements AtomicSignalingStorage {
  data = new Map<string, unknown>();
  private tail: Promise<unknown> = Promise.resolve();
  alarmTime: number | null = null;
  transactions = 0;
  failAlarm = false;
  failKey = "";
  transaction<T>(work: (tx: SignalingTransaction) => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      this.transactions++;
      const draft = structuredClone(this.data);
      const result = await work({
        async get<T>(key: string) { return structuredClone(draft.get(key)) as T | undefined; },
        put: async (key, value) => { if (key === this.failKey) throw new Error("private failure"); draft.set(key, structuredClone(value)); },
        async delete(key) { return draft.delete(key); },
      });
      this.data = draft;
      return result;
    });
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }
  async getAlarm() { return this.alarmTime; }
  async setAlarm(time: number) { if (this.failAlarm) throw new Error("private provider exception"); this.alarmTime = time; }
  async deleteAlarm() { this.alarmTime = null; }
  inspect() { return JSON.stringify([...this.data.values()]); }
}
function request(route: string, token: string | null, body: unknown, extra: HeadersInit = {}, target = base + "/" + route): Request {
  return new Request(target, {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...extra },
  });
}
function makeClient(handler: ReturnType<typeof createSignalingHandler>, secret?: string, now = Date.now) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = new HttpSignalingProvider({
    endpoint: origin, provisionToken: secret, now,
    fetcher: (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return handler.fetch(new Request(input, init));
    }) as typeof fetch,
  });
  return { provider, calls };
}
test("HTTPS provider exchanges only bounded SDP, stores hashes not plaintext tokens, and closes both peers", async () => {
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({ storage, operatorToken: operator });
  const host = makeClient(handler, operator), remote = makeClient(handler);
  await assert.rejects(remote.provider.create());
  assert.equal(remote.calls.length, 0);
  const room = await host.provider.create();
  const personalInvitation = createPeerInvitation("example_room");
  assert.equal(storage.alarmTime, room.expiresAt);
  await host.provider.publish(room.owner, offer);
  await host.provider.publish(room.owner, offer);
  assert.equal(await host.provider.poll(room.owner), null);
  const guest = await remote.provider.join(room.join);
  assert.deepEqual(await remote.provider.poll(guest), offer);
  await remote.provider.publish(guest, answer);
  assert.deepEqual(await host.provider.poll(room.owner), answer);
  const stored = storage.inspect();
  for (const privateValue of [operator, room.owner.token, room.join.ticket, guest.token, personalInvitation]) {
    assert.equal(stored.includes(privateValue), false);
  }
  assert.match(stored, /ownerHash/);
  assert.match(stored, /guestHash/);
  assert.match(stored, /webrtc-datachannel/);
  for (const call of [...host.calls, ...remote.calls]) {
    assert.equal(new URL(call.url).search, "");
    assert.equal(call.init?.redirect, "error");
    assert.equal(call.init?.credentials, "omit");
    const wire = JSON.parse(String(call.init?.body));
    assert.ok(Object.keys(wire).every(key => ["connectionId", "description"].includes(key)));
    if (wire.description) assert.deepEqual(Object.keys(wire.description).sort(), ["sdp", "type"]);
  }
  await host.provider.close(room.owner);
  await assert.rejects(remote.provider.poll(guest));
  assert.doesNotMatch(storage.inspect(), /webrtc-datachannel|ownerHash|guestHash/);
});
test("atomic one-use guest ticket survives concurrent handler instances over shared storage", async () => {
  const storage = new FakeAtomicStorage();
  const a = createSignalingHandler({ storage, operatorToken: operator });
  const b = createSignalingHandler({ storage, operatorToken: operator });
  const host = makeClient(a, operator).provider;
  const guestA = makeClient(a).provider, guestB = makeClient(b).provider;
  const room = await host.create();
  const results = await Promise.allSettled([guestA.join(room.join), guestB.join(room.join)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.filter(r => r.status === "rejected").length, 1);
  const joined = results.find(r => r.status === "fulfilled");
  assert.ok(joined?.status === "fulfilled");
  const guest = joined.value;
  const other = await host.create();
  await assert.rejects(guestA.poll({ connectionId: other.owner.connectionId, token: guest.token }));
  await assert.rejects(guestA.publish(guest, answer)); // offer not yet present
  await assert.rejects(guestA.publish(guest, offer));
  await assert.rejects(host.publish(room.owner, answer));
  await host.publish(room.owner, offer);
  await assert.rejects(host.publish(room.owner, { type: "offer", sdp: sdp("zzzz") }));
  await guestA.publish(guest, answer);
  await assert.rejects(guestA.publish(guest, { type: "answer", sdp: sdp("zzzz") }));
  assert.deepEqual(await host.poll(room.owner), answer);
  assert.equal(await host.poll(other.owner), null);
});
test("operator-issued room grant is hashed, short-lived, one-use and atomically consumed by a successful create", async () => {
  let now = 1_000_000;
  const storage = new FakeAtomicStorage();
  const a = createSignalingHandler({ storage, operatorToken: operator, now: () => now });
  const b = createSignalingHandler({ storage, operatorToken: operator, now: () => now });
  assert.equal((await a.fetch(request("grant", null, {}))).status, 403);
  assert.equal((await a.fetch(request("grant", invalidToken, {}))).status, 403);
  assert.equal((await a.fetch(request("grant", operator, { ttl: 86_400_000 }))).status, 400);
  const issuedResponse = await a.fetch(request("grant", operator, {}));
  assert.equal(issuedResponse.status, 201);
  assert.equal(issuedResponse.headers.get("cache-control"), "no-store");
  const issued = await issuedResponse.json() as { grant: string; expiresAt: number };
  assert.equal(issued.expiresAt, now + 5 * 60_000);
  const storedBeforeUse = storage.inspect();
  assert.equal(storedBeforeUse.includes(issued.grant), false);
  assert.equal(storedBeforeUse.includes(operator), false);
  assert.deepEqual((storage.data.get("signaling-create-grants-v1") as {audit:Array<{action:string}>}).audit.map(item=>item.action),["issued"]);
  const providers = [makeClient(a, issued.grant, () => now).provider, makeClient(b, issued.grant, () => now).provider];
  const races = await Promise.allSettled(providers.map(provider => provider.create()));
  assert.equal(races.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(races.filter(result => result.status === "rejected").length, 1);
  const winner = races.find(result => result.status === "fulfilled");
  assert.ok(winner?.status === "fulfilled");
  assert.equal(storage.inspect().includes(issued.grant), false);
  assert.deepEqual((storage.data.get("signaling-create-grants-v1") as {audit:Array<{action:string}>}).audit.map(item=>item.action),["issued","consumed"]);
  await assert.rejects(providers[0].create());
  assert.equal((await makeClient(a, operator, () => now).provider.create()).owner.connectionId.length, 32);
});
test("HTTP provider exposes only scoped create status metadata for safe local guidance", async () => {
  const handler=createSignalingHandler({storage:new FakeAtomicStorage(),operatorToken:operator});
  const stale=makeClient(handler,"uapg1_"+invalidToken).provider;
  await assert.rejects(stale.create(),error=>error instanceof HttpSignalingStatusError&&error.route==="create"&&error.status===403);
});
test("operator can revoke a scoped grant and expired grants fail closed and clean up", async () => {
  let now = 2_000_000;
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({ storage, operatorToken: operator, now: () => now });
  const issued = await (await handler.fetch(request("grant", operator, {}))).json() as { grant: string; expiresAt: number };
  assert.equal((await handler.fetch(request("revoke-grant", operator, { grant: issued.grant }))).status, 200);
  assert.equal((await makeClient(handler, issued.grant, () => now).provider.create().then(() => new Response(null, { status: 201 }), () => new Response(null, { status: 403 }))).status, 403);
  const expiring = await (await handler.fetch(request("grant", operator, {}))).json() as { grant: string; expiresAt: number };
  now = expiring.expiresAt;
  assert.equal((await handler.fetch(request("create", expiring.grant, {}))).status, 403);
  await handler.alarm();
  assert.doesNotMatch(storage.inspect(), new RegExp(expiring.grant));
  assert.doesNotMatch(storage.inspect(), new RegExp(issued.grant));
  assert.deepEqual((storage.data.get("signaling-create-grants-v1") as {audit:Array<{action:string}>}).audit.map(item=>item.action),["issued","revoked","issued","expired"]);
});
test("issuing a grant before its missed alarm records expiry, prunes retention and bounds audit to 256",async()=>{
  let now=4_000_000;
  const storage=new FakeAtomicStorage();
  const handler=createSignalingHandler({storage,operatorToken:operator,now:()=>now});
  const old=await (await handler.fetch(request("grant",operator,{}))).json() as {grant:string;expiresAt:number};
  now=old.expiresAt;
  const renewed=await handler.fetch(request("grant",operator,{}));
  assert.equal(renewed.status,201);
  const state=storage.data.get("signaling-create-grants-v1") as {audit:Array<{action:string;hash:string;at:number}>};
  assert.deepEqual(state.audit.map(item=>item.action),["issued","expired","issued"]);
  assert.equal(state.audit[1].at,now);
  assert.equal(state.audit[1].hash.length,64);
  await handler.alarm();
  const afterAlarm=storage.data.get("signaling-create-grants-v1") as {audit:Array<{action:string}>};
  assert.deepEqual(afterAlarm.audit.map(item=>item.action),["issued","expired","issued"]);
  assert.ok(storage.alarmTime!>now);

  const crowded=Array.from({length:256},(_,index)=>({action:"consumed" as const,
    hash:index.toString(16).padStart(64,"0"),at:now-10_000}));
  storage.data.set("signaling-create-grants-v1",{schemaVersion:1,grants:[],issueMinute:Math.floor(now/60_000),issueCount:0,audit:crowded});
  await handler.fetch(request("grant",operator,{}));
  const capped=storage.data.get("signaling-create-grants-v1") as {audit:Array<{action:string;hash:string;at:number}>};
  assert.equal(capped.audit.length,256);
  assert.equal(capped.audit[0].hash,crowded[1].hash);
  assert.equal(capped.audit.at(-1)?.action,"issued");

  now+=24*60*60_000+1;
  await handler.fetch(request("grant",operator,{}));
  const retained=storage.data.get("signaling-create-grants-v1") as {audit:Array<{action:string;hash:string;at:number}>};
  assert.deepEqual(retained.audit.map(item=>item.action),["expired","issued"]);
  assert.ok(retained.audit.every(item=>item.at>=now));
});
test("grant issue budget is durable and old direct operator create remains compatible", async () => {
  let now = 3_000_000;
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({ storage, operatorToken: operator, now: () => now, maxGrantsPerMinute: 1 });
  assert.equal((await handler.fetch(request("grant", operator, {}))).status, 201);
  assert.equal((await handler.fetch(request("grant", operator, {}))).status, 429);
  const secondHandler = createSignalingHandler({ storage, operatorToken: operator, now: () => now, maxGrantsPerMinute: 1 });
  assert.equal((await secondHandler.fetch(request("grant", operator, {}))).status, 429);
  assert.equal((await makeClient(secondHandler, operator, () => now).provider.create()).owner.connectionId.length, 32);
  now += 60_000;
  assert.equal((await handler.fetch(request("grant", operator, {}))).status, 201);
});
test("operator provisioning fail-closed and exact route/body/authorization checks", async () => {
  const storage = new FakeAtomicStorage();
  const disabled = createSignalingHandler({ storage });
  assert.equal((await disabled.fetch(request("create", operator, {}))).status, 503);
  const handler = createSignalingHandler({ storage, operatorToken: operator });
  assert.equal((await handler.fetch(request("create", null, {}))).status, 403);
  assert.equal((await handler.fetch(request("create", invalidToken, {}))).status, 403);
  assert.equal((await handler.fetch(request("create", operator, { owner: "private-account" }))).status, 400);
  assert.equal((await handler.fetch(request("grant", operator, { owner: "private-account" }))).status, 400);
  assert.equal((await handler.fetch(request("revoke-grant", operator, { grant: invalidToken, extra: true }))).status, 400);
  assert.equal((await handler.fetch(request("messages", operator, { message: "private" }))).status, 404);
  assert.equal((await handler.fetch(request("create", operator, {}, {}, base + "/create?token=private"))).status, 404);
  assert.equal((await handler.fetch(new Request(base + "/create"))).status, 405);
  assert.equal((await handler.fetch(request("create", operator, {}, { upgrade: "websocket" }))).status, 405);
  assert.equal((await handler.fetch(request("create", operator, {}, {}, "http://example.test/v1/signaling/create"))).status, 403);
  assert.equal(storage.transactions, 1); // valid-format non-operator create does only a bounded grant lookup
  assert.equal(storage.alarmTime, null);
  storage.failAlarm = true;
  const failed = await handler.fetch(request("create", operator, {}));
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /provider exception/);
  assert.equal(storage.transactions, 1); // a mailbox cannot commit with no alarm
});
test("bounded request stream, content encoding, JSON shape and non-data fields rejected", async () => {
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({ storage, operatorToken: operator });
  const { owner } = await makeClient(handler, operator).provider.create();
  const cases: Array<[Request, number]> = [
    [request("create", operator, {}, { "content-length": String(MAX_SIGNALING_JSON_BYTES + 1) }), 413],
    [request("create", operator, { data: "a".repeat(MAX_SIGNALING_JSON_BYTES) }), 413],
    [request("create", operator, {}, { "content-encoding": "gzip" }), 415],
    [request("create", operator, {}, { "content-type": "text/plain" }), 415],
    [request("create", operator, []), 400],
    [request("publish", owner.token, { connectionId: owner.connectionId, description: { type: "message", text: "secret" } }), 400],
    [request("publish", owner.token, { connectionId: owner.connectionId, description: offer, invitation: "secret" }), 400],
    [request("poll", owner.token, { connectionId: "not-an-id" }), 400],
  ];
  for (const [req, status] of cases) assert.equal((await handler.fetch(req)).status, status);
  assert.doesNotMatch(storage.inspect(), /secret/);
});
test("network SDP subset rejects unknown attributes and candidate extension values", () => {
  assert.deepEqual(cleanHttpSignal(offer), offer);
  for (const value of [
    { ...offer, sdp: offer.sdp + "a=chat:private-text\r\n" },
    { ...offer, sdp: offer.sdp.replace("s=-", "s=private chat") },
    { ...offer, sdp: offer.sdp.replace("network-cost 999", "x-private payload") },
    { ...offer, sdp: offer.sdp.replace("network-cost 999", "network-cost secret") },
    { ...offer, sdp: offer.sdp.replace("96d9e1c7-9d66-4d19-aa2e-e8953f0774bc.local", "arbitrary.example.com") },
    { ...offer, sdp: offer.sdp + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" },
  ]) assert.throws(() => cleanHttpSignal(value));
});
test("strict origin allows only configured browser origin and validates preflight", async () => {
  const storage = new FakeAtomicStorage();
  const allowedOrigin = "http://127.0.0.1:3000";
  const handler = createSignalingHandler({ storage, operatorToken: operator, allowedOrigin });
  const valid = await handler.fetch(new Request(base + "/join", { method: "OPTIONS", headers: {
    origin: allowedOrigin, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type",
  } }));
  assert.equal(valid.status, 204);
  assert.equal(valid.headers.get("access-control-allow-origin"), allowedOrigin);
  assert.equal(valid.headers.get("access-control-allow-credentials"), null);
  for (const extra of [
    { origin: "https://evil.test", "access-control-request-method": "POST" },
    { origin: allowedOrigin, "access-control-request-method": "GET" },
    { origin: allowedOrigin, "access-control-request-method": "POST", "access-control-request-headers": "x-unknown" },
  ]) assert.equal((await handler.fetch(new Request(base + "/join", { method: "OPTIONS", headers: extra as Record<string, string> }))).status, 403);
  assert.equal((await handler.fetch(request("create", operator, {}, { origin: "https://evil.test" }))).status, 403);
  assert.equal(storage.transactions, 0);
  const allowed = await handler.fetch(request("create", operator, {}, { origin: allowedOrigin }));
  assert.equal(allowed.status, 201);
  assert.equal(allowed.headers.get("access-control-allow-origin"), allowedOrigin);
  assert.equal(allowed.headers.get("cache-control"), "no-store");
  const denyAllBrowser = createSignalingHandler({ storage, operatorToken: operator });
  assert.equal((await denyAllBrowser.fetch(request("create", operator, {}, { origin: allowedOrigin }))).status, 403);
});
test("TTL expires without extension; alarm removes signaling metadata and tolerates repeat invocation", async () => {
  let now = 1_000_000;
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({ storage, operatorToken: operator, now: () => now });
  const client = makeClient(handler, operator, () => now).provider;
  const room = await client.create();
  await client.publish(room.owner, offer);
  now += 100_000;
  await client.poll(room.owner);
  assert.equal(storage.alarmTime, room.expiresAt);
  now = room.expiresAt;
  await assert.rejects(client.poll(room.owner));
  await assert.rejects(client.join(room.join));
  await handler.alarm();
  assert.equal(storage.data.size, 0);
  assert.equal(storage.alarmTime, null);
  await handler.alarm();
  assert.equal(storage.data.size, 0);
  const replacement = await client.create();
  assert.notEqual(replacement.owner.connectionId, room.owner.connectionId);
});
test("room, provision and global admission caps fail closed, authorized close can clear an exhausted room", async () => {
  let now = 1_000_000;
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({ storage, operatorToken: operator,
    now: () => now, maxConnections: 1, maxRoomRequestsPerMinute: 2, maxCreatesPerMinute: 1 });
  const created = await makeClient(handler, operator, () => now).provider.create();
  assert.equal((await handler.fetch(request("create", operator, {}))).status, 429);
  const body = { connectionId: created.owner.connectionId };
  assert.equal((await handler.fetch(request("poll", created.owner.token, body))).status, 200);
  assert.equal((await handler.fetch(request("poll", created.owner.token, body))).status, 200);
  assert.equal((await handler.fetch(request("poll", created.owner.token, body))).status, 429);
  assert.equal((await handler.fetch(request("close", created.owner.token, body))).status, 200);
  assert.equal((await handler.fetch(request("create", operator, {}))).status, 429); // provision budget
  now += 60_000;
  assert.equal((await handler.fetch(request("create", operator, {}))).status, 201);
  const limiter = createSignalingHandler({ storage: new FakeAtomicStorage(), operatorToken: operator,
    now: () => now, maxRequestsPerTenSeconds: 1 });
  assert.equal((await limiter.fetch(request("create", invalidToken, {}))).status, 403);
  assert.equal((await limiter.fetch(request("create", operator, {}))).status, 429);
  now += 10_000;
  assert.equal((await limiter.fetch(request("create", operator, {}))).status, 201);
});
test("client refuses insecure endpoints and malformed/redirect responses, and rejects arbitrary fields before network", async () => {
  for (const endpoint of ["http://example.test", "https://user:pass@example.test", origin + "?key=secret", origin + "/path"]) {
    assert.throws(() => new HttpSignalingProvider({ endpoint }));
  }
  assert.throws(() => new HttpSignalingProvider({ endpoint: "http://127.0.0.1:1234" }));
  let calls = 0;
  const provider = new HttpSignalingProvider({
    endpoint: origin, provisionToken: operator,
    fetcher: (async () => { calls++; return new Response("not JSON", { status: 201, headers: { "content-type": "application/json" } }); }) as typeof fetch,
  });
  await assert.rejects(provider.create());
  await assert.rejects(provider.publish({ connectionId: "a".repeat(32), token: invalidToken }, { type: "offer", sdp: "secret" }));
  assert.equal(calls, 1);
  const redirected = new HttpSignalingProvider({ endpoint: origin, provisionToken: operator,
    fetcher: (async () => new Response(null, { status: 302, headers: { location: "https://evil.test" } })) as typeof fetch });
  await assert.rejects(redirected.create());
});
test("actual local HTTP loopback provider exercises request/response wire with no deploy", async () => {
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({ storage, operatorToken: operator, allowLoopbackHttp: true });
  const urls: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      urls.push(req.url ?? "/");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) for (const v of value) headers.append(key, v);
        else if (value !== undefined) headers.set(key, value);
      }
      const response = await handler.fetch(new Request("http://" + req.headers.host + req.url, {
        method: req.method, headers, body: Buffer.concat(chunks),
      }));
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { res.statusCode = 500; res.end(); }
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const endpoint = "http://127.0.0.1:" + address.port;
    const host = new HttpSignalingProvider({ endpoint, provisionToken: operator, allowLoopbackHttp: true });
    const peer = new HttpSignalingProvider({ endpoint, allowLoopbackHttp: true });
    const room = await host.create();
    const guest = await peer.join(room.join);
    await host.publish(room.owner, offer);
    assert.deepEqual(await peer.poll(guest), offer);
    await peer.publish(guest, answer);
    assert.deepEqual(await host.poll(room.owner), answer);
    await peer.close(guest);
    assert.ok(urls.every(url => url.startsWith(SIGNALING_BASE_PATH + "/") && !url.includes("?")));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
test("Worker entry forwards only exact HTTPS routes to fixed private DO and fails closed without binding/secret", async () => {
  const storage = new FakeAtomicStorage();
  let tx: SignalingTransaction | null = null;
  const cloudflareStorage = {
    transaction<T>(work: () => Promise<T>): Promise<T> {
      return storage.transaction(async inner => { tx = inner; try { return await work(); } finally { tx = null; } });
    },
    get<T>(key: string) { assert.ok(tx); return tx.get<T>(key); },
    put(key: string, value: unknown) { assert.ok(tx); return tx.put(key, value); },
    delete(key: string) { assert.ok(tx); return tx.delete(key); },
    getAlarm: () => storage.getAlarm(),
    setAlarm: (time: number) => storage.setAlarm(time),
    deleteAlarm: () => storage.deleteAlarm(),
  };
  const obj = new SignalMailboxDurableObject({ storage: cloudflareStorage }, { SIGNALING_OPERATOR_TOKEN: operator });
  const names: string[] = [];
  const env = { SIGNALING_OPERATOR_TOKEN: operator, SIGNALING_MAILBOX: {
    idFromName(name: string) { names.push(name); return name; },
    get(id: unknown) { assert.equal(id, "uap-signaling-v1"); return obj; },
  } };
  assert.equal((await worker.fetch(request("create", operator, {}), {})).status, 503);
  assert.equal((await worker.fetch(request("arbitrary", operator, {}), env)).status, 404);
  assert.equal((await worker.fetch(request("create", operator, {}, {}, "http://example.test/v1/signaling/create"), env)).status, 403);
  assert.equal(names.length, 0);
  const result = await worker.fetch(request("create", operator, {}), env);
  assert.equal(result.status, 201);
  assert.deepEqual(names, ["uap-signaling-v1"]);
  assert.equal(storage.data.size, 1);
});

import { prepareOwnerNegotiation, joinGuestNegotiation } from "../collaboration/peer-negotiation.js";
import { PeerDataSession } from "../collaboration/peer-data-channel.js";
class LocalWire extends EventTarget {
  label = "uap-peer-v1"; protocol = "uap-peer-v1"; ordered = true;
  maxRetransmits = null; maxPacketLifeTime = null; bufferedAmount = 0;
  readyState: RTCDataChannelState = "connecting";
  peer?: LocalWire;
  send(data: string) {
    assert.equal(this.readyState, "open");
    queueMicrotask(() => this.peer?.dispatchEvent(new MessageEvent("message", { data })));
  }
  open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed"; this.dispatchEvent(new Event("close"));
    queueMicrotask(() => this.peer?.close());
  }
}
class MockPeer extends EventTarget {
  iceGatheringState: RTCIceGatheringState = "complete";
  connectionState: RTCPeerConnectionState = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  wire = new LocalWire();
  peer?: MockPeer;
  createDataChannel() { return this.wire; }
  async createOffer() { return offer; }
  async createAnswer() { return answer; }
  async setLocalDescription(desc: RTCSessionDescriptionInit) { this.localDescription = desc; }
  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    if (desc.type === "offer") this.dispatchEvent(Object.assign(new Event("datachannel"), { channel: this.wire }));
    else {
      this.connectionState = "connected"; this.peer!.connectionState = "connected";
      this.wire.open(); this.peer!.wire.open();
    }
  }
  close() {
    this.connectionState = "closed"; this.wire.close(); this.dispatchEvent(new Event("connectionstatechange"));
  }
  rtc(): RTCPeerConnection { return this as unknown as RTCPeerConnection; }
}
test("actual peer-negotiation and encrypted message layer use HTTP signaling only over fake RTC transport", async () => {
  const storage = new FakeAtomicStorage(), handler = createSignalingHandler({ storage, operatorToken: operator });
  const host = makeClient(handler, operator), guest = makeClient(handler);
  const ownerRtc = new MockPeer(), guestRtc = new MockPeer();
  ownerRtc.peer = guestRtc; guestRtc.peer = ownerRtc;
  ownerRtc.wire.peer = guestRtc.wire; guestRtc.wire.peer = ownerRtc.wire;
  const invitation = createPeerInvitation("private_room");
  let ownerSession!: PeerDataSession, guestSession!: PeerDataSession;
  const received: string[] = [];
  const room = await prepareOwnerNegotiation({
    signaling: host.provider, rtcFactory: () => ownerRtc.rtc(), timeoutMs: 2000, pollIntervalMs: 100,
    onChannel: transport => {
      ownerSession = new PeerDataSession({ invitation, transport, role: "owner", onMessage: m => received.push(m.text) });
      ownerSession.start();
    },
  });
  const endpoint = joinGuestNegotiation(room.join, {
    signaling: guest.provider, rtcFactory: () => guestRtc.rtc(), timeoutMs: 2000, pollIntervalMs: 100,
    onChannel: transport => {
      guestSession = new PeerDataSession({ invitation, transport, role: "guest", onMessage: m => received.push(m.text) });
      guestSession.start();
    },
  });
  const [left, right] = await Promise.all([room.ready, endpoint]);
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(ownerSession.state, "ready"); assert.equal(guestSession.state, "ready");
    ownerSession.send("private AI result must never use signaling");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(received, ["private AI result must never use signaling"]);
    const bodies = [...host.calls, ...guest.calls].map(call => String(call.init?.body)).join("\n");
    for (const privateValue of [invitation, "private AI result must never use signaling"]) {
      assert.equal(bodies.includes(privateValue), false);
      assert.equal(storage.inspect().includes(privateValue), false);
    }
  } finally {
    ownerSession.close();
    await Promise.all([left.close(), right.close()]);
  }
  await assert.rejects(guest.provider.join(room.join));
});

test("non-close flood cannot monopolize close admission; invalid close remains bounded and missing auth is cheap", async () => {
  let now = 1_000_000;
  const storage = new FakeAtomicStorage();
  const handler = createSignalingHandler({
    storage, operatorToken: operator, now: () => now,
    maxRequestsPerTenSeconds: 2, maxCloseRequestsPerTenSeconds: 2,
  });
  const owner = await makeClient(handler, operator, () => now).provider.create();
  // A valid-format unauthorized ordinary request uses the last regular slot.
  assert.equal((await handler.fetch(request("poll", invalidToken, { connectionId: owner.owner.connectionId }))).status, 403);
  assert.equal((await handler.fetch(request("poll", owner.owner.token, { connectionId: owner.owner.connectionId }))).status, 429);
  const before = storage.transactions;
  // Missing/malformed auth is rejected without storage and cannot consume
  // reserved close budget.
  assert.equal((await handler.fetch(request("close", null, { connectionId: owner.owner.connectionId }))).status, 403);
  assert.equal((await handler.fetch(request("close", "bogus", { connectionId: owner.owner.connectionId }))).status, 403);
  assert.equal(storage.transactions, before);
  // Syntactically valid bogus close gets at most two expensive attempts.
  assert.equal((await handler.fetch(request("close", invalidToken, { connectionId: owner.owner.connectionId }))).status, 403);
  assert.equal((await handler.fetch(request("close", owner.owner.token, { connectionId: owner.owner.connectionId }))).status, 200);
  const after = storage.transactions;
  assert.equal((await handler.fetch(request("close", invalidToken, { connectionId: owner.owner.connectionId }))).status, 429);
  assert.equal(storage.transactions, after);
  assert.doesNotMatch(storage.inspect(), /ownerHash|guestHash/);
  now += 10_000;
  assert.equal((await handler.fetch(request("create", operator, {}))).status, 201);
});

test("network parser accepts only the bare Chromium extmap-allow-mixed flag, never arbitrary payload", () => {
  const chromiumOffer={...offer,sdp:offer.sdp.replace("a=group:BUNDLE 0\r\n","a=group:BUNDLE 0\r\na=extmap-allow-mixed\r\n")};
  assert.notEqual(chromiumOffer.sdp,offer.sdp);
  assert.deepEqual(cleanHttpSignal(chromiumOffer),chromiumOffer);
  for(const line of ["a=extmap-allow-mixed:private","a=extmap-allow-mixed extra","a=extmap-allow-mixed\r\na=extmap-allow-mixed"]) {
    const malformed={...chromiumOffer,sdp:chromiumOffer.sdp.replace("a=extmap-allow-mixed",line)};
    assert.throws(()=>cleanHttpSignal(malformed));
  }
});

test("Worker limits grant, revoke, create and join per client before forwarding, without consuming close admission", async () => {
  const keys: string[] = [];
  const forwarded: string[] = [];
  const env = {
    SIGNALING_OPERATOR_TOKEN: operator,
    SIGNALING_ALLOWED_ORIGIN: origin,
    SIGNAL_LIMIT: { async limit({ key }: { key: string }) { keys.push(key); return { success: false }; } },
    SIGNALING_MAILBOX: {
      idFromName: (name: string) => name,
      get: () => ({ async fetch(request: Request) {
        forwarded.push(new URL(request.url).pathname);
        return new Response(null, { status: 204 });
      } }),
    },
  };
  for (const route of ["grant", "revoke-grant", "create", "join", "close"]) {
    const response = await worker.fetch(new Request(base + "/" + route, {
      method: "POST", headers: { origin, "CF-Connecting-IP": "192.0.2.1" },
    }), env);
    assert.equal(response.status, route === "close" ? 204 : 429);
  }
  assert.deepEqual(keys, ["192.0.2.1", "192.0.2.1", "192.0.2.1", "192.0.2.1"]);
  assert.deepEqual(forwarded, [new URL(base + "/close").pathname]);
});

import { generateDeviceProofIdentity, signDeviceChallengeRequest, signDeviceGrantProof,
  type DeviceGrantChallenge } from "../collaboration/device-provisioning-proof.js";
import { APPROVAL_MS, DEVICE_KEY } from "../collaboration/device-enrollment.js";

function pilotFixture(limit = 8) {
  const storage = new FakeAtomicStorage();
  let time = 60_001;
  const start = () => createSignalingHandler({ storage, operatorToken: operator, allowedOrigin: origin,
    devicePilot: true, deviceOrigin: origin, now: () => time, maxGrantsPerMinute: limit });
  let handler = start();
  const call = (route: string, token: string, body: unknown = {}) => handler.fetch(request(route, token, body));
  async function enroll() {
    const {identity, privateKey} = await generateDeviceProofIdentity();
    const result = await call("enroll-device", operator, identity);
    assert.equal(result.status, 201);
    const {deviceId} = await result.json() as {deviceId: string};
    async function signed(issuedAt = time) {
      const token = "uapd1_" + await signDeviceChallengeRequest(privateKey, origin, deviceId, issuedAt);
      return () => call("device-challenge", token, {deviceId, issuedAt});
    }
    async function proof() {
      const challenge = await (await signed())();
      assert.equal(challenge.status, 201);
      const body = await challenge.json() as DeviceGrantChallenge;
      const auth = "uapd1_" + await signDeviceGrantProof(privateKey, body, origin, deviceId, time);
      return {body, auth, submit: () => call("device-grant", auth, body)};
    }
    return {deviceId, identity, privateKey, signed, proof, revoke: () => call("revoke-device", operator, {deviceId})};
  }
  return {storage, call, enroll, start, tick: (n = 1) => time += n, restart: () => handler = start()};
}

test("device pilot requires explicit flag, target, edge admission and operator approval", async () => {
  const f = pilotFixture(), keys = await generateDeviceProofIdentity();
  const off = createSignalingHandler({storage: f.storage, operatorToken: operator, deviceOrigin: origin});
  for (const route of ["enroll-device", "revoke-device", "device-challenge", "device-grant"]) {
    assert.equal((await off.fetch(request(route,operator,{}))).status,404);
    const env = {SIGNALING_OPERATOR_TOKEN:operator, SIGNALING_DEVICE_ORIGIN:origin,
      SIGNALING_DEVICE_PILOT:"staging", SIGNALING_MAILBOX:{idFromName:()=>1,get:()=>f.start()}};
    assert.equal((await worker.fetch(request(route,operator,{}),env)).status,404);
    assert.equal((await worker.fetch(request(route,operator,{}),{...env,SIGNAL_LIMIT:{limit:async()=>({success:false})}})).status,429);
  }
  assert.equal(f.storage.transactions,0);
  assert.equal((await f.call("enroll-device",invalidToken,keys.identity)).status,403);
  const curve = await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-384"},false,["sign","verify"]);
  const other = Buffer.from(await crypto.subtle.exportKey("spki",curve.publicKey)).toString("base64url");
  for (const spki of [other, keys.identity.spki+"=", "bad"]) {
    assert.equal((await f.call("enroll-device",operator,{...keys.identity,spki})).status,403);
  }
  assert.equal((await f.call("enroll-device",operator,{...keys.identity,fingerprint:"0".repeat(64)})).status,403);
  const d = await f.enroll();
  assert.equal((await f.call("enroll-device",operator,d.identity)).status,403);
  assert.equal((await f.call("revoke-device",invalidToken,{deviceId:d.deviceId})).status,403);
  for(let i=1;i<8;i++) await f.enroll();
  assert.equal((await f.call("enroll-device",operator,keys.identity)).status,429);
});

test("signed device request and exact proof survive restart, deny tampering, race and replay",async()=>{
  const f = pilotFixture(), d = await f.enroll(), other = await generateDeviceProofIdentity();
  const at = f.tick(), fields = {deviceId:d.deviceId,issuedAt:at};
  for (const [key,target] of [[other.privateKey,origin],[d.privateKey,"https://wrong.test"]] as const) {
    const auth = "uapd1_"+await signDeviceChallengeRequest(key,target,d.deviceId,at);
    assert.equal((await f.call("device-challenge",auth,fields)).status,403);
  }
  assert.equal((await f.call("device-challenge",operator,fields)).status,403);
  const replay = await d.signed();
  const p = await d.proof();
  f.tick();
  assert.equal((await (await d.signed())()).status,403);
  f.restart();
  for (const delta of [{expiresAt:p.body.expiresAt+1},{nonce:operator},{origin:"https://wrong.test"},
      {deviceId:"a".repeat(32)},{action:"create"},{extra:"redacted"}]) {
    assert.equal((await f.call("device-grant",p.auth,{...p.body,...delta})).status,403);
  }
  const wrong = "uapd1_"+await signDeviceGrantProof(other.privateKey,p.body,origin,d.deviceId,f.tick());
  assert.equal((await f.call("device-grant",wrong,p.body)).status,403);
  f.storage.failKey = DEVICE_KEY;
  const failed = await p.submit();
  assert.equal(failed.status,503);
  assert.doesNotMatch(await failed.text(),/private/);
  assert.equal(f.storage.data.has("signaling-create-grants-v1"),false);
  f.storage.failKey = "";
  const pair = await Promise.all([p.submit(),f.start().fetch(request("device-grant",p.auth,p.body))]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[201,403]);
  const {grant} = await pair.find(r=>r.ok)!.json() as {grant:string};
  assert.equal((await replay()).status,403);
  assert.equal((await p.submit()).status,403);
  for(const secret of [grant,operator,p.auth,p.body.nonce]) assert.ok(!f.storage.inspect().includes(secret));
  const rooms = await Promise.all([f.call("create",grant),f.call("create",grant)]);
  assert.deepEqual(rooms.map(r=>r.status).sort(),[201,403]);
});

test("revoke retires only its pending proof and unused grants, preserving legacy v1 and active room",async()=>{
  const f = pilotFixture();
  const legacy = createSignalingHandler({storage:f.storage,operatorToken:operator,now:()=>60_001});
  const old = await (await legacy.fetch(request("grant",operator,{}))).json() as {grant:string};
  const a = await f.enroll(), b = await f.enroll();
  const issue = async(d:typeof a) => {
    f.tick();
    const result = await (await d.proof()).submit();
    assert.equal(result.status,201);
    return (await result.json() as {grant:string}).grant;
  };
  const used = await issue(a);
  const room = await (await f.call("create",used)).json() as {join:{ticket:string;connectionId:string}};
  const unused = await issue(a), separate = await issue(b);
  f.tick(60_000);
  const pending = await a.proof();
  f.storage.failKey = DEVICE_KEY;
  const before = f.storage.inspect();
  assert.equal((await a.revoke()).status,503);
  assert.equal(f.storage.inspect(),before);
  f.storage.failKey = "";
  assert.equal((await a.revoke()).status,200);
  f.restart();
  assert.equal((await pending.submit()).status,403);
  assert.equal((await f.call("create",unused)).status,403);
  assert.equal((await f.call("join",room.join.ticket,{connectionId:room.join.connectionId})).status,200);
  for(const grant of [old.grant,separate]) assert.equal((await f.call("create",grant)).status,201);
});

test("device and shared grant budgets persist across restart, alarm prunes nonce and approval",async()=>{
  const f = pilotFixture(2), a = await f.enroll();
  f.tick(30_000);
  assert.equal((await f.call("grant",operator)).status,201);
  assert.equal((await (await a.proof()).submit()).status,201);
  f.tick();
  const second = await a.proof();
  assert.equal((await second.submit()).status,429);
  f.tick(30_000);
  f.restart();
  assert.equal((await second.submit()).status,201);
  assert.equal((await (await a.signed())()).status,429);
  f.tick(60_000);
  const stale = await a.signed();
  const proof = await a.proof();
  f.tick(-1);
  assert.ok(!(await proof.submit()).ok);
  f.tick(60_001);
  assert.equal((await proof.submit()).status,403);
  await f.start().alarm();
  assert.ok(!f.storage.inspect().includes(proof.body.nonce));
  assert.equal((await stale()).status,403);
  f.tick(APPROVAL_MS);
  await f.start().alarm();
  assert.equal(f.storage.data.has(DEVICE_KEY),false);
  f.storage.data.set(DEVICE_KEY,{schemaVersion:2,devices:[]});
  assert.equal((await f.call("enroll-device",operator,a.identity)).status,503);
});

test("device grant rechecks approval revision after snapshot and before issuing",async()=>{
  const f = pilotFixture(), d = await f.enroll(), p = await d.proof();
  const original = f.storage.transaction.bind(f.storage);
  let first = true;
  f.storage.transaction = async work => {
    const result = await original(work);
    if (first) {
      first = false;
      const registry = f.storage.data.get(DEVICE_KEY) as {devices:Array<{revision:string}>};
      registry.devices[0].revision = "e".repeat(32);
    }
    return result;
  };
  assert.equal((await p.submit()).status,403);
  assert.equal(f.storage.data.has("signaling-create-grants-v1"),false);
});

test("rolling hourly quota and daily approval cap survive ledger pruning",async()=>{
  const f = pilotFixture(), d = await f.enroll();
  for(let hour=0;hour<4;hour++){
    for(let i=0;i<6;i++){
      if(i) f.tick(60_000);
      assert.equal((await (await d.proof()).submit()).status,201);
    }
    f.tick(60_000);
    f.restart();
    await f.start().alarm();
    assert.equal((await (await d.signed())()).status,429);
    f.tick(54*60_000);
  }
  assert.equal((await (await d.signed())()).status,429);
});

test("device grant cannot outlive approval even when the alarm is late",async()=>{
  const f = pilotFixture(), d = await f.enroll();
  const end = f.tick(APPROVAL_MS-60_000)+60_000;
  const issued = await (await d.proof()).submit();
  assert.equal(issued.status,201);
  const {grant,expiresAt} = await issued.json() as {grant:string;expiresAt:number};
  assert.equal(expiresAt,end);
  f.tick(60_000);
  assert.equal((await f.call("create",grant)).status,403);
});
