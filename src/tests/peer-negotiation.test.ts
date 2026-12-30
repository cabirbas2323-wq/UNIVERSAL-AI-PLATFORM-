import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { InMemorySignalingProvider, type SignalingProvider, type SignalingCapability, type SignalingJoin, type SignalDescription } from "../collaboration/signaling.js";
import { createPeerInvitation } from "../collaboration/peer-messages.js";
import { PeerDataSession } from "../collaboration/peer-data-channel.js";
import { prepareOwnerNegotiation, joinGuestNegotiation } from "../collaboration/peer-negotiation.js";
import { cleanDataChannelSignal } from "../collaboration/peer-sdp.js";

function sdp(type: "offer" | "answer"): SignalDescription {
  return { type, sdp: [
    "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
    "a=ice-ufrag:" + (type === "offer" ? "abcd" : "efgh"),
    "a=ice-pwd:" + "a".repeat(24),
    "a=fingerprint:sha-256 " + Array.from({ length: 32 }, () => "AA").join(":"),
    "a=sctp-port:5000", "a=mid:0", "a=candidate:1 1 udp 2122260223 sample.local 49999 typ host generation 0", "",
  ].join("\r\n") };
}

class Wire extends EventTarget {
  label = "uap-peer-v1"; protocol = "uap-peer-v1"; ordered = true;
  maxRetransmits: number | null = null; maxPacketLifeTime: number | null = null;
  readyState: RTCDataChannelState = "connecting"; bufferedAmount = 0;
  peer?: Wire; packets: string[] = [];
  send(data: string) {
    assert.equal(this.readyState, "open");
    this.packets.push(data);
    queueMicrotask(() => {
      if (this.peer?.readyState === "open") this.peer.dispatchEvent(new MessageEvent("message", { data }));
    });
  }
  open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed"; this.dispatchEvent(new Event("close"));
    queueMicrotask(() => this.peer?.close());
  }
}
class FakePeer extends EventTarget {
  iceGatheringState: RTCIceGatheringState = "new";
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription?: RTCSessionDescriptionInit;
  readonly wire = new Wire();
  peer?: FakePeer;
  closed = false;
  createDataChannel(label: string, options: RTCDataChannelInit) {
    assert.equal(label, "uap-peer-v1");
    assert.equal(options.ordered, true);
    assert.equal(options.protocol, "uap-peer-v1");
    assert.equal(options.maxRetransmits, undefined);
    return this.wire;
  }
  async createOffer() { return sdp("offer"); }
  async createAnswer() { return sdp("answer"); }
  async setLocalDescription(desc: RTCSessionDescriptionInit) {
    this.iceGatheringState = "gathering";
    this.localDescription = { ...desc, sdp: desc.sdp?.replace(/a=candidate:.*\r\n/, "") };
    setTimeout(() => {
      if (this.closed) return;
      this.localDescription = desc;
      this.iceGatheringState = "complete";
      this.dispatchEvent(new Event("icegatheringstatechange"));
    }, 2);
  }
  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    this.remoteDescription = desc;
    if (desc.type === "offer") {
      this.dispatchEvent(Object.assign(new Event("datachannel"), { channel: this.wire }));
    } else {
      this.connectionState = "connected";
      this.peer!.connectionState = "connected";
      this.iceConnectionState = this.peer!.iceConnectionState = "connected";
      this.wire.open(); this.peer!.wire.open();
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true; this.connectionState = "closed";
    this.wire.close();
    this.dispatchEvent(new Event("connectionstatechange"));
  }
  asRtc(): RTCPeerConnection { return this as unknown as RTCPeerConnection; }
}
function fakePair() {
  const owner = new FakePeer(), guest = new FakePeer();
  owner.peer = guest; guest.peer = owner;
  owner.wire.peer = guest.wire; guest.wire.peer = owner.wire;
  return { owner, guest };
}
class RecordingProvider implements SignalingProvider {
  readonly inner: InMemorySignalingProvider;
  constructor(maxConnections?: number) { this.inner = new InMemorySignalingProvider({ maxConnections }); }
  published: { description: SignalDescription; capability: SignalingCapability }[] = [];
  closed: SignalingCapability[] = [];
  created?: Awaited<ReturnType<SignalingProvider["create"]>>;
  async create() { return this.created = await this.inner.create(); }
  async join(request: SignalingJoin) { return this.inner.join(request); }
  async publish(capability: SignalingCapability, description: SignalDescription) {
    this.published.push({ description, capability });
    return this.inner.publish(capability, description);
  }
  async poll(capability: SignalingCapability) { return this.inner.poll(capability); }
  async close(capability: SignalingCapability) { this.closed.push(capability); return this.inner.close(capability); }
}

