import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { webcrypto } from "node:crypto";
import { BrowserPeerDataSession } from "../collaboration/peer-browser-session.js";
import { PeerDataSession, type PeerDataTransport } from "../collaboration/peer-data-channel.js";
import { createBrowserPeerInvitation } from "../collaboration/peer-webcrypto.js";
const crypto = webcrypto as unknown as Crypto;
class Wire extends EventTarget implements PeerDataTransport {
  label = "uap-peer-v1"; protocol = "uap-peer-v1"; ordered = true;
  maxRetransmits: number | null = null; maxPacketLifeTime: number | null = null;
  readyState: RTCDataChannelState = "connecting";
  bufferedAmount = 0; fail = false;
  peer?: Wire; sent: string[] = [];
  send(data: string) {
    if (this.fail || this.readyState !== "open") throw new Error("broken");
    this.sent.push(data);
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
function wires() {
  const owner = new Wire(), guest = new Wire();
  owner.peer = guest; guest.peer = owner;
  return { owner, guest };
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await delay(5);
  }
  assert.fail("condition timed out");
}
function pair(mixed: boolean) {
  const wire = wires(), invitation = createBrowserPeerInvitation("browser-room", Date.now(), crypto);
  const ownerMessages: string[] = [], guestMessages: string[] = [];
  const owner = new BrowserPeerDataSession({ invitation, role: "owner", transport: wire.owner, crypto,
    onMessage: m => ownerMessages.push(m.text) });
  const options = { invitation, role: "guest" as const, transport: wire.guest, onMessage: (m: { text: string }) => guestMessages.push(m.text) };
  const guest = mixed ? new PeerDataSession(options) : new BrowserPeerDataSession({ ...options, crypto });
  return { wire, owner, guest, ownerMessages, guestMessages,
    async open() {
      owner.start(); guest.start(); wire.owner.open(); wire.guest.open();
      await until(() => owner.state === "ready" && guest.state === "ready");
    },
  };
}
test("browser session with real Web Crypto exchanges encrypted v1 records with both browser and Node session", async () => {
  for (const mixed of [true, false]) {
    const p = pair(mixed);
    try {
      await assert.rejects(p.owner.send("not ready"));
      await p.open();
      await p.owner.send("private browser message 🔒");
      await p.guest.send("reply");
      await until(() => p.ownerMessages.length === 1 && p.guestMessages.length === 1);
      assert.deepEqual(p.ownerMessages, ["reply"]);
      assert.deepEqual(p.guestMessages, ["private browser message 🔒"]);
      assert.equal(p.wire.owner.sent.some(x => x.includes("private browser")), false);
      await p.owner.close();
      await until(() => p.guest.state === "closed");
      await assert.rejects(p.owner.send("closed"));
    } finally { await p.owner.close(); await p.guest.close(); }
  }
});
test("browser async inbound records are serialized; bounded burst is received in order and overflow fails closed", async () => {
  const p = pair(true);
  try {
    await p.open();
    for (let i = 0; i < 20; i++) p.guest.send("ordered " + i);
    await until(() => p.ownerMessages.length === 20);
    assert.deepEqual(p.ownerMessages, Array.from({ length: 20 }, (_, i) => "ordered " + i));
    // Synchronous Node sends can outrun browser crypto; excess pending work
    // must close the session instead of buffering arbitrarily.
    for (let i = 0; i < 40; i++) p.guest.send("burst " + i);
    await until(() => p.owner.state === "closed");
    assert.ok(p.ownerMessages.length < 60);
    await until(() => p.guest.state === "closed");
  } finally { await p.owner.close(); await p.guest.close(); }
});
test("browser concurrent sends and transport backpressure do not consume a second nonce; pending send is retired on close", async () => {
  const p = pair(false);
  try {
    await p.open();
    p.wire.owner.bufferedAmount = 256 * 1024;
    await assert.rejects(p.owner.send("blocked"));
    p.wire.owner.bufferedAmount = 0;
    const pending = p.owner.send("one");
    await assert.rejects(p.owner.send("concurrent"));
    await pending;
    await p.owner.send("two");
    await until(() => p.guestMessages.length === 2);
    assert.deepEqual(p.guestMessages, ["one", "two"]);
    const closePending = p.owner.send("must not send after close");
    await p.owner.close();
    await assert.rejects(closePending);
    await until(() => p.guest.state === "closed");
    assert.deepEqual(p.guestMessages, ["one", "two"]);
  } finally { await p.owner.close(); await p.guest.close(); }
});
test("browser session rejects malformed/replayed frames, never exposes them as messages", async () => {
  const p = pair(true);
  try {
    await p.open();
    p.guest.send("first");
    await until(() => p.ownerMessages.length === 1);
    p.wire.owner.dispatchEvent(new MessageEvent("message", { data: p.wire.guest.sent.at(-1) }));
    await until(() => p.owner.state === "closed");
    assert.deepEqual(p.ownerMessages, ["first"]);
  } finally { await p.owner.close(); await p.guest.close(); }
  const another = pair(false);
  try {
    await another.open();
    another.wire.owner.dispatchEvent(new MessageEvent("message", { data: new Uint8Array([1]) }));
    assert.equal(another.owner.state, "closed");
  } finally { await another.owner.close(); await another.guest.close(); }
});
test("browser timeout or closed transport invalidates pending handshake", async () => {
  const t = new Wire();
  const session = new BrowserPeerDataSession({ invitation: createBrowserPeerInvitation("test", Date.now(), crypto),
    role: "owner", transport: t, crypto, handshakeTimeoutMs: 20, onMessage: () => assert.fail("not ready") });
  session.start(); t.open();
  await until(() => session.state === "closed");
  assert.equal(t.readyState, "closed");
  const t2 = new Wire();
  const another = new BrowserPeerDataSession({ invitation: createBrowserPeerInvitation("test", Date.now(), crypto),
    role: "owner", transport: t2, crypto, onMessage: () => assert.fail("not ready") });
  another.start(); t2.open();
  await another.close();
  await delay(10);
  assert.equal(t2.sent.length, 0);
});
test("connectivity gate throwing after encryption retires session rather than leaving a nonce gap", async () => {
  const wire = wires(), invitation = createBrowserPeerInvitation("gate-test", Date.now(), crypto);
  let calls = 0;
  const received: string[] = [];
  const owner = new BrowserPeerDataSession({ invitation, role: "owner", transport: wire.owner, crypto,
    onMessage: () => {}, canSend: () => {
      if (++calls === 2) throw Error("connectivity unavailable");
      return true;
    } });
  const guest = new PeerDataSession({ invitation, role: "guest", transport: wire.guest,
    onMessage: m => received.push(m.text) });
  try {
    owner.start();guest.start();wire.owner.open();wire.guest.open();
    await until(() => owner.state === "ready" && guest.state === "ready");
    const before = wire.owner.sent.length;
    await assert.rejects(owner.send("must not leave the device"));
    assert.equal(owner.state, "closed");
    await until(() => guest.state === "closed");
    assert.equal(wire.owner.sent.length, before);
    assert.deepEqual(received, []);
    await assert.rejects(owner.send("never reuse the sequence"));
  } finally { await owner.close(); guest.close(); }
});

test("TURN deadline fences queued inbound and pending outbound even before delayed timer runs",async t=>{
  const wire=wires(),now=Date.now(),expiry=now+30_000,invitation=createBrowserPeerInvitation("relay-expiry",now,crypto);
  let clock=now;
  t.mock.method(Date,"now",()=>clock);
  const received:string[]=[];
  const owner=new BrowserPeerDataSession({invitation,role:"owner",transport:wire.owner,crypto,relayExpiresAt:expiry,onMessage:m=>received.push(m.text)});
  const guest=new PeerDataSession({invitation,role:"guest",transport:wire.guest,onMessage:m=>received.push(m.text)});
  try{
    owner.start();guest.start();wire.owner.open();wire.guest.open();
    await until(()=>owner.state==="ready"&&guest.state==="ready");
    const before=wire.owner.sent.length;
    guest.send("queued inbound");
    const outbound=owner.send("pending outbound");
    clock=expiry;
    await assert.rejects(outbound);
    assert.equal(owner.state,"closed");assert.equal(wire.owner.sent.length,before);assert.deepEqual(received,[]);
    await assert.rejects(owner.send("late"));await owner.close();assert.equal(wire.owner.sent.length,before);
  }finally{await owner.close();guest.close();}
});
test("TURN timer terminates idle established browser session without requiring another operation",async()=>{
  const wire=wires(),expiry=Date.now()+250,invitation=createBrowserPeerInvitation("relay-timer",Date.now(),crypto);
  const states:string[]=[];
  const owner=new BrowserPeerDataSession({invitation,role:"owner",transport:wire.owner,crypto,relayExpiresAt:expiry,onMessage:()=>{},onState:s=>states.push(s)});
  const guest=new PeerDataSession({invitation,role:"guest",transport:wire.guest,onMessage:()=>{}});
  try{
    owner.start();guest.start();wire.owner.open();wire.guest.open();
    await until(()=>states.includes("ready"));
    const before=wire.owner.sent.length;
    await until(()=>states.includes("closed"));
    assert.equal(wire.owner.readyState,"closed");assert.equal(wire.owner.sent.length,before);
  }finally{await owner.close();guest.close();}
});
