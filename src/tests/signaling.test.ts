import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySignalingProvider, type SignalDescription } from "../collaboration/signaling.js";
import { createPeerInvitation, PeerHandshake } from "../collaboration/peer-messages.js";

function sdp(id: string): string {
  return [
    "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
    "a=ice-ufrag:" + id, "a=ice-pwd:" + "a".repeat(24),
    "a=fingerprint:sha-256 " + Array.from({length: 32}, () => "AA").join(":"),
    "a=sctp-port:5000", "a=mid:0", "",
  ].join("\r\n");
}
const offer: SignalDescription = { type: "offer", sdp: sdp("abcd") };
const answer: SignalDescription = { type: "answer", sdp: sdp("efgh") };

test("signaling mailbox exchanges one data-channel offer and answer, not room messages", async () => {
  const provider = new InMemorySignalingProvider();
  const connection = await provider.create();
  // The encryption invitation is generated independently and never goes to the signaling provider.
  const invitation = createPeerInvitation("room_test");
  assert.equal(JSON.stringify(connection).includes(invitation), false);
  await provider.publish(connection.owner, offer);
  await provider.publish(connection.owner, offer);
  assert.equal(await provider.poll(connection.owner), null);
  const guest = await provider.join(connection.join);
  assert.notEqual(guest.token, connection.owner.token);
  assert.notEqual(guest.token, connection.join.ticket);
  assert.deepEqual(await provider.poll(guest), offer);
  await provider.publish(guest, answer);
  await provider.publish(guest, answer);
  assert.deepEqual(await provider.poll(connection.owner), answer);
  assert.deepEqual(await provider.poll(guest), offer);
  // Independent message handshake remains separate from SDP exchange.
  const a = new PeerHandshake(invitation, "owner"), b = new PeerHandshake(invitation, "guest");
  const ah = a.hello(), bh = b.hello();
  const left = a.complete(bh), right = b.complete(ah);
  assert.deepEqual(right.open(left.seal("private display text")), { kind: "message", text: "private display text" });
  assert.equal(JSON.stringify(await provider.poll(guest)).includes("private display text"), false);
  left.close(); right.close();
  await provider.close(guest);
  await assert.rejects(provider.poll(connection.owner));
});

test("joining is one time and capabilities are role- and connection-scoped", async () => {
  const provider = new InMemorySignalingProvider();
  const a = await provider.create(), b = await provider.create();
  await assert.rejects(provider.join({ connectionId: b.join.connectionId, ticket: a.join.ticket }));
  await assert.rejects(provider.poll({ connectionId: a.owner.connectionId, token: a.join.ticket }));
  await assert.rejects(provider.poll({ connectionId: a.owner.connectionId, token: b.owner.token }));
  const results = await Promise.allSettled([provider.join(a.join), provider.join(a.join)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
  const joined = results.find(result => result.status === "fulfilled");
  assert.ok(joined && joined.status === "fulfilled");
  const guest = joined.value;
  await assert.rejects(provider.publish(guest, answer)); // no offer yet
  await assert.rejects(provider.publish(guest, offer));
  await assert.rejects(provider.publish(a.owner, answer));
  await provider.publish(a.owner, offer);
  await assert.rejects(provider.publish(a.owner, { type: "offer", sdp: sdp("zzzz") }));
  await provider.publish(guest, answer);
  await assert.rejects(provider.publish(guest, { type: "answer", sdp: sdp("yyyy") }));
  await assert.rejects(provider.close({ connectionId: b.owner.connectionId, token: guest.token }));
  assert.equal(await provider.poll(b.owner), null);
});

test("reject arbitrary messages, encrypted frames, secret fields and non-data-channel SDP", async () => {
  const provider = new InMemorySignalingProvider();
  const { owner } = await provider.create();
  const invite = createPeerInvitation("room_test");
  const a = new PeerHandshake(invite, "owner"), b = new PeerHandshake(invite, "guest");
  const ah = a.hello(), bh = b.hello(), left = a.complete(bh), right = b.complete(ah);
  for (const invalid of [
    { type: "message", text: "not signaling" },
    { ...offer, invitation: invite },
    { ...offer, credentials: "not permitted" },
    { ...offer, sdp: "arbitrary text" },
    { ...offer, sdp: offer.sdp + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" },
    { ...offer, sdp: offer.sdp.replace("application 9", "application 99999") },
    { ...offer, sdp: offer.sdp.replace("sctp-port:5000", "sctp-port:99999") },
    { ...offer, sdp: offer.sdp.replace("a=ice-pwd:", "a=not-ice-pwd:") },
    { ...offer, sdp: offer.sdp + "a=" + "a".repeat(20_000) },
    left.seal("encrypted chat must not be sent here"),
  ]) await assert.rejects(provider.publish(owner, invalid as SignalDescription));
  await provider.publish(owner, offer); // failed input did not poison the slot
  left.close(); right.close();
});

test("mailbox TTL, close and connection cap bound the in-memory state", async () => {
  let now = 1_000_000;
  const provider = new InMemorySignalingProvider({ now: () => now, maxConnections: 1 });
  const first = await provider.create();
  await assert.rejects(provider.create());
  const guest = await provider.join(first.join);
  await provider.publish(first.owner, offer);
  now = first.expiresAt;
  await assert.rejects(provider.poll(guest));
  await assert.rejects(provider.publish(first.owner, offer));
  await assert.rejects(provider.join(first.join));
  const second = await provider.create();
  assert.notEqual(first.owner.connectionId, second.owner.connectionId);
  await provider.close(second.owner);
  const third = await provider.create();
  assert.notEqual(second.owner.connectionId, third.owner.connectionId);
  assert.throws(() => new InMemorySignalingProvider({ maxConnections: 1000 }));
});