test("host negotiation exchanges complete SDP; encrypted session attaches before data delivery and owner departure closes signaling", async () => {
  const provider = new RecordingProvider(), fake = fakePair();
  const invitation = createPeerInvitation("local-room");
  let ownerSession!: PeerDataSession, guestSession!: PeerDataSession;
  const messages: string[] = [];
  const owner = await prepareOwnerNegotiation({
    signaling: provider, pollIntervalMs: 100, timeoutMs: 2000,
    rtcFactory: c => { assert.deepEqual(c, { iceCandidatePoolSize: 0 }); return fake.owner.asRtc(); },
    onChannel: transport => {
      ownerSession = new PeerDataSession({ invitation, transport, role: "owner", onMessage: m => messages.push(m.text) });
      ownerSession.start();
    },
  });
  assert.deepEqual(owner.join, provider.created!.join);
  assert.equal(provider.published.length, 1);
  assert.match(provider.published[0].description.sdp, /a=candidate:/);
  assert.equal(ownerSession.state, "connecting");
  const guestReady = joinGuestNegotiation(owner.join, {
    signaling: provider, pollIntervalMs: 100, timeoutMs: 2000,
    rtcFactory: () => fake.guest.asRtc(),
    onChannel: transport => {
      guestSession = new PeerDataSession({ invitation, transport, role: "guest", onMessage: m => messages.push(m.text) });
      guestSession.start();
    },
  });
  const [ownerEndpoint, guestEndpoint] = await Promise.all([owner.ready, guestReady]);
  await delay(0);
  assert.equal(ownerSession.state, "ready"); assert.equal(guestSession.state, "ready");
  assert.deepEqual(provider.published.map(p => p.description.type), ["offer", "answer"]);
  assert.notEqual(provider.published[0].capability.token, provider.published[1].capability.token);
  assert.ok(provider.published.every(p => p.description.sdp.includes("a=candidate:")));
  ownerSession.send("private result");
  await delay(0);
  assert.deepEqual(messages, ["private result"]);
  assert.equal(JSON.stringify(provider.published).includes(invitation), false);
  assert.equal(JSON.stringify(provider.published).includes("private result"), false);
  ownerSession.close();
  await delay(0);
  await Promise.all([ownerEndpoint.close(), guestEndpoint.close()]);
  assert.equal(guestSession.state, "closed");
  assert.equal(fake.owner.closed, true); assert.equal(fake.guest.closed, true);
  assert.ok(provider.closed.length >= 1);
  await assert.rejects(provider.inner.poll(provider.created!.owner));
  await assert.rejects(provider.inner.join(owner.join));
});

test("owner close before join revokes ticket; timeout disposes a pending owner and abort signal is supported", async () => {
  const provider = new RecordingProvider(), fake = fakePair();
  const owner = await prepareOwnerNegotiation({ signaling: provider, rtcFactory: () => fake.owner.asRtc(),
    onChannel: () => {}, timeoutMs: 1000, pollIntervalMs: 100 });
  await owner.close();
  await assert.rejects(owner.ready);
  await assert.rejects(provider.inner.join(owner.join));
  const next = fakePair();
  const pending = await prepareOwnerNegotiation({ signaling: provider, rtcFactory: () => next.owner.asRtc(),
    onChannel: () => {}, timeoutMs: 50, pollIntervalMs: 100 });
  await assert.rejects(pending.ready);
  assert.equal(next.owner.closed, true);
  await assert.rejects(provider.inner.join(pending.join));
  const controller = new AbortController(), another = fakePair();
  const aborted = await prepareOwnerNegotiation({ signaling: provider, rtcFactory: () => another.owner.asRtc(),
    onChannel: () => {}, signal: controller.signal, timeoutMs: 500, pollIntervalMs: 100 });
  controller.abort();
  await assert.rejects(aborted.ready);
  await aborted.close();
  assert.equal(another.owner.closed, true);
});

