import assert from "node:assert/strict";
import test from "node:test";
import {
  BrowserPeerHandshake,
  createBrowserPeerInvitation,
  type SharingScope,
} from "../collaboration/peer-webcrypto.js";

async function pair() {
  const pair = "pair-1",
    code = createBrowserPeerInvitation(pair);
  const a = new BrowserPeerHandshake(code, "owner"),
    b = new BrowserPeerHandshake(code, "guest");
  const [ah, bh] = await Promise.all([a.hello(), b.hello()]);
  const owner = await a.complete(bh),
    guest = await b.complete(ah);
  const revoke = new AbortController();
  const scope: SharingScope = {
    pair,
    group: "group-1234567890123456",
    member: "misafir-1",
    epoch: 3,
    expires: Date.now() + 60000,
    membership: revoke.signal,
  };
  return { owner, guest, scope, revoke };
}
async function active() {
  const p = await pair();
  const a = p.owner.experimentalSharing(p.scope),
    b = p.guest.experimentalSharing({
      ...p.scope,
      membership: new AbortController().signal,
    });
  await assert.rejects(b.request("no", true));
  await assert.rejects(a.offer(false as true));
  assert.equal((await b.receive(await a.offer(true))).step, "offer");
  await assert.rejects(b.request("no", true));
  await assert.rejects(b.accept(false as true));
  await a.receive(await b.accept(true));
  await assert.rejects(b.request("no", true));
  await assert.rejects(a.confirm(false as true));
  await b.receive(await a.confirm(true));
  return { ...p, a, b };
}
test("explicit v2 consent, dedicated binding, direction, bounded requests and encrypted replay", async () => {
  const { owner, guest, a, b } = await active();
  await assert.rejects(a.request("no", true));
  await assert.rejects(b.request("no", false as true));
  await assert.rejects(guest.seal("private"));
  const frame = await b.request("ü".repeat(1024), true);
  await assert.rejects(owner.openPacket(frame));
  const received = await a.receive(frame);
  assert.equal(received.member, "misafir-1");
  assert.equal(received.text, "ü".repeat(1024));
  assert.equal(received.step, "request");
  assert.equal(received.v, 2);
  await assert.rejects(a.receive(frame));
  assert.ok(owner.closed);
  b.revoke();
});
test("legacy never upgrades, including valid-looking sharing text, or accepts v2", async () => {
  const p = await pair();
  const text = '/all {"kind":"sharing","step":"request","v":2}';
  assert.deepEqual(await p.owner.open(await p.guest.seal(text)), {
    kind: "message",
    text,
  });
  assert.throws(() => p.owner.experimentalSharing(p.scope));
  const q = await pair();
  await assert.rejects(
    q.guest.openPacket(await q.owner.experimentalSharing(q.scope).offer(true)),
  );
  const r = await pair();
  await assert.rejects(
    r.owner.experimentalSharing(r.scope).receive(await r.guest.seal(text)),
  );
  const t = await pair();
  await assert.rejects(
    t.guest.experimentalSharing(t.scope).receive(await t.owner.seal(text)),
  );
  assert.ok(t.guest.closed);
});
test("authenticated scope mismatch, wrong connection, tamper and expired capability fail closed", async () => {
  for (const mismatch of [
    { group: "group-9999999999999999" },
    { member: "misafir-2" },
    { epoch: 4 },
    { expires: Date.now() + 30000 },
  ]) {
    const p = await pair();
    const offer = await p.owner.experimentalSharing(p.scope).offer(true);
    await assert.rejects(
      p.guest.experimentalSharing({ ...p.scope, ...mismatch }).receive(offer),
    );
    assert.ok(p.guest.closed);
  }
  const p = await pair(),
    q = await pair();
  assert.throws(() =>
    p.owner.experimentalSharing({ ...p.scope, pair: "elsewhere" }),
  );
  assert.throws(() =>
    p.owner.experimentalSharing({ ...p.scope, expires: Date.now() }),
  );
  const offer = await p.owner.experimentalSharing(p.scope).offer(true);
  await assert.rejects(q.guest.experimentalSharing(p.scope).receive(offer));
  await assert.rejects(
    p.guest
      .experimentalSharing(p.scope)
      .receive({ ...offer, tag: "X".repeat(22) }),
  );
});
test("revocation invalidates in-flight receive, oversized and excessive requests retire capability", async () => {
  const p = await active();
  const waiting = p.a.receive(await p.b.request("private", true));
  p.revoke.abort();
  await assert.rejects(waiting);
  assert.ok(p.owner.closed);
  const q = await active();
  await assert.rejects(q.b.request("ü".repeat(1025), true));
  assert.ok(q.guest.closed);
  const r = await active();
  for (let i = 0; i < 5; i++) await r.a.receive(await r.b.request("ok", true));
  await assert.rejects(r.b.request("too many", true));
  assert.ok(r.guest.closed);
});

