import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { webcrypto } from "node:crypto";
import { InMemorySignalingProvider, type SignalingCapability, type SignalDescription } from "../collaboration/signaling.js";
import { createOwnerPeerRoom, joinGuestPeerRoom } from "../collaboration/peer-room.js";
import { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom } from "../collaboration/peer-browser-room.js";

import { createBrowserOwnerPeerRoom as createSdkOwner, joinBrowserGuestPeerRoom as joinSdkGuest,
  BrowserPeerRecoveryError, readSelectedPeerIcePath } from "../collaboration/peer-sdk.js";
import { PeerRoomController } from "../collaboration/peer-room-controller.js";

const crypto = webcrypto as unknown as Crypto;
function sdp(type: "offer" | "answer"): SignalDescription {
  return { type, sdp: [
    "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
    "a=ice-ufrag:abcd", "a=ice-pwd:" + "a".repeat(24),
    "a=fingerprint:sha-256 " + Array.from({ length: 32 }, () => "AA").join(":"),
    "a=sctp-port:5000", "a=mid:0", "a=candidate:1 1 udp 2122260223 fixture.local 49999 typ host", "",
  ].join("\r\n") };
}
class Wire extends EventTarget {
  label = "uap-peer-v1"; protocol = "uap-peer-v1"; ordered = true;
  maxRetransmits: number | null = null; maxPacketLifeTime: number | null = null;
  readyState: RTCDataChannelState = "connecting"; bufferedAmount = 0;
  peer?: Wire;
  send(data: string) {
    assert.equal(this.readyState, "open");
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
  localDescription: RTCSessionDescriptionInit | null = null;
  readonly wire = new Wire();
  peer?: FakePeer;
  createDataChannel(label: string, options: RTCDataChannelInit) {
    assert.equal(label, "uap-peer-v1"); assert.equal(options.ordered, true); assert.equal(options.protocol, label);
    return this.wire;
  }
  async createOffer() { return sdp("offer"); }
  async createAnswer() { return sdp("answer"); }
  async setLocalDescription(desc: RTCSessionDescriptionInit) {
    this.localDescription = desc; this.iceGatheringState = "complete";
  }
  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    if (desc.type === "offer") this.dispatchEvent(Object.assign(new Event("datachannel"), { channel: this.wire }));
    else {
      this.connectionState = "connected"; this.peer!.connectionState = "connected";
      this.wire.open(); this.peer!.wire.open();
    }
  }
  close() {
    if (this.connectionState === "closed") return;
    this.connectionState = "closed"; this.wire.close(); this.dispatchEvent(new Event("connectionstatechange"));
  }
  rtc(): RTCPeerConnection { return this as unknown as RTCPeerConnection; }
}
class RecordingProvider extends InMemorySignalingProvider {
  wire: SignalDescription[] = [];
  capability?: SignalingCapability;
  override async create() {
    const value = await super.create(); this.capability = value.owner; return value;
  }
  override async publish(capability: SignalingCapability, description: SignalDescription) {
    this.wire.push(description); return super.publish(capability, description);
  }
}
function setup() {
  const owner = new FakePeer(), guest = new FakePeer();
  owner.peer = guest; guest.peer = owner;
  owner.wire.peer = guest.wire; guest.wire.peer = owner.wire;
  const signaling = new RecordingProvider(), messages: string[] = [];
  const options = { signaling, crypto, timeoutMs: 2000, pollIntervalMs: 100,
    onMessage: (m: { text: string }) => messages.push(m.text) };
  return { owner, guest, signaling, messages,
    ownerOptions: { ...options, rtcFactory: (cfg: RTCConfiguration) => {
      assert.deepEqual(cfg, { iceCandidatePoolSize: 0 }); return owner.rtc();
    }},
    guestOptions: { ...options, rtcFactory: () => guest.rtc() },
  };
}
function linkedPair() {
  const owner = new FakePeer(), guest = new FakePeer();
  owner.peer = guest; guest.peer = owner;
  owner.wire.peer = guest.wire; guest.wire.peer = owner.wire;
  return { owner, guest };
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await delay(5);
  }
  assert.fail("condition timed out");
}
test("browser-native room API completes signaling, encrypted Web Crypto handshake and display-only messaging; owner close shuts peer and mailbox", async () => {
  const p = setup();
  const owner = await createBrowserOwnerPeerRoom(p.ownerOptions);
  assert.equal(owner.state, "connecting");
  await assert.rejects(owner.send("not ready"));
  await assert.rejects(joinBrowserGuestPeerRoom({ ...owner.invite, connectionId: "0".repeat(32) }, p.guestOptions));
  const guest = await joinBrowserGuestPeerRoom(owner.invite, p.guestOptions);
  try {
    await Promise.all([owner.ready, guest.ready]);
    assert.equal(owner.state, "ready"); assert.equal(guest.state, "ready");
    assert.equal(typeof owner.getSelectedIcePath,"function");
    const stats=new Map<string,unknown>([
      ["transport",{type:"transport",selectedCandidatePairId:"selected"}],
      ["selected",{type:"candidate-pair",state:"succeeded",localCandidateId:"local",remoteCandidateId:"remote"}],
      ["local",{type:"local-candidate",candidateType:"relay",relayProtocol:"tls",address:"never-expose.invalid"}],
      ["remote",{type:"remote-candidate",candidateType:"host",address:"never-expose.invalid"}],
    ]) as unknown as RTCStatsReport;
    Object.assign(p.owner,{iceConnectionState:"connected" as RTCIceConnectionState,getStats:async()=>stats});
    await Promise.resolve();
    assert.deepEqual(await owner.getSelectedIcePath?.(),{kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"});
    await owner.send("private result"); await guest.send("private response");
    await until(() => p.messages.length === 2);
    assert.deepEqual(p.messages.sort(), ["private response", "private result"].sort());
    assert.equal(JSON.stringify(p.signaling.wire).includes(owner.invite.invitation), false);
    assert.equal(JSON.stringify(p.signaling.wire).includes("private result"), false);
    await owner.close();
    await until(() => guest.state === "closed");
    assert.equal(p.owner.connectionState, "closed");
    await assert.rejects(p.signaling.poll(p.signaling.capability!));
    await assert.rejects(joinBrowserGuestPeerRoom(owner.invite, p.guestOptions));
  } finally { await owner.close(); await guest.close(); }
});
test("browser-native and existing Node host room APIs interoperate at room level in both roles", async () => {
  for (const browserOwner of [true, false]) {
    const p = setup();
    const owner = browserOwner ? await createBrowserOwnerPeerRoom(p.ownerOptions) : await createOwnerPeerRoom(p.ownerOptions);
    const guest = browserOwner ? await joinGuestPeerRoom(owner.invite, p.guestOptions) : await joinBrowserGuestPeerRoom(owner.invite, p.guestOptions);
    try {
      await Promise.all([owner.ready, guest.ready]);
      await owner.send("owner"); await guest.send("guest");
      await until(() => p.messages.length === 2);
      assert.deepEqual(p.messages.sort(), ["guest", "owner"]);
      await owner.close(); await until(() => guest.state === "closed");
    } finally { await owner.close(); await guest.close(); }
  }
});
test("browser room cancellation before guest joins rejects ready and revokes the one-time ticket", async () => {
  const p = setup(), controller = new AbortController();
  const owner = await createBrowserOwnerPeerRoom({ ...p.ownerOptions, signal: controller.signal });
  controller.abort();
  await assert.rejects(owner.ready);
  await owner.close();
  assert.equal(owner.state, "closed");
  await assert.rejects(p.signaling.join({ connectionId: owner.invite.connectionId, ticket: owner.invite.ticket }));
});

test("browser room blocks known disconnection and closes on unhealed loss",async()=>{
 const p=setup();const owner=await createBrowserOwnerPeerRoom({...p.ownerOptions,disconnectGraceMs:50});
 const guest=await joinBrowserGuestPeerRoom(owner.invite,p.guestOptions);
 try{await Promise.all([owner.ready,guest.ready]);p.owner.connectionState="disconnected";p.owner.dispatchEvent(new Event("connectionstatechange"));
 await assert.rejects(owner.send("not queued"));assert.deepEqual(p.messages,[]);
 await until(()=>owner.state==="closed"&&guest.state==="closed");assert.equal(p.owner.connectionState,"closed");
 }finally{await owner.close();await guest.close();}
});

test("closed owner exposes one fresh-room recovery; old invite is rejected and sibling room stays isolated", async () => {
  const signaling = new InMemorySignalingProvider();
  const ownerCapabilities = new Map<string, SignalingCapability>();
  const createSignaling = signaling.create.bind(signaling);
  signaling.create = async () => {
    const created = await createSignaling(); ownerCapabilities.set(created.join.connectionId, created.owner); return created;
  };
  const pairA = linkedPair(), pairB = linkedPair();
  const pairAborted = linkedPair(), pairRecovery = linkedPair();
  const peers = [pairA.owner, pairB.owner, pairA.guest, pairB.guest, pairAborted.owner,
    pairRecovery.owner, pairRecovery.guest];
  const previousRtc = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
  Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: function() {
    const peer = peers.shift(); assert.ok(peer, "unexpected additional RTC connection"); return peer.rtc();
  } });
  const messagesA: string[] = [], messagesB: string[] = [];
  const options = (pair: ReturnType<typeof linkedPair>, messages: string[], side: "owner" | "guest") => ({
    signaling, crypto, timeoutMs: 2_000, pollIntervalMs: 100,
    onMessage: (message: { text: string }) => messages.push(message.text),
  });
  let ownerA: Awaited<ReturnType<typeof createSdkOwner>> | undefined;
  let ownerB: Awaited<ReturnType<typeof createSdkOwner>> | undefined;
  let guestA: Awaited<ReturnType<typeof joinSdkGuest>> | undefined;
  let guestB: Awaited<ReturnType<typeof joinSdkGuest>> | undefined;
  try {
    ownerA = await createSdkOwner(options(pairA, messagesA, "owner"));
    ownerB = await createSdkOwner(options(pairB, messagesB, "owner"));
    guestA = await joinSdkGuest(ownerA.invite, options(pairA, messagesA, "guest"));
    guestB = await joinSdkGuest(ownerB.invite, options(pairB, messagesB, "guest"));
    await Promise.all([ownerA.ready, ownerB.ready, guestA.ready, guestB.ready]);
    await ownerA!.send("room-a-owner"); await guestA!.send("room-a-guest");
    await ownerB!.send("room-b-owner"); await guestB!.send("room-b-guest");
    await until(() => messagesA.length === 2 && messagesB.length === 2);
    assert.deepEqual(messagesA.sort(), ["room-a-owner", "room-a-guest"].sort());
    assert.deepEqual(messagesB.sort(), ["room-b-owner", "room-b-guest"].sort());

    await ownerA.close();
    await until(() => guestA!.state === "closed");
    assert.equal(ownerA.recoveryState, "required");
    assert.equal(guestA.recoveryState, "new-invite-required");
    await assert.rejects(ownerA.send("closed owner"));
    await assert.rejects(guestA.send("closed guest"));
    assert.equal(ownerB.state, "ready"); assert.equal(guestB.state, "ready");
    await assert.rejects(signaling.join({ connectionId: ownerA.invite.connectionId, ticket: ownerA.invite.ticket }));
    const oldOwnerCapability = ownerCapabilities.get(ownerA.invite.connectionId);
    assert.ok(oldOwnerCapability);
    await assert.rejects(signaling.poll(oldOwnerCapability));

    // Abort a recovery after its new mailbox has been allocated but before the
    // provider returns the capability. A late response must be closed and not
    // become a usable invitation; a subsequent fresh recovery can still work.
    const lateSignaling = new InMemorySignalingProvider();
    const originalCreate = lateSignaling.create.bind(lateSignaling);
    let resolveCreated!: () => void, releaseCreate!: () => void;
    const createdSignal = new Promise<void>(resolve => { resolveCreated = resolve; });
    const createGate = new Promise<void>(resolve => { releaseCreate = resolve; });
    let lateRoom: Awaited<ReturnType<typeof lateSignaling.create>> | undefined;
    lateSignaling.create = async () => {
      const created = await originalCreate(); lateRoom = created; resolveCreated();
      await createGate; return created;
    };
    const recoveryAbort = new AbortController();
    const abortedRecovery = ownerA.recover({ ...options(pairAborted, messagesA, "owner"),
      signaling: lateSignaling, signal: recoveryAbort.signal });
    await createdSignal;
    recoveryAbort.abort();
    await assert.rejects(abortedRecovery, error => error instanceof BrowserPeerRecoveryError &&
      error.reason === "new-room-create-failed");
    assert.equal(ownerA.recoveryState, "required");
    releaseCreate();
    await delay(0);
    assert.ok(lateRoom);
    await assert.rejects(lateSignaling.join(lateRoom.join));
    await assert.rejects(lateSignaling.poll(lateRoom.owner));

    const freshOptions = options(pairRecovery, messagesA, "owner");
    const [recovered, concurrent] = await Promise.all([ownerA.recover(freshOptions), ownerA.recover(freshOptions)]);
    assert.equal(recovered, concurrent);
    assert.equal(ownerA.recoveryState, "invite-issued");
    assert.notEqual(recovered.invite.connectionId, ownerA.invite.connectionId);
    assert.notEqual(recovered.invite.ticket, ownerA.invite.ticket);
    assert.notEqual(recovered.invite.invitation, ownerA.invite.invitation);
    assert.throws(() => ownerB!.recover(options(linkedPair(), [], "owner")), error =>
      error instanceof BrowserPeerRecoveryError && error.reason === "room-still-open");
    await assert.rejects(recovered.send("not ready yet"));

    const guestRecovery = await joinSdkGuest(recovered.invite, options(pairRecovery, messagesA, "guest"));
    try {
      await Promise.all([recovered.ready, guestRecovery.ready]);
      await recovered.send("fresh-room-only");
      await ownerB!.send("sibling-still-live");
      await until(() => messagesB.includes("sibling-still-live") && messagesA.includes("fresh-room-only"));
      assert.equal(ownerB.state, "ready"); assert.equal(guestB.state, "ready");
    } finally { await recovered.close(); await guestRecovery.close(); }
  } finally {
    await Promise.all([ownerA?.close(), ownerB?.close(), guestA?.close(), guestB?.close()]);
    if (previousRtc) Object.defineProperty(globalThis, "RTCPeerConnection", previousRtc);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  }
});