test("malformed remote SDP is rejected before the peer connection receives it", async () => {
  const provider = new RecordingProvider(), fake = fakePair();
  const owner = await prepareOwnerNegotiation({ signaling: provider, rtcFactory: () => fake.owner.asRtc(),
    onChannel: () => {}, timeoutMs: 1000, pollIntervalMs: 100 });
  // An untrusted network signaling adapter could return an invalid media offer,
  // even though the local reference provider will refuse to publish it.
  const malicious: SignalingProvider = {
    create: () => provider.create(), join: req => provider.join(req),
    publish: (c,d) => provider.publish(c,d),
    poll: async () => ({ type: "offer", sdp: sdp("offer").sdp + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" }),
    close: c => provider.close(c),
  };
  await assert.rejects(joinGuestNegotiation(owner.join, { signaling: malicious, rtcFactory: () => fake.guest.asRtc(),
    onChannel: () => assert.fail("unexpected channel"), timeoutMs: 1000, pollIntervalMs: 100 }));
  assert.equal(fake.guest.remoteDescription, undefined);
  await owner.close();
  await assert.rejects(owner.ready);
});

test("reject additional channels instead of exposing them to the host", async () => {
  const provider = new RecordingProvider(), fake = fakePair();
  let calls = 0;
  const owner = await prepareOwnerNegotiation({ signaling: provider, rtcFactory: () => fake.owner.asRtc(),
    onChannel: () => { calls++; }, timeoutMs: 1000, pollIntervalMs: 100 });
  const extra = new Wire();
  fake.owner.dispatchEvent(Object.assign(new Event("datachannel"), { channel: extra }));
  await assert.rejects(owner.ready);
  assert.equal(calls, 1);
  assert.equal(extra.readyState, "closed");
  await owner.close();
});

test("data-only SDP parser bounds candidate count, fields, ports and authentication attributes", () => {
  const original = sdp("offer");
  assert.deepEqual(cleanDataChannelSignal(original), original);
  const candidate = "a=candidate:1 1 udp 2122260223 sample.local 49999 typ host generation 0\r\n";
  for (const invalid of [
    original.sdp + candidate.repeat(32),
    original.sdp.replace("49999", "99999"),
    original.sdp.replace("1 1 udp", "1 2 udp"),
    original.sdp.replace("1 1 udp", "1 1 bogus"),
    original.sdp.replace("sample.local", "not a host"),
    original.sdp + "a=ice-ufrag:zzzz\r\n",
    original.sdp + "a=ice-pwd:" + "x".repeat(24) + "\r\n",
    original.sdp + "m=video 9 UDP/TLS/RTP/SAVPF 111\r\n",
  ]) assert.throws(() => cleanDataChannelSignal({ type: "offer", sdp: invalid }));
  const tcp = original.sdp.replace("udp", "tcp").replace("generation 0", "tcptype passive generation 0");
  assert.equal(cleanDataChannelSignal({ type: "offer", sdp: tcp }).sdp, tcp);
});

test("host room API binds private invite to signaling slot and only reports cryptographically confirmed ready", async () => {
  const { createOwnerPeerRoom, joinGuestPeerRoom } = await import("../collaboration/peer-room.js");
  const provider = new RecordingProvider(), fake = fakePair(), messages: string[] = [];
  const options = { signaling: provider, pollIntervalMs: 100, timeoutMs: 2000,
    onMessage: (m: { text: string }) => messages.push(m.text) };
  const owner = await createOwnerPeerRoom({ ...options, rtcFactory: () => fake.owner.asRtc() });
  assert.equal(owner.state, "connecting");
  assert.throws(() => owner.send("early"));
  assert.deepEqual(Object.keys(owner.invite).sort(), ["connectionId", "invitation", "ticket", "v"]);
  assert.equal(JSON.stringify(owner.invite).includes(provider.created!.owner.token), false);
  const guestOptions = { ...options, rtcFactory: () => fake.guest.asRtc() };
  // Invalid private invitations do not consume the genuine guest ticket.
  await assert.rejects(joinGuestPeerRoom({ ...owner.invite, invitation: createPeerInvitation("wrong-room") }, guestOptions));
  await assert.rejects(joinGuestPeerRoom({ ...owner.invite, extra: true }, guestOptions));
  const guest = await joinGuestPeerRoom(owner.invite, guestOptions);
  await Promise.all([owner.ready, guest.ready]);
  assert.equal(owner.state, "ready"); assert.equal(guest.state, "ready");
  guest.send("guest result"); owner.send("owner reply");
  await delay(0);
  assert.deepEqual(messages, ["guest result", "owner reply"]);
  assert.equal(JSON.stringify(provider.published).includes(owner.invite.invitation), false);
  await owner.close();
  await delay(0);
  assert.equal(owner.state, "closed"); assert.equal(guest.state, "closed");
  assert.throws(() => guest.send("closed"));
  await assert.rejects(joinGuestPeerRoom(owner.invite, guestOptions));
  await guest.close();
});

test("owner room timeout and explicit close never leave pending room ready promises", async () => {
  const { createOwnerPeerRoom } = await import("../collaboration/peer-room.js");
  const provider = new RecordingProvider(), fake = fakePair();
  const room = await createOwnerPeerRoom({ signaling: provider, rtcFactory: () => fake.owner.asRtc(),
    timeoutMs: 50, pollIntervalMs: 100, onMessage: () => {} });
  await assert.rejects(room.ready);
  assert.equal(room.state, "closed");
  await room.close();
  await assert.rejects(provider.inner.join(room.invite));
  const another = fakePair();
  const early = await createOwnerPeerRoom({ signaling: provider, rtcFactory: () => another.owner.asRtc(),
    timeoutMs: 1000, pollIntervalMs: 100, onMessage: () => {} });
  await early.close();
  assert.equal(early.state, "closed");
  await assert.rejects(early.ready);
});

test("representative modern non-trickle WebRTC SDP accepts mDNS, TCP and privacy-redacted relay candidates without external STUN defaults", () => {
  // Synthetic, standards-shaped fixture: not captured from a running browser.
  // Includes typical BUNDLE/SCTP, DTLS setup, ICE options, end-of-candidates,
  // and browser-specific candidate extensions.
  const representative = [
    "v=0", "o=- 821 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
    "a=group:BUNDLE 0", "a=msid-semantic: WMS",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
    "a=candidate:1305124250 1 udp 2122260223 6f1a9ad0-1762-4f45-a451-11faf720ba9d.local 55000 typ host generation 0 network-id 1 network-cost 10",
    "a=candidate:55 1 tcp 1518280447 192.0.2.3 9 typ host tcptype active generation 0",
    "a=candidate:66 1 udp 1677734911 203.0.113.4 40000 typ relay raddr 0.0.0.0 rport 0 generation 0 network-id 2",
    "a=candidate:77 1 udp 2122260223 2001:db8::1 50001 typ host",
    "a=ice-ufrag:AB+/12", "a=ice-pwd:" + "Ab+/".repeat(7),
    "a=ice-options:trickle", "a=fingerprint:sha-256 " + Array.from({length: 32}, () => "AB").join(":"),
    "a=setup:actpass", "a=mid:0", "a=sctp-port:5000", "a=max-message-size:262144",
    "a=end-of-candidates", "",
  ].join("\r\n");
  assert.deepEqual(cleanDataChannelSignal({ type: "offer", sdp: representative }), { type: "offer", sdp: representative });
  const answer = representative.replace("a=setup:actpass", "a=setup:active");
  assert.equal(cleanDataChannelSignal({ type: "answer", sdp: answer }).sdp, answer);
  for (const invalid of [
    representative.replace("tcptype active", "tcptype arbitrary"),
    representative.replace("rport 0", "rport 70000"),
    representative.replace("raddr 0.0.0.0", "raddr invalid host"),
    representative.replace("2122260223", "4294967296"),
    representative.replace("network-id 1", "generation 1"),
    representative.replace("network-id 1", "network-id  1"),
  ]) assert.throws(() => cleanDataChannelSignal({ type: "offer", sdp: invalid }));
});

test("temporary disconnect blocks room messages, recovery resumes, persistent outage closes both peers", async()=>{
  const {createOwnerPeerRoom,joinGuestPeerRoom}=await import("../collaboration/peer-room.js");
  const provider=new RecordingProvider(), fake=fakePair(), received:string[]=[], availability:boolean[]=[];
  const common={signaling:provider,pollIntervalMs:100,timeoutMs:2000,disconnectGraceMs:100,onMessage:(m:{text:string})=>received.push(m.text)};
  const owner=await createOwnerPeerRoom({...common,rtcFactory:()=>fake.owner.asRtc(),onTransportAvailability:a=>availability.push(a)});
  const guest=await joinGuestPeerRoom(owner.invite,{...common,rtcFactory:()=>fake.guest.asRtc()});
  try {
   await Promise.all([owner.ready,guest.ready]);
   fake.owner.iceConnectionState="disconnected";fake.owner.dispatchEvent(new Event("iceconnectionstatechange"));
   assert.throws(()=>owner.send("must not queue"));assert.deepEqual(availability,[false]);
   fake.owner.iceConnectionState="connected";fake.owner.dispatchEvent(new Event("iceconnectionstatechange"));
   owner.send("after recovery");await delay(0);assert.deepEqual(received,["after recovery"]);assert.deepEqual(availability,[false,true]);
   fake.owner.connectionState="disconnected";fake.owner.dispatchEvent(new Event("connectionstatechange"));
   fake.owner.connectionState="connecting";fake.owner.dispatchEvent(new Event("connectionstatechange"));
   assert.throws(()=>owner.send("blocked during checking"));
   await delay(150); assert.equal(owner.state,"closed");assert.equal(guest.state,"closed");
   assert.throws(()=>owner.send("closed"));await assert.rejects(provider.inner.join(owner.invite));
  }finally{await owner.close();await guest.close();}
});
test("failed ICE closes promptly even when peer connection still reports connected",async()=>{
 const provider=new RecordingProvider(),fake=fakePair();const common={signaling:provider,pollIntervalMs:100,timeoutMs:2000,onChannel:()=>{}};
 const owner=await prepareOwnerNegotiation({...common,rtcFactory:()=>fake.owner.asRtc()});
 const guest=await joinGuestNegotiation(owner.join,{...common,rtcFactory:()=>fake.guest.asRtc()});
 try{await owner.ready;fake.owner.iceConnectionState="failed";fake.owner.dispatchEvent(new Event("iceconnectionstatechange"));await delay(0);assert.equal(fake.owner.closed,true);assert.equal(fake.guest.closed,true);}
 finally{await owner.close();await guest.close();}
});
test("invalid disconnect deadline is rejected before constructing transport",async()=>{
 const provider=new RecordingProvider();let creates=0;
 for(const n of [0,60001,NaN,1.2])await assert.rejects(prepareOwnerNegotiation({signaling:provider,disconnectGraceMs:n,rtcFactory:()=>{creates++;return fakePair().owner.asRtc()},onChannel:()=>{}}));
 assert.equal(creates,0);
});

test("non-trickle browser negotiation closes its mailbox when ICE produced no candidates", async () => {
  const provider = new RecordingProvider();
  const { owner } = fakePair();
  owner.createOffer = async () => {
    const value = sdp("offer");
    return { ...value, sdp: value.sdp.replace(/a=candidate:.*\r\n/, "") };
  };
  await assert.rejects(prepareOwnerNegotiation({
    signaling: provider, timeoutMs: 1500,
    rtcFactory: () => owner.asRtc(), onChannel: () => {},
  }), /No eligible WebRTC ICE candidates/);
  assert.equal(provider.published.length, 0);
  assert.equal(provider.closed.length, 1);
  assert.equal(owner.closed, true);
});

test("an established room blocks a direct ICE checking transition without a preceding disconnect", async () => {
  const { createOwnerPeerRoom, joinGuestPeerRoom } = await import("../collaboration/peer-room.js");
  const provider = new RecordingProvider(), fake = fakePair();
  const received: string[] = [], availability: boolean[] = [];
  const common = { signaling: provider, pollIntervalMs: 100, timeoutMs: 2000, disconnectGraceMs: 100,
    onMessage: (message: { text: string }) => received.push(message.text) };
  const owner = await createOwnerPeerRoom({ ...common, rtcFactory: () => fake.owner.asRtc(),
    onTransportAvailability: value => availability.push(value) });
  const guest = await joinGuestPeerRoom(owner.invite, { ...common, rtcFactory: () => fake.guest.asRtc() });
  try {
    await Promise.all([owner.ready, guest.ready]);
    fake.owner.iceConnectionState = "checking";
    fake.owner.dispatchEvent(new Event("iceconnectionstatechange"));
    assert.throws(() => owner.send("must not buffer"));
    assert.deepEqual(availability, [false]);
    // Peer/ICE must both recover; a mixed state is still an outage.
    fake.owner.connectionState = "connecting";
    fake.owner.iceConnectionState = "completed";
    fake.owner.dispatchEvent(new Event("iceconnectionstatechange"));
    assert.throws(() => owner.send("mixed state"));
    fake.owner.connectionState = "connected";
    fake.owner.dispatchEvent(new Event("connectionstatechange"));
    owner.send("recovered");
    await delay(0);
    assert.deepEqual(received, ["recovered"]);
    assert.deepEqual(availability, [false, true]);
    // A new outage that never emits disconnected still has a grace deadline.
    fake.owner.connectionState = "connecting";
    fake.owner.dispatchEvent(new Event("connectionstatechange"));
    await delay(150);
    assert.equal(owner.state, "closed");
    assert.equal(guest.state, "closed");
  } finally { await owner.close(); await guest.close(); }
});

test("abort inside RTC factory closes the peer before allocating or consuming signaling capabilities", async () => {
  const provider = new RecordingProvider(), first = fakePair(), ownerAbort = new AbortController();
  await assert.rejects(prepareOwnerNegotiation({
    signaling: provider, signal: ownerAbort.signal, onChannel: () => assert.fail("unexpected channel"),
    rtcFactory: () => { ownerAbort.abort(); return first.owner.asRtc(); },
  }));
  assert.equal(first.owner.closed, true);
  assert.equal(provider.created, undefined);
  const fresh = fakePair();
  const owner = await prepareOwnerNegotiation({ signaling: provider, rtcFactory: () => fresh.owner.asRtc(), onChannel: () => {} });
  const second = fakePair(), guestAbort = new AbortController();
  try {
    await assert.rejects(joinGuestNegotiation(owner.join, {
      signaling: provider, signal: guestAbort.signal, onChannel: () => assert.fail("unexpected channel"),
      rtcFactory: () => { guestAbort.abort(); return second.guest.asRtc(); },
    }));
    assert.equal(second.guest.closed, true);
    // Ticket was not consumed by the cancelled request.
    const cap = await provider.join(owner.join);
    assert.equal(cap.connectionId, owner.join.connectionId);
  } finally { await owner.close(); await assert.rejects(owner.ready); }
});

test("established owner retires signaling mailbox immediately while encrypted peer traffic continues", async () => {
  const { createOwnerPeerRoom, joinGuestPeerRoom } = await import("../collaboration/peer-room.js");
  const provider = new RecordingProvider(1), fake = fakePair(), messages: string[] = [];
  const common = { signaling: provider, timeoutMs: 2000, pollIntervalMs: 100,
    onMessage: (message: { text: string }) => messages.push(message.text) };
  const owner = await createOwnerPeerRoom({ ...common, rtcFactory: () => fake.owner.asRtc() });
  await assert.rejects(provider.inner.create()); // sole mailbox slot reserved until connection opens
  const guest = await joinGuestPeerRoom(owner.invite, { ...common, rtcFactory: () => fake.guest.asRtc() });
  try {
    await Promise.all([owner.ready, guest.ready]);
    await delay(0);
    await assert.rejects(provider.inner.poll(provider.created!.owner));
    await assert.rejects(provider.inner.join(owner.invite));
    assert.equal(provider.closed.filter(c => c.token === provider.created!.owner.token).length, 1);
    // Independent negotiation can use the reclaimed slot while the initial
    // encrypted room remains live. Use the inner provider to preserve records
    // of the first negotiation for the later owner-close assertion.
    const next = await provider.inner.create();
    await provider.inner.close(next.owner);
    owner.send("owner message"); guest.send("guest message");
    await delay(0);
    assert.deepEqual(messages.sort(), ["guest message", "owner message"]);
  } finally { await owner.close(); await guest.close(); }
  // The owner's explicit close does not repeat a confirmed retirement.
  assert.equal(provider.closed.filter(c => c.token === provider.created!.owner.token).length, 1);
});

test("mailbox retirement failure does not block local transport, explicit close retries once", async () => {
  const provider = new RecordingProvider(), fake = fakePair();
  const baseClose = provider.close.bind(provider);
  let ownerAttempts = 0;
  provider.close = async capability => {
    if (capability.token === provider.created!.owner.token && ++ownerAttempts === 1) throw Error("synthetic unavailable");
    return baseClose(capability);
  };
  const common = { signaling: provider, timeoutMs: 2000, pollIntervalMs: 100, onChannel: () => {} };
  const owner = await prepareOwnerNegotiation({ ...common, rtcFactory: () => fake.owner.asRtc() });
  const guest = await joinGuestNegotiation(owner.join, { ...common, rtcFactory: () => fake.guest.asRtc() });
  try {
    const endpoint = await owner.ready;
    await delay(0);
    assert.equal(endpoint.channel.readyState, "open");
    assert.equal(ownerAttempts, 1);
    await endpoint.close();
    assert.equal(ownerAttempts, 2);
    await assert.rejects(provider.inner.poll(provider.created!.owner));
  } finally { await owner.close(); await guest.close(); }
});

test("slow mailbox retirement never delays transport readiness; explicit owner close shares pending request", async () => {
  const provider = new RecordingProvider(), fake = fakePair();
  const baseClose = provider.close.bind(provider);
  let ownerAttempts = 0, release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  provider.close = async capability => {
    if (capability.token === provider.created!.owner.token) { ownerAttempts++; await hold; }
    return baseClose(capability);
  };
  const common = { signaling: provider, timeoutMs: 2000, pollIntervalMs: 100, onChannel: () => {} };
  const owner = await prepareOwnerNegotiation({ ...common, rtcFactory: () => fake.owner.asRtc() });
  const guest = await joinGuestNegotiation(owner.join, { ...common, rtcFactory: () => fake.guest.asRtc() });
  try {
    const endpoint = await owner.ready;
    assert.equal(endpoint.channel.readyState, "open");
    await delay(0);
    assert.equal(ownerAttempts, 1);
    const closed = endpoint.close();
    assert.equal(fake.owner.closed, true);
    assert.equal(ownerAttempts, 1);
    release();
    await closed;
    assert.equal(ownerAttempts, 1);
  } finally { release(); await owner.close(); await guest.close(); }
});

function immediateGather(peer: FakePeer): void {
  peer.setLocalDescription = async desc => {
    peer.localDescription = desc;
    peer.iceGatheringState = "complete";
  };
}

test("default adaptive polling bounds a five-minute pending owner invitation to 62 polls", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const provider = new RecordingProvider(), fake = fakePair();
  immediateGather(fake.owner);
  let polls = 0;
  const basePoll = provider.poll.bind(provider);
  provider.poll = async capability => { polls++; return basePoll(capability); };
  const owner = await prepareOwnerNegotiation({ signaling: provider, rtcFactory: () => fake.owner.asRtc(), onChannel: () => {} });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    await flush();
    assert.equal(polls, 1);
    const tick = async (ms: number) => { t.mock.timers.tick(ms); await flush(); };
    // Immediate first poll, then 750 / 1500 / 3000 / capped 5000ms.
    for (const interval of [750, 1500, 3000, ...Array(58).fill(5000)]) {
      const prior: number = polls;
      await tick(interval - 1);
      assert.equal(polls, prior);
      await tick(1);
      assert.equal(polls, prior + 1);
    }
    assert.equal(polls, 62); // now 295250ms, before the 300000ms hard deadline.
    await tick(4750);
    await assert.rejects(owner.ready);
    assert.equal(fake.owner.closed, true);
    await assert.rejects(provider.inner.join(owner.join));
    await tick(5000);
    assert.equal(polls, 62);
  } finally { await owner.close(); }
});

