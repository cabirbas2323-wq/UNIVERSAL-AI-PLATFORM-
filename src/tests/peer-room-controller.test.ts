import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PeerRoomController, selectedIcePathSummary, type PeerRoomDependencies, type RoomView } from "../collaboration/peer-room-controller.js";
import type { BrowserPeerRoom, BrowserOwnerPeerRoom, BrowserRoomOptions } from "../collaboration/peer-browser-room.js";
import type { PrivateRoomInvite } from "../collaboration/peer-room.js";
import type { SignalingProvider } from "../collaboration/signaling.js";
import type { PeerIcePolicy } from "../collaboration/peer-ice-config.js";
import { HttpSignalingStatusError, httpSignalingGuidance } from "../collaboration/http-signaling.js";

const token = "uapg1_" + "A".repeat(43);
const invite: PrivateRoomInvite = { v: 1, connectionId: "a".repeat(32), ticket: "B".repeat(43), invitation: "private-invite-test" };
const url = "https://signaling.example";
test("selected ICE diagnostics are coarse, validated and never include provider addresses or credentials", () => {
  assert.equal(selectedIcePathSummary(null), "Bağlantı yolu doğrulanamadı");
  assert.equal(selectedIcePathSummary({kind:"direct",local:"srflx",remote:"host",localRelayProtocol:null}), "Doğrudan P2P yolu doğrulandı");
  assert.equal(selectedIcePathSummary({kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls",url:"turns:private.example",credential:"secret"}), "TURN rölesi doğrulandı (TLS)");
  assert.equal(selectedIcePathSummary({kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls",address:"203.0.113.8"}).includes("203.0.113.8"), false);
});
const wrappedInvite = JSON.stringify({ v: 1, origin: url, invite });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((res,rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
class FakeRoom implements BrowserPeerRoom {
  readonly role: "owner" | "guest";
  state: BrowserPeerRoom["state"] = "connecting";
  readonly #ready = deferred<void>();
  readonly ready = this.#ready.promise;
  readonly invite = invite;
  readonly signalingExpiresAt = Date.now() + 300_000;
  readonly messages: string[] = [];
  pending?: ReturnType<typeof deferred<void>>;
  closeCount = 0;
  constructor(role: "owner" | "guest") { this.role = role; void this.ready.catch(() => {}); }
  markReady() { this.state = "ready"; this.#ready.resolve(); }
  async send(text: string) { if (this.state !== "ready") throw new Error("not ready"); this.messages.push(text); await this.pending?.promise; }
  async close() { this.closeCount++; this.state = "closed"; this.#ready.reject(new Error("closed")); }
}
function provider(): SignalingProvider {
  return {
    create: async () => ({ owner: { connectionId: invite.connectionId, token: "C".repeat(43) },
      join: { connectionId: invite.connectionId, ticket: invite.ticket }, expiresAt: Date.now() + 300_000 }),
    join: async () => ({ connectionId: invite.connectionId, token: "D".repeat(43) }),
    publish: async () => {}, poll: async () => null, close: async () => {},
  };
}
function setup(overrides: Partial<PeerRoomDependencies> = {}) {
  const views: RoomView[] = [];
  const providers: (string | undefined)[] = [];
  let ownerOptions!: BrowserRoomOptions & {ice?:PeerIcePolicy}, guestOptions!: BrowserRoomOptions & {ice?:PeerIcePolicy};
  let ownerRoom = new FakeRoom("owner"), guestRoom = new FakeRoom("guest");
  const controller = new PeerRoomController({
    provider: (origin, secret) => { assert.equal(origin, url); providers.push(secret); return provider(); },
    createOwner: async options => { ownerOptions = options; await options.signaling.create(); return ownerRoom as BrowserOwnerPeerRoom; },
    joinGuest: async (code, options) => { assert.deepEqual(code, invite); guestOptions = options; return guestRoom; },
    render: view => views.push(view),
    ...overrides,
  });
  return { controller, views, providers, get ownerOptions() { return ownerOptions; }, get guestOptions() { return guestOptions; },
    get ownerRoom() { return ownerRoom; }, get guestRoom() { return guestRoom; } };
}
test("create status guidance is bounded and the controller explains a rejected grant without reflecting response text", async () => {
  const rejected = new HttpSignalingStatusError("create", 403);
  const guidance = httpSignalingGuidance(rejected);
  assert.match(guidance ?? "", /güncel Worker sürümünü/);
  assert.match(httpSignalingGuidance(new HttpSignalingStatusError("join",403)) ?? "", /yeni bir davet isteyin/);
  const p = setup({provider:(_origin, secret)=>({ ...provider(), create:async()=>{
    if(secret)throw new HttpSignalingStatusError("create",403);
    return provider().create();
  }})});
  await p.controller.create(url, token);
  assert.equal(p.controller.view.error, guidance);
});
test("selected ICE stats cannot block the ready state and a late result after close is discarded", async () => {
  const result=deferred<unknown>();
  let roomRef!:FakeRoom & {getSelectedIcePath:()=>Promise<unknown>};
  const p=setup({createOwner:async options=>{
    roomRef=Object.assign(new FakeRoom("owner"),{getSelectedIcePath:()=>result.promise});
    await options.signaling.create();return roomRef as BrowserOwnerPeerRoom;
  }});
  const pending=p.controller.create(url,token);await delay(0);roomRef.markReady();
  await Promise.race([pending,delay(100).then(()=>{throw new Error("RTC stats blocked room readiness");})]);
  assert.equal(p.controller.view.state,"ready");
  p.controller.close();
  result.resolve({kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"});
  await delay(0);
  assert.equal(p.controller.view.state,"closed");
  assert.equal(p.controller.view.icePath,null);
});
test("a hung optional selected-path stats query times out without changing readiness",async()=>{
  let roomRef!:FakeRoom & {getSelectedIcePath:()=>Promise<unknown>};
  const p=setup({createOwner:async options=>{
    roomRef=Object.assign(new FakeRoom("owner"),{getSelectedIcePath:()=>new Promise(()=>{})});
    await options.signaling.create();return roomRef as BrowserOwnerPeerRoom;
  }});
  const pending=p.controller.create(url,token);await delay(0);roomRef.markReady();await pending;
  await delay(1_050);
  assert.equal(p.controller.view.state,"ready");
  assert.equal(p.controller.view.icePath,null);
  p.controller.close();
});
test("UI keeps the host-only ICE default and forwards explicit temporary TURN policy only to the local SDK", async () => {
  const p = setup(), relay = {url:"turns:relay.example:5349?transport=tcp",username:"ephemeral-user",
    credential:"ephemeral-secret",expiresAt:Date.now()+10*60_000};
  const pending=p.controller.create(url,token,{mode:"direct-preferred",relays:[relay],stunUrls:["stun:stun.example:3478"]});
  await delay(0);
  assert.deepEqual(p.ownerOptions.ice,{mode:"direct-preferred",relays:[relay],stunUrls:["stun:stun.example:3478"]});
  assert.equal(JSON.stringify(p.ownerOptions.signaling).includes(relay.credential),false);
  p.ownerRoom.markReady(); await pending; p.controller.close();
  const guest=setup(), joining=guest.controller.join(url,wrappedInvite,{mode:"direct-preferred",relays:[relay]});
  assert.deepEqual(guest.guestOptions.ice,{mode:"direct-preferred",relays:[relay]});
  guest.guestRoom.markReady(); await joining; guest.controller.close();
  const defaults=setup(), owner=defaults.controller.create(url,token); await delay(0);
  assert.equal(defaults.ownerOptions.ice,undefined);
  defaults.ownerRoom.markReady(); await owner; defaults.controller.close();
});
test("UI reports only sanitized selected ICE path after readiness and clears it on close", async () => {
  let roomRef!:FakeRoom;
  const p=setup({createOwner:async options=>{const room=new FakeRoom("owner") as FakeRoom & {getSelectedIcePath:()=>Promise<unknown>};roomRef=room;
    room.getSelectedIcePath=async()=>({kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls",address:"203.0.113.77",url:"turns:private"});
    await options.signaling.create();return room as BrowserOwnerPeerRoom;}});
  const pending=p.controller.create(url,token);await delay(0);roomRef.markReady();await pending;
  await delay(0);
  assert.deepEqual(p.controller.view.icePath,{kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"});
  p.controller.close();assert.equal(p.controller.view.icePath,null);
});
test("UI owner provisioning uses scoped create grant only in the one-time provider; ready gate and private invite lifetime", async () => {
  const p = setup();
  const pending = p.controller.create(url, token);
  await delay(0);
  assert.deepEqual(p.providers, [undefined, token]);
  assert.equal(p.controller.view.state, "connecting");
  assert.equal(p.controller.view.invite, wrappedInvite);
  assert.equal(JSON.stringify(p.views).includes(token), false);
  // A premature transport-ready callback is not enough.
  p.ownerOptions.onState?.("ready");
  assert.equal(p.controller.view.state, "connecting");
  assert.equal(await p.controller.send("early"), false);
  await assert.rejects(p.ownerOptions.signaling.create()); // token consumed
  p.ownerRoom.markReady();
  await pending;
  assert.equal(p.controller.view.state, "ready");
  assert.equal(p.controller.view.invite, "");
  assert.ok(await p.controller.send("private owner text"));
  p.ownerOptions.onMessage({ sender: "guest", text: "<img onerror=alert(1)>" });
  assert.deepEqual(p.controller.view.transcript, [
    { sender: "owner", text: "private owner text" }, { sender: "guest", text: "<img onerror=alert(1)>" },
  ]);
  p.controller.close();
  assert.equal(p.controller.view.state, "closed");
  assert.deepEqual(p.controller.view.transcript, []);
  assert.equal(p.controller.view.invite, "");
  assert.equal(p.ownerOptions.signal?.aborted, true);
  assert.equal(p.ownerRoom.closeCount, 1);
});
test("public room UI controller rejects the reusable legacy operator secret", async () => {
  const p=setup();
  await p.controller.create(url,"A".repeat(43));
  assert.deepEqual(p.providers,[]);
  assert.match(p.controller.view.error,/Global operatör secret/);
});
test("guest joins without provisioning token, transcript is bounded and remote teardown clears it", async () => {
  const p = setup(), pending = p.controller.join(url, wrappedInvite);
  assert.deepEqual(p.providers, [undefined]);
  p.guestRoom.markReady(); await pending;
  assert.equal(p.controller.view.role, "guest");
  assert.equal(p.controller.view.invite, "");
  for (let i = 0; i < 120; i++) p.guestOptions.onMessage({ sender: "owner", text: "x".repeat(3999) + i % 10 });
  assert.equal(p.controller.view.transcript.length, 25); // 100k char cap
  p.guestOptions.onMessage({ sender: "guest", text: "forged local echo" });
  p.guestOptions.onMessage({ sender: "owner", text: "y".repeat(4001) });
  assert.equal(p.controller.view.transcript.length, 25);
  p.guestOptions.onState?.("closed");
  assert.equal(p.controller.view.state, "closed");
  assert.deepEqual(p.controller.view.transcript, []);
});
test("stale asynchronous room adoption and callbacks cannot replace a newer room", async () => {
  const first = deferred<BrowserOwnerPeerRoom>(), oldRoom = new FakeRoom("owner");
  let oldOptions!: BrowserRoomOptions;
  const p = setup({ createOwner: options => { oldOptions = options; return first.promise; } });
  const oldPending = p.controller.create(url, token);
  p.controller.close();
  const newPending = p.controller.join(url, wrappedInvite);
  p.guestRoom.markReady(); await newPending;
  oldOptions.onState?.("closed"); oldOptions.onMessage({ sender: "guest", text: "stale" });
  first.resolve(oldRoom as BrowserOwnerPeerRoom);
  await oldPending;
  assert.equal(oldRoom.closeCount, 1);
  assert.equal(p.controller.view.state, "ready");
  assert.equal(p.controller.view.role, "guest");
  assert.deepEqual(p.controller.view.transcript, []);
  p.controller.close();
});
test("pending send cannot insert stale text after room close/rejoin; reject concurrent sends", async () => {
  const p = setup(), pending = p.controller.create(url, token);
  await delay(0); p.ownerRoom.markReady(); await pending;
  p.ownerRoom.pending = deferred<void>();
  const send = p.controller.send("pending");
  assert.equal(await p.controller.send("concurrent"), false);
  p.controller.close();
  const join = p.controller.join(url, wrappedInvite);
  p.guestRoom.markReady(); await join;
  p.ownerRoom.pending.resolve();
  assert.equal(await send, false);
  assert.deepEqual(p.controller.view.transcript, []);
  assert.equal(p.controller.view.role, "guest");
  p.controller.close();
});
test("invalid origin and input never call provider or expose token/invite in errors", async () => {
  const p = setup();
  for (const invalid of ["http://signaling.example", "https://user:pw@signaling.example", url + "/path", url + "?", url + "#"]) {
    await p.controller.create(invalid, token);
    assert.equal(p.controller.view.state, "idle");
  }
  await p.controller.create(url, "invalid");
  await p.controller.create(url,token,{mode:"direct-preferred",stunUrls:["stun:user@bad.example"]});
  assert.equal(p.providers.length,0,"invalid ICE endpoint is rejected before signaling");
  await p.controller.join(url, "not json");
  await p.controller.join(url, "x".repeat(2049));
  await p.controller.join("https://wrong.example", wrappedInvite);
  assert.match(p.controller.view.error, /eşleşmiyor/);
  await p.controller.join(url, JSON.stringify(invite)); // old SDK-only invite not accepted in UI
  assert.deepEqual(p.providers, []);
  assert.equal(JSON.stringify(p.views).includes(token), false);
  assert.equal(JSON.stringify(p.views).includes("user:pw"), false);
});
test("failure reports stay generic even when provider error contains secret", async () => {
  const p = setup({ createOwner: async () => { throw new Error(token + " private data"); } });
  const relay={url:"turns:relay.example:5349?transport=tcp",username:"secret-user",credential:"fixture-turn-secret",expiresAt:Date.now()+60_000};
  await p.controller.create(url, token,{mode:"relay-only",relays:[relay]});
  assert.equal(p.controller.view.state, "closed");
  assert.equal(JSON.stringify(p.views).includes(token), false);
  assert.match(p.controller.view.error,/relay-only modunda doğrudan bağlantıya geçiş yoktur/);
  assert.doesNotMatch(JSON.stringify(p.controller.view),/secret-user|fixture-turn-secret|relay\.example/);
});
test("a rejected one-use guest invitation gives recovery guidance instead of ICE troubleshooting", async () => {
  const rejected = new HttpSignalingStatusError("join", 403);
  const p = setup({
    provider: () => ({ ...provider(), join: async () => { throw rejected; } }),
    joinGuest: async (code, options) => {
      assert.deepEqual(code, invite);
      await options.signaling.join({ connectionId: invite.connectionId, ticket: invite.ticket });
      return new FakeRoom("guest");
    },
  });
  await p.controller.join(url, wrappedInvite);
  assert.equal(p.controller.view.state, "closed");
  assert.match(p.controller.view.error, /Davet kullanılmış/);
  assert.match(p.controller.view.error, /yeni bir davet isteyin/);
  assert.doesNotMatch(p.controller.view.error, /TURN|aynı yerel ağ/);
});

test("temporary transport outage disables pair sending, invalidates stale ICE stats and refreshes after recovery", async () => {
  const first=deferred<unknown>(),second=deferred<unknown>();
  let calls=0, room!:FakeRoom, ownerOptions!:BrowserRoomOptions;
  const p=setup({createOwner:async options=>{
    ownerOptions=options;
    room=Object.assign(new FakeRoom("owner"),{getSelectedIcePath:()=> (++calls===1?first.promise:second.promise)});
    await options.signaling.create();return room as BrowserOwnerPeerRoom;
  }});
  const pending=p.controller.create(url,token);
  await delay(0);room.markReady();await pending;await delay(0);
  assert.equal(calls,1);
  assert.ok(await p.controller.send("accepted before outage"));
  ownerOptions.onTransportAvailability?.(false);
  assert.equal(p.controller.view.state,"reconnecting");
  assert.equal(p.controller.view.icePath,null);
  assert.equal(p.controller.view.invite,"");
  assert.equal(await p.controller.send("blocked during outage"),false);
  assert.deepEqual(room.messages,["accepted before outage"]);
  assert.equal(p.controller.view.transcript.length,1);
  ownerOptions.onMessage({sender:"guest",text:"authenticated delayed packet"});
  assert.equal(p.controller.view.transcript.length,2);
  ownerOptions.onTransportAvailability?.(true);
  await delay(0);assert.equal(calls,2);
  assert.equal(p.controller.view.state,"ready");
  assert.equal(p.controller.view.icePath,null);
  first.resolve({kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"});
  await delay(0);
  assert.equal(p.controller.view.icePath,null,"pre-outage stats cannot reappear after recovery");
  second.resolve({kind:"direct",local:"host",remote:"host",localRelayProtocol:null});
  await delay(0);
  assert.deepEqual(p.controller.view.icePath,{kind:"direct",local:"host",remote:"host",localRelayProtocol:null});
  assert.ok(await p.controller.send("accepted after recovery"));
  ownerOptions.onTransportAvailability?.(false);
  ownerOptions.onState?.("closed");
  ownerOptions.onTransportAvailability?.(true);
  assert.equal(p.controller.view.state,"closed");
  assert.equal(p.controller.view.icePath,null);
  assert.deepEqual(p.controller.view.transcript,[]);
  assert.equal(await p.controller.send("late"),false);
});

test("outage during initial authentication cannot expose false readiness or preserve a used invite", async()=>{
  const p=setup(),pending=p.controller.create(url,token);
  await delay(0);
  p.ownerOptions.onTransportAvailability?.(false);
  assert.equal(p.controller.view.state,"connecting");
  p.ownerRoom.markReady();await pending;
  assert.equal(p.controller.view.state,"reconnecting");
  assert.equal(p.controller.view.invite,"");
  assert.equal(await p.controller.send("blocked"),false);
  p.ownerOptions.onTransportAvailability?.(true);
  assert.equal(p.controller.view.state,"ready");
  assert.ok(await p.controller.send("recovered"));
  p.controller.close();
});

test("guest outage fences in-flight sends and terminal owner closure cannot revive local state", async () => {
  const p=setup(),joining=p.controller.join(url,wrappedInvite);
  await delay(0);p.guestRoom.markReady();await joining;
  const inFlight=deferred<void>();p.guestRoom.pending=inFlight;
  const accepted=p.controller.send("already accepted by local transport");
  await delay(0);
  p.guestOptions.onTransportAvailability?.(false);
  assert.equal(p.controller.view.state,"reconnecting");
  assert.equal(p.controller.view.sending,true);
  assert.equal(await p.controller.send("must not queue"),false);
  inFlight.resolve();assert.equal(await accepted,true);
  assert.equal(p.controller.view.sending,false);
  assert.deepEqual(p.controller.view.transcript,[{sender:"guest",text:"already accepted by local transport"}]);
  p.guestOptions.onTransportAvailability?.(true);
  assert.equal(p.controller.view.state,"ready");
  const late=deferred<void>();p.guestRoom.pending=late;
  const lateSend=p.controller.send("late send after owner closure");
  await delay(0);
  p.guestOptions.onTransportAvailability?.(false);
  p.guestOptions.onState?.("closed");
  late.resolve();assert.equal(await lateSend,false);
  p.guestOptions.onTransportAvailability?.(true);
  p.guestOptions.onMessage?.({sender:"owner",text:"late packet"});
  assert.equal(p.controller.view.state,"closed");
  assert.deepEqual(p.controller.view.transcript,[]);
  assert.equal(p.controller.view.sending,false);
});

test("selected path completed null retries only on same ready generation; valid result is surfaced",async()=>{
 let room!:FakeRoom,reads=0;
 const p=setup({createOwner:async options=>{
  room=Object.assign(new FakeRoom("owner"),{getSelectedIcePath:async()=>++reads===1?null:{kind:"relay",local:"relay",remote:"host",localRelayProtocol:"tls"}});
  await options.signaling.create();return room as BrowserOwnerPeerRoom;
 }});
 const pending=p.controller.create(url,token);await delay(0);room.markReady();await pending;
 assert.equal(p.controller.view.state,"ready");assert.equal(await p.controller.send("ready independently of ICE stats"),true);
 await delay(250);assert.equal(reads,2);assert.match(selectedIcePathSummary(p.controller.view.icePath),/TURN rölesi doğrulandı/);
 p.controller.close();
});
test("closing during selected path retry keeps old generation unknown and never reads again",async()=>{
 let room!:FakeRoom,reads=0;
 const p=setup({createOwner:async options=>{
  room=Object.assign(new FakeRoom("owner"),{getSelectedIcePath:async()=>{reads++;return null;}});
  await options.signaling.create();return room as BrowserOwnerPeerRoom;
 }});
 const pending=p.controller.create(url,token);await delay(0);room.markReady();await pending;await delay(0);
 p.controller.close();await delay(500);
 assert.equal(reads,1);assert.equal(p.controller.view.state,"closed");assert.equal(p.controller.view.icePath,null);
});

test("pair controller deadline clears history and refuses pending local acknowledgment or late guest view",async t=>{
 const p=setup(),expiry=Date.now()+30_000;let clock=Date.now();t.mock.method(Date,"now",()=>clock);
 const pending=p.controller.create(url,token,{mode:"direct-preferred",relays:[{url:"turns:relay.example:5349?transport=tcp",username:"fixture",credential:"temporary",expiresAt:expiry}]});
 await delay(0);p.ownerRoom.markReady();await pending;
 assert.equal(await p.controller.send("before"),true);
 p.ownerRoom.pending=deferred<void>();const sending=p.controller.send("pending");
 clock=expiry;p.ownerOptions.onMessage({sender:"guest",text:"late"});p.ownerRoom.pending.resolve();
 assert.equal(await sending,false);assert.equal(await p.controller.send("late"),false);
 assert.equal(p.controller.view.state,"closed");assert.deepEqual(p.controller.view.transcript,[]);assert.match(p.controller.view.error,/TURN süresi doldu/);
});
