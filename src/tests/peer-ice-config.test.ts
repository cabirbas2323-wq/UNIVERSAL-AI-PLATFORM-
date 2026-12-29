import assert from "node:assert/strict";
import { test } from "node:test";
import { directPreferredRtcConfig, peerRtcConfig, relayOnlyRtcConfig } from "../collaboration/peer-ice-config.js";

test("opt-in TURN uses a detached TLS relay-only configuration and rejects invalid credentials", () => {
  const now = 1000;
  const relay = { url: "turns:relay.example.invalid:5349?transport=tcp", username: "fixture",
    credential: "fixture-password", expiresAt: now + 5000 };
  const config = relayOnlyRtcConfig([relay], now);
  assert.equal(config.iceTransportPolicy, "relay");
  assert.equal(config.iceCandidatePoolSize, 0);
  relay.username = "modified";
  assert.equal(config.iceServers?.[0].username, "fixture");
  for (const bad of [
    { url: "turn:relay.example.invalid?transport=tcp" },
    { url: "turns:user@relay.example.invalid:5349?transport=tcp" },
    { url: "turns:relay.example.invalid:99999?transport=tcp" },
    { url: "turns:relay..example.invalid:5349?transport=tcp" },
    { url: "turns:-relay.example.invalid:5349?transport=tcp" },
    { expiresAt: now },
    { expiresAt: now + 60 * 60_000 + 1 },
    { credential: "contains a space" },
    { credential: "fixture-password\n" },
    { username: "fixture\n" },
    { url: relay.url + "\n" },
  ]) assert.throws(() => relayOnlyRtcConfig([{ ...relay, ...bad }], now), /Invalid or expired/);
});

test("direct-preferred advertises only explicit temporary TLS TURN and allows browser-selected direct candidates", () => {
  const now = 1000;
  const relay = { url: "turns:relay.example.invalid:5349?transport=tcp", username: "ephemeral",
    credential: "fixture-secret", expiresAt: now + 10_000 };
  assert.deepEqual(peerRtcConfig(), { iceServers: [], iceCandidatePoolSize: 0 });
  assert.deepEqual(peerRtcConfig({ mode: "host-only" }), peerRtcConfig());
  const direct = peerRtcConfig({ mode: "direct-preferred", relays: [relay] }, now);
  assert.equal(direct.iceTransportPolicy, "all");
  assert.equal(direct.iceCandidatePoolSize, 0);
  assert.deepEqual(direct.iceServers, relayOnlyRtcConfig([relay], now).iceServers);
  assert.throws(() => directPreferredRtcConfig([], now), /Invalid or expired/);
  assert.throws(() => directPreferredRtcConfig([relay], relay.expiresAt), error => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /fixture-secret|relay\.example|ephemeral/);
    return true;
  });
  assert.throws(() => directPreferredRtcConfig([{ ...relay, url: "stun:example.invalid" }], now), /Invalid or expired/);
});

test("STUN is opt-in, bounded and host-validated; it is never enabled by host-only or relay-only modes",()=>{
 const now=1000;
 assert.deepEqual(peerRtcConfig(),{iceServers:[],iceCandidatePoolSize:0});
 assert.deepEqual(peerRtcConfig({mode:"direct-preferred",stunUrls:["stun:stun.example:3478"]},now),{
  iceServers:[{urls:"stun:stun.example:3478"}],iceTransportPolicy:"all",iceCandidatePoolSize:0});
 assert.equal(peerRtcConfig({mode:"relay-only",relays:[{url:"turns:relay.example:5349?transport=tcp",username:"u",credential:"p",expiresAt:now+1000}]},now).iceServers?.length,1);
 for(const stun of ["stuns:stun.example","stun:user@stun.example","stun:stun..example","stun:-host.example","stun:stun.example:99999","stun:stun.example/path","stun:stun.example?x=1"])
  assert.throws(()=>peerRtcConfig({mode:"direct-preferred",stunUrls:[stun]},now),/Invalid or expired/);
 assert.throws(()=>peerRtcConfig({mode:"direct-preferred",stunUrls:Array(5).fill("stun:stun.example")},now),/Invalid or expired/);
});