test("adaptive wait detects a guest answer at the next capped poll, without extra requests", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const provider = new RecordingProvider(), fake = fakePair();
  immediateGather(fake.owner); immediateGather(fake.guest);
  let ownerPolls = 0, guestPolls = 0;
  const basePoll = provider.poll.bind(provider);
  provider.poll = async cap => {
    if (cap.token === provider.created!.owner.token) ownerPolls++; else guestPolls++;
    return basePoll(cap);
  };
  const common = { signaling: provider, timeoutMs: 3000, pollIntervalMs: 100, maxPollIntervalMs: 400, onChannel: () => {} };
  const owner = await prepareOwnerNegotiation({ ...common, rtcFactory: () => fake.owner.asRtc() });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const tick = async (ms: number) => { t.mock.timers.tick(ms); await flush(); };
  try {
    await flush();
    await tick(100); await tick(200); await tick(400);
    assert.equal(ownerPolls, 4);
    const guest = joinGuestNegotiation(owner.join, { ...common, rtcFactory: () => fake.guest.asRtc() });
    await flush();
    assert.equal(guestPolls, 1); // existing offer is fetched immediately.
    await tick(399);
    assert.equal(ownerPolls, 4);
    await tick(1);
    const [a,b] = await Promise.all([owner.ready,guest]);
    assert.equal(a.channel.readyState, "open");
    assert.equal(b.channel.readyState, "open");
    assert.equal(ownerPolls, 5);
    await tick(1000);
    assert.equal(ownerPolls, 5);
    await b.close();
  } finally { await owner.close(); }
});

