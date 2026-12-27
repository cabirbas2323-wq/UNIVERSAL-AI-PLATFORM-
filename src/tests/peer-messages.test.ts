import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { MessageChannel } from "node:worker_threads";
import { createPeerInvitation, PeerHandshake } from "../collaboration/peer-messages.js";

function pair(code = createPeerInvitation("room_test")) {
  const owner = new PeerHandshake(code, "owner");
  const guest = new PeerHandshake(code, "guest");
  const ownerHello = owner.hello(), guestHello = guest.hello();
  return { owner: owner.complete(guestHello), guest: guest.complete(ownerHello), ownerHello, guestHello };
}

test("two peers exchange encrypted display-only messages over an ordered MessagePort", async () => {
  const { owner, guest } = pair();
  const { port1, port2 } = new MessageChannel();
  try {
    const raw = "Synthetic Türkçe peer message 🔒";
    const incoming = once(port2, "message");
    const frame = owner.seal(raw);
    assert.equal(JSON.stringify(frame).includes(raw), false);
    assert.deepEqual(Object.keys(frame).sort(), ["ciphertext", "roomId", "sender", "seq", "tag", "v"]);
    port1.postMessage(frame);
    assert.deepEqual(guest.open((await incoming)[0]), { kind: "message", text: raw });
    const reply = once(port1, "message");
    port2.postMessage(guest.seal("Reply"));
    assert.deepEqual(owner.open((await reply)[0]), { kind: "message", text: "Reply" });
    const later = owner.seal("Second");
    assert.equal(later.seq, 2);
    assert.deepEqual(guest.open(later), { kind: "message", text: "Second" });
  } finally {
    owner.close(); guest.close(); port1.close(); port2.close();
  }
});

test("invite is high entropy, bounded, expires, and never appears in the hello", () => {
  const now = 1_000_000;
  const code = createPeerInvitation("room_test", now);
  const other = createPeerInvitation("room_test", now);
  assert.notEqual(code, other);
  const decoded = JSON.parse(Buffer.from(code.slice(5), "base64url").toString());
  assert.equal(Buffer.from(decoded.secret, "base64url").length, 32);
  const owner = new PeerHandshake(code, "owner", now);
  const hello = owner.hello();
  assert.equal(JSON.stringify(hello).includes(decoded.secret), false);
  assert.equal(JSON.stringify(hello).includes(code), false);
  const guest = new PeerHandshake(code, "guest", now);
  assert.throws(() => owner.complete(guest.hello(), now + 15 * 60_000));
  assert.throws(() => new PeerHandshake(code, "guest", now + 15 * 60_000));
  assert.throws(() => new PeerHandshake("uap1.invalid!", "owner", now));
  assert.throws(() => new PeerHandshake("uap1." + "a".repeat(513), "owner", now));
  assert.throws(() => createPeerInvitation("../../other", now));
});

test("handshake rejects wrong room, wrong secret, reflected role and tampered proof", () => {
  const code = createPeerInvitation("room_test");
  const owner = new PeerHandshake(code, "owner");
  const guest = new PeerHandshake(code, "guest");
  const hello = guest.hello();
  assert.throws(() => owner.complete(owner.hello()));
  assert.throws(() => owner.complete({ ...hello, roomId: "other" }));
  assert.throws(() => owner.complete({ ...hello, proof: Buffer.alloc(32).toString("base64url") }));
  assert.throws(() => owner.complete(new PeerHandshake(createPeerInvitation("room_test"), "guest").hello()));
  assert.throws(() => owner.complete({ ...hello, command: "invalid" }));
  const ownerHello = owner.hello();
  const left = owner.complete(hello);
  const right = guest.complete(ownerHello);
  assert.throws(() => owner.complete(hello));
  assert.throws(() => owner.hello());
  left.close(); right.close();
});

test("unauthenticated, reflected, out-of-order and replayed packets never advance receive state", () => {
  const { owner, guest } = pair();
  const first = owner.seal("First"), second = owner.seal("Second");
  assert.throws(() => guest.open(second));
  assert.throws(() => owner.open(first));
  assert.throws(() => guest.open({ ...first, roomId: "other" }));
  assert.throws(() => guest.open({ ...first, seq: 1.1 }));
  assert.throws(() => guest.open({ ...first, ciphertext: Buffer.from("tampered").toString("base64url") }));
  assert.throws(() => guest.open({ ...first, tag: Buffer.alloc(16).toString("base64url") }));
  assert.throws(() => guest.open({ ...first, method: "tools/call" }));
  assert.throws(() => guest.open({ ...first, ciphertext: "a".repeat(40000) }));
  assert.deepEqual(guest.open(first), { kind: "message", text: "First" });
  assert.throws(() => guest.open(first));
  assert.deepEqual(guest.open(second), { kind: "message", text: "Second" });
  owner.close(); guest.close();
  assert.throws(() => owner.seal("closed"));
  assert.throws(() => guest.open(second));
});

test("fresh handshakes separate keys and reject prior-connection frames", () => {
  const code = createPeerInvitation("room_test");
  const previous = pair(code);
  const oldFrame = previous.owner.seal("previous");
  const fresh = pair(code);
  const newFrame = fresh.owner.seal("fresh");
  assert.notEqual(newFrame.ciphertext, oldFrame.ciphertext);
  assert.throws(() => fresh.guest.open(oldFrame));
  assert.deepEqual(fresh.guest.open(newFrame), { kind: "message", text: "fresh" });
  // A replayed authenticated hello cannot recreate the original key because the
  // new local nonce differs. An authenticated frame confirms actual peer liveness.
  const another = new PeerHandshake(code, "guest");
  const incomplete = another.complete(previous.ownerHello);
  assert.throws(() => incomplete.open(oldFrame));
  for (const channel of [previous.owner, previous.guest, fresh.owner, fresh.guest, incomplete]) channel.close();
});

test("messages accept only bounded text; command-shaped text remains inert display data", () => {
  const { owner, guest } = pair();
  assert.throws(() => owner.seal({ kind: "command", method: "tools/call" } as unknown as string));
  assert.throws(() => owner.seal(""));
  assert.throws(() => owner.seal(" ".repeat(20)));
  assert.throws(() => owner.seal("x".repeat(4001)));
  const text = JSON.stringify({ method: "tools/call", arbitrary: "not executable" });
  assert.deepEqual(guest.open(owner.seal(text)), { kind: "message", text });
  assert.deepEqual(guest.open(owner.seal("ü".repeat(4000))), { kind: "message", text: "ü".repeat(4000) });
  owner.close(); guest.close();
});
