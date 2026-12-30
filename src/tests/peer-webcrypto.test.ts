import assert from "node:assert/strict";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { createPeerInvitation, PeerHandshake, type PeerRole } from "../collaboration/peer-messages.js";
import { BrowserPeerHandshake, createBrowserPeerInvitation, matchesBrowserPeerInvitationRoom } from "../collaboration/peer-webcrypto.js";
const crypto = webcrypto as unknown as Crypto;

async function pair(browserRole: PeerRole, code = createPeerInvitation("interop")) {
  const node = new PeerHandshake(code, browserRole === "owner" ? "guest" : "owner");
  const browser = new BrowserPeerHandshake(code, browserRole, Date.now(), crypto);
  const nh = node.hello(), bh = await browser.hello();
  return { node: node.complete(bh), browser: await browser.complete(nh), nodeHello: nh, browserHello: bh };
}
test("browser Web Crypto v1 interoperates both directions with Node v1, for either role and invitation generator", async () => {
  for (const browserRole of ["owner", "guest"] as const) {
    for (const invite of [createPeerInvitation("interop"), createBrowserPeerInvitation("interop", Date.now(), crypto)]) {
      const p = await pair(browserRole, invite);
      const text = "Türkçe mesaj 🔒 \\n newline";
      const browserFrame = await p.browser.seal(text);
      assert.equal(browserFrame.sender, browserRole);
      assert.deepEqual(p.node.open(browserFrame), { kind: "message", text });
      const nodeFrame = p.node.seal("Node -> browser");
      assert.deepEqual(await p.browser.open(nodeFrame), { kind: "message", text: "Node -> browser" });
      const later = await p.browser.seal("x".repeat(4000));
      assert.equal(later.seq, 2);
      assert.equal(p.node.open(later).text.length, 4000);
      p.node.close(); p.browser.close();
    }
  }
});
test("v1 confirmation and close packets interoperate without allowing command-shaped display data to become controls", async () => {
  const p = await pair("guest");
  const confirm = await p.browser.sealControl("confirm");
  assert.throws(() => p.node.open(confirm));
  assert.deepEqual(p.node.openPacket(confirm), { kind: "control", operation: "confirm" });
  const next = p.node.sealControl("confirm");
  await assert.rejects(p.browser.open(next));
  assert.deepEqual(await p.browser.openPacket(next), { kind: "control", operation: "confirm" });
  assert.deepEqual(await p.browser.openPacket(p.node.seal('{"kind":"control","operation":"close"}')), {
    kind: "message", text: '{"kind":"control","operation":"close"}',
  });
  assert.deepEqual(p.node.openPacket(await p.browser.sealControl("close")), { kind: "control", operation: "close" });
  assert.deepEqual(await p.browser.openPacket(p.node.sealControl("close")), { kind: "control", operation: "close" });
  p.browser.close(); p.node.close();
});
test("browser rejects tampered, wrong role/room, out-of-order and replayed frames without consuming valid sequence", async () => {
  const p = await pair("guest");
  const first = p.node.seal("first"), second = p.node.seal("second");
  for (const invalid of [
    { ...first, roomId: "another" }, { ...first, seq: 1.2 },
    { ...first, sender: "guest" }, { ...first, ciphertext: "AAAA" },
    { ...first, tag: "A".repeat(22) }, { ...first, extra: true },
    { ...first, ciphertext: "x".repeat(33_000) }, second,
  ]) await assert.rejects(p.browser.open(invalid));
  assert.deepEqual(await p.browser.open(first), { kind: "message", text: "first" });
  await assert.rejects(p.browser.open(first));
  assert.deepEqual(await p.browser.open(second), { kind: "message", text: "second" });
  const text = await p.browser.seal("test");
  assert.throws(() => p.node.open({ ...text, tag: "A".repeat(22) }));
  assert.equal(p.node.open(text).text, "test");
  p.browser.close(); p.node.close();
});
test("browser single-use handshake rejects wrong invite, role, expiry, proof and abort during async operations", async () => {
  const now = 1_000_000;
  const invite = createBrowserPeerInvitation("interop", now, crypto);
  assert.ok(matchesBrowserPeerInvitationRoom(invite, "interop", now));
  assert.equal(matchesBrowserPeerInvitationRoom(invite, "other", now), false);
  assert.equal(matchesBrowserPeerInvitationRoom(invite, "interop", now + 15 * 60_000), false);
  const owner = new BrowserPeerHandshake(invite, "owner", now, crypto);
  const guest = new PeerHandshake(invite, "guest", now);
  const gh = guest.hello(), oh = await owner.hello();
  await assert.rejects(owner.complete(oh, now));
  await assert.rejects(owner.complete({ ...gh, proof: "A".repeat(43) }, now));
  await assert.rejects(owner.complete({ ...gh, roomId: "other" }, now));
  await assert.rejects(owner.complete(gh, now + 15 * 60_000));
  const wrong = new PeerHandshake(createPeerInvitation("interop", now), "guest", now);
  await assert.rejects(owner.complete(wrong.hello(), now));
  const browser = await owner.complete(gh, now), node = guest.complete(oh, now);
  await assert.rejects(owner.hello()); await assert.rejects(owner.complete(gh, now));
  browser.close(); node.close(); wrong.abort();
  const aborted = new BrowserPeerHandshake(invite, "owner", now, crypto);
  const pending = aborted.hello();
  await assert.rejects(aborted.hello());
  aborted.abort(); await assert.rejects(pending);
  await assert.rejects(aborted.complete(gh, now));
});
test("browser refuses concurrent encrypt/decrypt operations so nonce/receive order never overlaps; close invalidates pending work", async () => {
  const p = await pair("owner");
  const f1 = p.browser.seal("one");
  await assert.rejects(p.browser.seal("two concurrently"));
  const first = await f1;
  assert.equal(first.seq, 1);
  assert.equal(p.node.open(first).text, "one");
  const f2 = await p.browser.seal("two");
  assert.equal(f2.seq, 2);
  assert.equal(p.node.open(f2).text, "two");
  const n1 = p.node.seal("incoming one"), n2 = p.node.seal("incoming two");
  const pending = p.browser.open(n1);
  await assert.rejects(p.browser.open(n2));
  assert.equal((await pending).text, "incoming one");
  assert.equal((await p.browser.open(n2)).text, "incoming two");
  const f3 = p.browser.seal("retire");
  const n3 = p.browser.open(p.node.seal("retire"));
  // Attach both independent rejection observers before close invalidates
  // pending WebCrypto work; under Node 22 the second operation can reject
  // while the first assertion is still awaiting its result.
  const retiredSeal=assert.rejects(f3), retiredOpen=assert.rejects(n3);
  p.browser.close();
  await Promise.all([retiredSeal,retiredOpen]);
  await assert.rejects(p.browser.seal("closed"));
  p.node.close();
});
test("new browser handshake nonces separate prior channel keys even after replayed hello", async () => {
  const invite = createPeerInvitation("interop");
  const old = await pair("guest", invite), fresh = await pair("guest", invite);
  const prior = old.node.seal("old");
  await assert.rejects(fresh.browser.open(prior));
  assert.equal((await fresh.browser.open(fresh.node.seal("new"))).text, "new");
  const replay = new BrowserPeerHandshake(invite, "guest", Date.now(), crypto);
  const unconfirmed = await replay.complete(old.nodeHello);
  await assert.rejects(unconfirmed.open(prior));
  for (const p of [old, fresh]) { p.node.close(); p.browser.close(); }
  unconfirmed.close();
});