test("explicit polling stays fixed; owner close and guest abort cancel pending sleep; errors do not retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const provider = new RecordingProvider(), fake = fakePair();
  immediateGather(fake.owner);
  let polls = 0;
  const basePoll = provider.poll.bind(provider);
  provider.poll = async cap => { polls++; return basePoll(cap); };
  const owner = await prepareOwnerNegotiation({ signaling: provider, timeoutMs: 2000, pollIntervalMs: 100,
    rtcFactory: () => fake.owner.asRtc(), onChannel: () => {} });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const tick = async (ms: number) => { t.mock.timers.tick(ms); await flush(); };
  try {
    await flush();
    await tick(100); await tick(100); await tick(100);
    assert.equal(polls, 4);
    await owner.close();
    await assert.rejects(owner.ready);
    await tick(1000);
    assert.equal(polls, 4);
  } finally { await owner.close(); }

  const provision = await provider.inner.create(); // guest waits for an unpublished offer
  const abort = new AbortController(), peer = fakePair().guest;
  const waiting = joinGuestNegotiation(provision.join, { signaling: provider, signal: abort.signal, timeoutMs: 5000,
    rtcFactory: () => peer.asRtc(), onChannel: () => {} });
  void waiting.catch(() => {});
  await flush();
  assert.equal(polls, 5);
  abort.abort();
  await assert.rejects(waiting);
  await tick(3000);
  assert.equal(polls, 5);
  assert.equal(peer.closed, true);
  await assert.rejects(provider.inner.poll(provision.owner));

  const denied = new RecordingProvider(), badPeer = fakePair().owner;
  immediateGather(badPeer);
  let deniedCalls = 0;
  denied.poll = async () => { deniedCalls++; throw Error("synthetic denied"); };
  const pending = await prepareOwnerNegotiation({ signaling: denied, rtcFactory: () => badPeer.asRtc(), onChannel: () => {} });
  await assert.rejects(pending.ready);
  await tick(3000);
  assert.equal(deniedCalls, 1);
});

