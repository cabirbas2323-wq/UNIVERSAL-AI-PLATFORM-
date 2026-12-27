import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createPeerInvitation, PeerHandshake } from "../collaboration/peer-messages.js";
import {
  PeerDataSession, PEER_DATA_CHANNEL_LABEL, PEER_DATA_CHANNEL_PROTOCOL,
  type PeerDataTransport, type PeerCloseReason,
} from "../collaboration/peer-data-channel.js";

// In-process RTCDataChannel-compatible double. Real WebRTC ICE/DTLS/SCTP is
// not exercised here. A send is queued on an ordered channel, as RTC does.
class Endpoint extends EventTarget implements PeerDataTransport {
  label = PEER_DATA_CHANNEL_LABEL;
  protocol = PEER_DATA_CHANNEL_PROTOCOL;
  ordered = true;
  maxPacketLifeTime: number | null = null;
  maxRetransmits: number | null = null;
  readyState: PeerDataTransport["readyState"] = "connecting";
  bufferedAmount = 0;
  peer?: Endpoint;
  sent: string[] = [];
  failSend = false;
  send(data: string): void {
    if (this.readyState !== "open" || this.failSend) throw new Error("closed");
    this.sent.push(data);
    queueMicrotask(() => {
      if (this.peer?.readyState === "open") this.peer.dispatchEvent(new MessageEvent("message", { data }));
    });
  }
  open(): void { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
  close(): void {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.dispatchEvent(new Event("close"));
    queueMicrotask(() => this.peer?.close());
  }
}
function endpoints() {
  const owner = new Endpoint(), guest = new Endpoint();
  owner.peer = guest; guest.peer = owner;
  return { owner, guest };
}
function pair(code = createPeerInvitation("peer-test")) {
  const wire = endpoints(), messages: { text: string; sender: string }[] = [], reasons: PeerCloseReason[] = [];
  const owner = new PeerDataSession({ invitation: code, role: "owner", transport: wire.owner,
    onMessage: m => messages.push(m), onState: (s,r) => { if (s === "closed" && r) reasons.push(r); } });
  const guest = new PeerDataSession({ invitation: code, role: "guest", transport: wire.guest,
    onMessage: m => messages.push(m), onState: (s,r) => { if (s === "closed" && r) reasons.push(r); } });
  return {
    wire, owner, guest, messages, reasons,
    async open() {
      owner.start(); guest.start();
      wire.owner.open(); wire.guest.open();
      await delay(0);
    },
  };
}
test("RTCDataChannel adapter confirms both keys, exchanges display-only text and closes room on owner departure", async () => {
  const p = pair();
  assert.throws(() => p.owner.send("not ready"));
  await p.open();
  assert.equal(p.owner.state, "ready");
  assert.equal(p.guest.state, "ready");
  assert.equal(p.wire.owner.sent.length, 2); // hello, encrypted confirmation
  const message = "Synthetic private chat 🔐";
  p.owner.send(message);
  p.guest.send('{"method":"tools/call"}');
  await delay(0);
  assert.deepEqual(p.messages, [{ text: message, sender: "owner" }, { text: '{"method":"tools/call"}', sender: "guest" }]);
  assert.equal(p.wire.owner.sent.some(s => s.includes(message)), false);
  p.owner.close();
  await delay(0);
  assert.equal(p.owner.state, "closed");
  assert.equal(p.guest.state, "closed");
  assert.deepEqual(p.reasons, ["local", "remote"]);
  assert.throws(() => p.owner.start());
  assert.throws(() => p.guest.send("room closed"));
});
test("backpressure and invalid local input do not advance sequence numbers; a failed write closes", async () => {
  const p = pair();
  await p.open();
  p.wire.owner.bufferedAmount = 256 * 1024;
  assert.throws(() => p.owner.send("blocked by queue"));
  assert.equal(p.owner.state, "ready");
  p.wire.owner.bufferedAmount = 0;
  assert.throws(() => p.owner.send(" ".repeat(20)));
  p.owner.send("still working");
  await delay(0);
  assert.deepEqual(p.messages, [{ text: "still working", sender: "owner" }]);
  p.wire.owner.failSend = true;
  assert.throws(() => p.owner.send("transport failed"));
  await delay(0);
  assert.equal(p.owner.state, "closed");
  assert.equal(p.guest.state, "closed");
  assert.deepEqual(p.reasons, ["transport", "transport"]);
});
test("replayed hello never marks a session ready; handshake timeout closes the endpoint", async () => {
  const code = createPeerInvitation("peer-test");
  const old = new PeerHandshake(code, "guest");
  const wire = new Endpoint();
  const reasons: PeerCloseReason[] = [];
  const session = new PeerDataSession({ invitation: code, role: "owner", transport: wire,
    onMessage: () => assert.fail("received unauthenticated text"), handshakeTimeoutMs: 20,
    onState: (_, reason) => { if (reason) reasons.push(reason); } });
  session.start(); wire.open();
  wire.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "hello", value: old.hello() }) }));
  assert.equal(session.state, "negotiating");
  assert.throws(() => session.send("not confirmed"));
  await delay(40);
  assert.equal(session.state, "closed");
  assert.deepEqual(reasons, ["timeout"]);
  old.abort();
});
test("unexpected controls, malformed and oversized records and replays fail closed", async () => {
  for (const message of [
    JSON.stringify({ type: "command", value: "tools/call" }),
    JSON.stringify({ type: "frame", value: {}, extra: true }),
    "x".repeat(35_000),
    new Uint8Array([1, 2, 3]),
  ]) {
    const p = pair();
    await p.open();
    p.wire.guest.dispatchEvent(new MessageEvent("message", { data: message }));
    assert.equal(p.guest.state, "closed");
    await delay(0);
    assert.equal(p.owner.state, "closed");
    assert.equal(p.messages.length, 0);
    assert.deepEqual(p.reasons, ["protocol", "transport"]);
  }
  const p = pair(); await p.open();
  p.owner.send("once"); await delay(0);
  p.wire.guest.dispatchEvent(new MessageEvent("message", { data: p.wire.owner.sent.at(-1) }));
  assert.equal(p.guest.state, "closed");
  assert.deepEqual(p.messages, [{ text: "once", sender: "owner" }]);
});
test("reject unreliable channel configuration and close before handshake on transport loss", async () => {
  const wire = new Endpoint(), opts = { invitation: createPeerInvitation("peer-test"), role: "guest" as const,
    transport: wire, onMessage: () => {} };
  wire.ordered = false;
  assert.throws(() => new PeerDataSession(opts));
  wire.ordered = true; wire.maxRetransmits = 1;
  assert.throws(() => new PeerDataSession(opts));
  wire.maxRetransmits = null; wire.protocol = "other";
  assert.throws(() => new PeerDataSession(opts));
  wire.protocol = PEER_DATA_CHANNEL_PROTOCOL;
  const session = new PeerDataSession(opts);
  session.start();
  wire.close();
  assert.equal(session.state, "closed");
});
test("control packets have an authenticated kind, old display-only open does not consume them", () => {
  const code = createPeerInvitation("peer-test");
  const o = new PeerHandshake(code, "owner"), g = new PeerHandshake(code, "guest");
  const oh = o.hello(), gh = g.hello(), a = o.complete(gh), b = g.complete(oh);
  const confirm = a.sealControl("confirm");
  assert.throws(() => b.open(confirm));
  assert.deepEqual(b.openPacket(confirm), { kind: "control", operation: "confirm" });
  assert.deepEqual(b.openPacket(a.seal("confirm")), { kind: "message", text: "confirm" });
  assert.deepEqual(b.openPacket(a.sealControl("close")), { kind: "control", operation: "close" });
  a.close(); b.close();
});