test("typed peer SDK uses opt-in STUN/TURN while keeping endpoint details, credentials and text off signaling", async () => {
  const { owner: localOwner, guest: localGuest, signaling, messages } = setup();
  const configs: RTCConfiguration[] = [];
  const peers = [localOwner, localGuest];
  const old = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection");
  Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: function(config: RTCConfiguration) {
    configs.push(config);
    return peers.shift()!.rtc();
  }});
  try {
    const data = { signaling, crypto, timeoutMs: 2_000, pollIntervalMs: 100,
      onMessage: (message: { text: string }) => messages.push(message.text) };
    const relay = { url: "turns:example.invalid:5349?transport=tcp", username: "test-name",
      credential: "test-secret", expiresAt: Date.now() + 20_000 };
    await assert.rejects(createSdkOwner({ ...data, ice: { mode: "direct-preferred",
      relays: [{ ...relay, expiresAt: Date.now() - 1 }] } }), /Invalid or expired/);
    assert.equal(configs.length, 0);
    assert.equal(signaling.wire.length, 0);
    const owner = await createSdkOwner({ ...data, ice: { mode: "direct-preferred", relays: [relay], stunUrls:["stun:stun.example.invalid:3478"] } });
    let guest: Awaited<ReturnType<typeof joinSdkGuest>> | undefined;
    try {
      guest = await joinSdkGuest(owner.invite, { ...data, ice: { mode: "relay-only", relays: [relay] } });
      await Promise.all([owner.ready, guest.ready]);
      assert.deepEqual(configs.map(config => config.iceTransportPolicy), ["all", "relay"]);
      assert.deepEqual(configs[0].iceServers?.map(server=>server.urls),["stun:stun.example.invalid:3478",relay.url]);
      assert.equal(configs.every(config => config.iceCandidatePoolSize === 0), true);
      const stats = new Map<string, unknown>([
        ["transport", { type: "transport", selectedCandidatePairId: "pair" }],
        ["pair", { type: "candidate-pair", state: "succeeded", localCandidateId: "local", remoteCandidateId: "remote" }],
        ["local", { type: "local-candidate", candidateType: "host", address: "private-address" }],
        ["remote", { type: "remote-candidate", candidateType: "host" }],
      ]) as unknown as RTCStatsReport;
      const observed = Object.assign(localOwner, { iceConnectionState: "connected" as RTCIceConnectionState, getStats: async () => stats });
      assert.deepEqual(await owner.getSelectedIcePath(), {kind:"direct",local:"host",remote:"host",localRelayProtocol:null});
      observed.iceConnectionState = "checking";
      assert.equal(await owner.getSelectedIcePath(), null);
      observed.iceConnectionState = "connected";
      let releaseStats!: (value: RTCStatsReport) => void;
      observed.getStats = () => new Promise(resolve => { releaseStats = resolve; });
      const stale = owner.getSelectedIcePath();
      observed.iceConnectionState = "checking";
      observed.dispatchEvent(new Event("iceconnectionstatechange"));
      observed.iceConnectionState = "connected";
      observed.dispatchEvent(new Event("iceconnectionstatechange"));
      releaseStats(stats);
      assert.equal(await stale, null, "transient ICE outage cannot reuse a late transport sample");
      observed.getStats = async () => stats;
      assert.equal((await owner.getSelectedIcePath())?.kind, "direct");
      await owner.send("local private content");
      await until(() => messages.length === 1);
      assert.deepEqual(messages, ["local private content"]);
      const wire = JSON.stringify(signaling.wire);
      assert.doesNotMatch(wire, /local private content|test-name|test-secret|turns:|stun:stun\.example/);
      assert.equal(wire.includes(owner.invite.invitation), false);
      await owner.close();
      await until(() => guest?.state === "closed");
    } finally {
      await owner.close();
      await guest?.close();
    }
  } finally {
    if (old) Object.defineProperty(globalThis, "RTCPeerConnection", old);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
  }
});