test("invalid polling caps reject before creating any RTC transport", async () => {
  let created = 0;
  for (const options of [
    { maxPollIntervalMs: 749 },
    { pollIntervalMs: 200, maxPollIntervalMs: 199 },
    { maxPollIntervalMs: 5001 },
    { maxPollIntervalMs: NaN },
    { maxPollIntervalMs: 1000.5 },
  ]) {
    await assert.rejects(prepareOwnerNegotiation({ ...options, signaling: new RecordingProvider(),
      rtcFactory: () => { created++; return fakePair().owner.asRtc(); }, onChannel: () => {} }));
  }
  assert.equal(created, 0);
});

/** Chromium can open SCTP before the aggregate connection/ICE event is
 * delivered. Reproduce that exact initial ordering without a fake timeout. */
function laggingAggregate(lag: "peer" | "ice") {
  const fake = fakePair();
  let opened!: () => void;
  const channelOpened = new Promise<void>(resolve => { opened = resolve; });
  fake.owner.setRemoteDescription = async (description) => {
    fake.owner.remoteDescription = description;
    fake.owner.connectionState = lag === "peer" ? "connecting" : "connected";
    fake.owner.iceConnectionState = lag === "ice" ? "checking" : "connected";
    fake.guest.connectionState = "connected";
    fake.guest.iceConnectionState = "connected";
    fake.owner.dispatchEvent(new Event("connectionstatechange"));
    fake.owner.dispatchEvent(new Event("iceconnectionstatechange"));
    fake.owner.wire.open();
    fake.guest.wire.open();
    opened();
  };
  return { fake, channelOpened };
}