test("live scope expires without fallback, parallel consent cannot race", async (t) => {
  const p = await pair();
  const owner = p.owner.experimentalSharing(p.scope);
  const guest = p.guest.experimentalSharing(p.scope);
  const first = owner.offer(true);
  await assert.rejects(owner.offer(true));
  await guest.receive(await first);
  await owner.receive(await guest.accept(true));
  await guest.receive(await owner.confirm(true));
  const frame = await guest.request("one", true);
  t.mock.timers.enable({ apis: ["Date"], now: p.scope.expires });
  await assert.rejects(owner.receive(frame));
  await assert.rejects(guest.request("two", true));
  assert.ok(p.owner.closed && p.guest.closed);
  await assert.rejects(p.guest.seal("legacy"));
});

test("dedicated trio refuses v2, wrong role, duplicate delivery, altered epoch and old session", async () => {
  const old = await pair(),
    scope = { ...old.scope, member: "slot1" };
  const offer = await old.owner.experimentalSharing(scope).offer(true);
  await assert.rejects(old.guest.experimentalTrio(scope).receive(offer));
  for (const changed of [{ epoch: 4 }, { member: "slot2" }]) {
    const t = await pair(),
      s = { ...t.scope, member: "slot1" };
    await assert.rejects(
      t.guest
        .experimentalTrio({ ...s, ...changed })
        .receive(await t.owner.experimentalTrio(s).offer(true)),
    );
  }
  const t = await pair(),
    s = { ...t.scope, member: "slot1" };
  const a = t.owner.experimentalTrio(s),
    b = t.guest.experimentalTrio(s);
  await assert.rejects(a.deliver("early", "owner", true));
  await b.receive(await a.offer(true));
  await a.receive(await b.accept(true));
  await b.receive(await a.confirm(true));
  await assert.rejects(b.deliver("spoof", "owner", true));
  await assert.rejects(a.request("spoof", true));
  const frame = await b.request("/all literal", true);
  const request = await a.receive(frame);
  assert.equal(request.v, 3);
  assert.equal(request.member, "slot1");
  const delivery = await a.deliver("test", "other", true);
  assert.equal((await b.receive(delivery)).step, "other-post");
  await assert.rejects(b.receive(delivery));
  await assert.rejects(a.receive(frame));
  assert.ok(t.owner.closed && t.guest.closed);
});

test("trio revoke during active delivery invalidates keys and no private fallback remains", async () => {
  const p = await pair();
  const s = { ...p.scope, member: "slot2" };
  const owner = p.owner.experimentalTrio(s),
    guest = p.guest.experimentalTrio(s);
  await guest.receive(await owner.offer(true));
  await owner.receive(await guest.accept(true));
  await guest.receive(await owner.confirm(true));
  const inFlight = guest.receive(await owner.deliver("abort", "other", true));
  p.revoke.abort();
  await assert.rejects(inFlight);
  await assert.rejects(guest.request("late", true));
  await assert.rejects(p.owner.seal("private"));
  assert.ok(p.owner.closed && p.guest.closed);
});

test("trio rejects legacy text on the actual guest to owner direction and rejects expired admission", async () => {
  const p = await pair();
  const scope = { ...p.scope, member: "slot2" };
  assert.throws(() =>
    p.owner.experimentalTrio({ ...scope, expires: Date.now() - 5 }),
  );
  const owner = p.owner.experimentalTrio(scope);
  await owner.offer(true);
  const frame = await p.guest.seal(
    JSON.stringify({ v: 3, kind: "sharing", step: "accept" }),
  );
  await assert.rejects(owner.receive(frame));
  assert.ok(p.owner.closed);
});