test("main pair controller wired to the peer SDK wrapper applies relay-only to its actual RTC factory",async()=>{
  const {owner,signaling}=setup();
  const configs:RTCIceServer[][]=[];
  const previous=Object.getOwnPropertyDescriptor(globalThis,"RTCPeerConnection");
  Object.defineProperty(globalThis,"RTCPeerConnection",{configurable:true,value:function(config:RTCConfiguration){
    configs.push(config.iceServers??[]);assert.equal(config.iceTransportPolicy,"relay");return owner.rtc();
  }});
  const controller=new PeerRoomController({provider:()=>signaling,createOwner:createSdkOwner,joinGuest:joinSdkGuest,render:()=>{}});
  try{
    const relay={url:"turns:relay.example.invalid:5349?transport=tcp",username:"temp-user",credential:"temp-pass",expiresAt:Date.now()+20_000};
    const pending=controller.create("https://signal.example.test","uapg1_"+Buffer.alloc(32,3).toString("base64url"),{mode:"relay-only",relays:[relay]});
    await delay(0);
    assert.equal(configs.length,1);
    assert.deepEqual(configs[0].map(server=>server.urls),[relay.url]);
    assert.equal(controller.view.state,"connecting");
    controller.close();await pending;
  }finally{
    controller.close();
    if(previous)Object.defineProperty(globalThis,"RTCPeerConnection",previous);else Reflect.deleteProperty(globalThis,"RTCPeerConnection");
  }
});