for (const lag of ["peer", "ice"] as const) test("initial open waits for " + lag + " aggregate, not a false transport outage", async () => {
  const {fake,channelOpened}=laggingAggregate(lag);
  const provider=new RecordingProvider(),availability:boolean[]=[];
  const common={signaling:provider,pollIntervalMs:100,timeoutMs:2000,onChannel:()=>{}};
  const owner=await prepareOwnerNegotiation({...common,rtcFactory:()=>fake.owner.asRtc(),
    onTransportAvailability:value=>availability.push(value)});
  const pendingGuest=joinGuestNegotiation(owner.join,{...common,rtcFactory:()=>fake.guest.asRtc()});
  void pendingGuest.catch(()=>{});
  let settled=false;
  void owner.ready.then(()=>{settled=true},()=>{settled=true});
  try {
    await channelOpened;
    await delay(0);
    assert.equal(fake.owner.wire.readyState,"open");
    assert.deepEqual(availability,[],"initial connecting aggregate is not a post-ready outage");
    assert.equal(settled,false,"datachannel open alone cannot resolve the endpoint");
    assert.equal(provider.closed.length,0,"do not retire signaling mailbox before endpoint confirmed");
    if(lag==="peer"){fake.owner.connectionState="connected";fake.owner.dispatchEvent(new Event("connectionstatechange"))}
    else{fake.owner.iceConnectionState="completed";fake.owner.dispatchEvent(new Event("iceconnectionstatechange"))}
    await Promise.all([owner.ready,pendingGuest]);
    assert.deepEqual(availability,[]);
    // A later, identical mixed aggregate is a real established outage.
    if(lag==="peer"){fake.owner.connectionState="connecting";fake.owner.dispatchEvent(new Event("connectionstatechange"))}
    else{fake.owner.iceConnectionState="checking";fake.owner.dispatchEvent(new Event("iceconnectionstatechange"))}
    assert.deepEqual(availability,[false]);
  }finally{await owner.close();await pendingGuest.then(guest=>guest.close(),()=>{})}
});

