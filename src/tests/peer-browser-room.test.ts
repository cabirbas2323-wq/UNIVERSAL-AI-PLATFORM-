import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { webcrypto } from "node:crypto";
import { InMemorySignalingProvider, type SignalingCapability, type SignalDescription } from "../collaboration/signaling.js";
import { createOwnerPeerRoom, joinGuestPeerRoom } from "../collaboration/peer-room.js";
import { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom } from "../collaboration/peer-browser-room.js";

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