test("selected ICE path reports actual candidate types without copying addresses, URLs, or unselected pairs", async () => {
  const stats = new Map<string, unknown>([
    ["transport", { type: "transport", selectedCandidatePairId: "selected" }],
    ["selected", { type: "candidate-pair", state: "succeeded", localCandidateId: "local", remoteCandidateId: "remote" }],
    ["unselected", { type: "candidate-pair", state: "succeeded", localCandidateId: "relay", remoteCandidateId: "remote" }],
    ["relay", { type: "local-candidate", candidateType: "relay", relayProtocol: "tls", url: "turns:private.invalid" }],
    ["local", { type: "local-candidate", candidateType: "host", address: "private-address" }],
    ["remote", { type: "remote-candidate", candidateType: "host" }],
  ]);
  const peer = { getStats: async () => stats as unknown as RTCStatsReport };
  assert.deepEqual(await readSelectedPeerIcePath(peer), { kind: "direct", local: "host", remote: "host", localRelayProtocol: null });
  stats.set("transport", { type: "transport", selectedCandidatePairId: "unselected" });
  assert.deepEqual(await readSelectedPeerIcePath(peer), { kind: "relay", local: "relay", remote: "host", localRelayProtocol: "tls" });
  stats.delete("transport");
  assert.equal(await readSelectedPeerIcePath(peer), null);
});