test("initial open without aggregate confirmation remains under original deadline",async()=>{
  const {fake,channelOpened}=laggingAggregate("peer"),provider=new RecordingProvider(),availability:boolean[]=[];
  const common={signaling:provider,pollIntervalMs:100,timeoutMs:500,onChannel:()=>{}};
  const owner=await prepareOwnerNegotiation({...common,rtcFactory:()=>fake.owner.asRtc(),onTransportAvailability:a=>availability.push(a)});
  const pendingGuest=joinGuestNegotiation(owner.join,{...common,rtcFactory:()=>fake.guest.asRtc()});
  void pendingGuest.catch(()=>{});
  try{
    await channelOpened;
    await assert.rejects(owner.ready);
    assert.deepEqual(availability,[]);
    assert.equal(fake.owner.closed,true);
    assert.equal(fake.guest.closed,true);
    await assert.rejects(provider.inner.join(owner.join));
  }finally{await owner.close();await pendingGuest.then(guest=>guest.close(),()=>{})}
});

for(const terminal of ["failed","disconnected","abort"] as const)test("initial aggregate wait "+terminal+" cannot resurrect a closed endpoint",async()=>{
  const {fake,channelOpened}=laggingAggregate("peer"),provider=new RecordingProvider();
  const lifetime=new AbortController(),availability:boolean[]=[];
  const common={signaling:provider,pollIntervalMs:100,timeoutMs:2000,onChannel:()=>{}};
  const owner=await prepareOwnerNegotiation({...common,rtcFactory:()=>fake.owner.asRtc(),signal:lifetime.signal,
    onTransportAvailability:value=>{availability.push(value);if(!value)lifetime.abort()}});
  const pendingGuest=joinGuestNegotiation(owner.join,{...common,rtcFactory:()=>fake.guest.asRtc()});
  void pendingGuest.catch(()=>{});
  try{
    await channelOpened;await delay(0);
    if(terminal==="abort")lifetime.abort();
    else{fake.owner.iceConnectionState=terminal;fake.owner.dispatchEvent(new Event("iceconnectionstatechange"))}
    await assert.rejects(owner.ready);
    assert.equal(fake.owner.closed,true);
    assert.deepEqual(availability,terminal==="disconnected"?[false]:[]);
    fake.owner.connectionState="connected";fake.owner.iceConnectionState="connected";
    fake.owner.dispatchEvent(new Event("connectionstatechange"));fake.owner.dispatchEvent(new Event("iceconnectionstatechange"));
    await assert.rejects(owner.ready);
    assert.equal(fake.owner.closed,true);
  }finally{await owner.close();await pendingGuest.then(guest=>guest.close(),()=>{})}
});

test("raw TURN ICE config requires actual deadline before native factory or signaling",async()=>{
 const p=fakePair(),signaling=new RecordingProvider();let factories=0;
 const options={signaling,onChannel:()=>{},rtcFactory:()=>{factories++;return p.owner.asRtc();},
  rtcConfig:{iceServers:[{urls:["stun:local.invalid","turns:local.invalid:5349?transport=tcp"],username:"temporary",credential:"fixture"}]}};
 for(const expiry of [undefined,Date.now()-1,Date.now()+3601000]){
  await assert.rejects(prepareOwnerNegotiation({...options,relayExpiresAt:expiry}),/Invalid or expired/);
 }
 assert.equal(factories,0);assert.equal(signaling.created,undefined);
});

test("relay expiry during pending signaling create revokes late allocation without publishing or attaching",async t=>{
 const p=fakePair(),provider=new RecordingProvider();const expiry=Date.now()+30_000;let clock=Date.now(),release!:()=>void;
 t.mock.method(Date,"now",()=>clock);
 const start=provider.create.bind(provider);let attached=0;
 provider.create=async()=>{const created=await start();await new Promise<void>(r=>release=r);return created;};
 const pending=prepareOwnerNegotiation({signaling:provider,rtcFactory:()=>p.owner.asRtc(),relayExpiresAt:expiry,
  rtcConfig:{iceServers:[{urls:"turns:local.invalid:5349?transport=tcp",username:"fixture",credential:"temporary"}]},onChannel:()=>attached++});
 await delay(0);assert.ok(provider.created);
 clock=expiry;release();
 await assert.rejects(pending);await delay(0);
 assert.ok(p.owner.closed);assert.equal(attached,0);assert.equal(provider.published.length,0);
 assert.equal(provider.closed.length,1);assert.deepEqual(provider.closed[0],provider.created!.owner);
});
