import assert from "node:assert/strict";
import { networkInterfaces } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

const moduleFile = process.env.UAP_WRTC_MODULE;
const sourceRoot = process.env.UAP_RTC_FIXTURE_ROOT;
assert.ok(moduleFile && sourceRoot && isAbsolute(moduleFile) && isAbsolute(sourceRoot),
  "Set UAP_WRTC_MODULE and UAP_RTC_FIXTURE_ROOT to trusted absolute paths.");
const { default: wrtc } = await import(pathToFileURL(moduleFile).href);
const load = file => import(pathToFileURL(join(sourceRoot, "dist", "collaboration", file)).href);
const { InMemorySignalingProvider } = await load("signaling.js");
const { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom } = await load("peer-browser-room.js");

const { RTCPeerConnection } = wrtc;
const allowedAddresses = new Set(Object.values(networkInterfaces()).flat().map(item => item.address));
const mailbox = new InMemorySignalingProvider();
const received = { owner: [], guest: [] };
const payloads = ["owner fixture message", "guest fixture response"];
const descriptions = [];
const signaling = {
  create: () => mailbox.create(),
  join: value => mailbox.join(value),
  poll: cap => mailbox.poll(cap),
  close: cap => mailbox.close(cap),
  publish(cap, description) {
    const candidates = [...description.sdp.matchAll(/^a=candidate:\S+ 1 \S+ \d+ (\S+) \d+ typ (\S+)/gm)];
    assert.ok(candidates.length && candidates.every(([, address, type]) => type === "host" && allowedAddresses.has(address)));
    descriptions.push(description);
    return mailbox.publish(cap, description);
  },
};
const connections = [];
const options = role => ({
  signaling, rtcConfig: { iceServers: [] }, rtcFactory(config) {
    const connection = new RTCPeerConnection(config);
    // Node WebRTC uses the legacy unsigned 16-bit sentinel for omitted values.
    // This harness owns both endpoints and never requests partial reliability.
    const reliable = channel => {
      assert.equal(channel.maxRetransmits, 65535);
      assert.equal(channel.maxPacketLifeTime, 65535);
      Object.defineProperties(channel, {
        maxRetransmits: { value: null }, maxPacketLifeTime: { value: null },
      });
    };
    const create = connection.createDataChannel.bind(connection);
    connection.createDataChannel = (label, config) => {
      assert.equal(config.maxRetransmits, undefined);
      assert.equal(config.maxPacketLifeTime, undefined);
      const channel = create(label, config);
      reliable(channel);
      return channel;
    };
    connection.addEventListener("datachannel", event => reliable(event.channel));
    connections.push(connection);
    return connection;
  },
  onMessage: message => received[role].push(message), pollIntervalMs: 100, timeoutMs: 5000,
});
async function wait(predicate) {
  const end = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error("Peer fixture timed out");
    await delay(20);
  }
}
let owner;
let guest;
try {
  owner = await createBrowserOwnerPeerRoom(options("owner"));
  guest = await joinBrowserGuestPeerRoom(owner.invite, options("guest"));
  await Promise.all([owner.ready, guest.ready]);
  await owner.send(payloads[0]);
  await guest.send(payloads[1]);
  await wait(() => received.owner.length === 1 && received.guest.length === 1);
  assert.equal(received.owner[0].text, payloads[1]);
  assert.equal(received.guest[0].text, payloads[0]);
  assert.deepEqual(descriptions.map(value => value.type), ["offer", "answer"]);
  assert.ok(payloads.every(text => descriptions.every(value => !value.sdp.includes(text))));
  await owner.close();
  await wait(() => guest.state === "closed");
  console.log("PASS actual native WebRTC with host-local ICE candidates, UAP WebCrypto messaging, SDP-only signaling and owner closure.");
} finally {
  await Promise.allSettled([owner?.close(), guest?.close()]);
  for (const connection of connections) connection.close();
}
