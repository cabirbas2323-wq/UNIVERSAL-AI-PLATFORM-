import assert from "node:assert/strict";
import { test } from "node:test";
import { capturePeerRtcConfig, capturePeerIcePolicy, parseTemporaryTurnExpiryUtc, directPreferredRtcConfig, peerRtcConfig, relayOnlyRtcConfig } from "../collaboration/peer-ice-config.js";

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

test("actual UTC expiry accepts canonical timestamps only, bounded to one future hour",()=> {
 const now=Date.parse("2026-12-30T12:00:00.000Z");
 assert.equal(parseTemporaryTurnExpiryUtc("2026-12-30T12:00:01Z",now),now+1000);
 assert.equal(parseTemporaryTurnExpiryUtc("2026-12-30T13:00:00.000Z",now),now+3600000);
 for(const value of ["","2026-12-30T12:00:00Z","2026-12-30T13:00:00.001Z","2026-12-30T12:10:00+00:00","2026-12-30T12:10Z","2026-12-30T12:10:00Z\n","2026-02-30T12:10:00Z","2026-12-30T12:10:00.1Z",null]) assert.throws(()=>parseTemporaryTurnExpiryUtc(value,now),/Invalid or expired/);
});
test("explicit network form validation preserves host-only and STUN-only; incomplete TURN fails closed",()=> {
 const now=Date.parse("2026-12-30T12:00:00.000Z"), empty={url:"",username:"",credential:"",expiryUtc:"",stun:""}, relay={...empty,url:"turns:relay.example:5349?transport=tcp",username:"fixture",credential:"synthetic",expiryUtc:"2026-12-30T12:20:00Z"};
 assert.equal(capturePeerIcePolicy("host-only",relay,now),undefined);
 assert.deepEqual(capturePeerIcePolicy("direct-preferred",{...empty,stun:"stun:example.invalid"},now),{mode:"direct-preferred",relays:[],stunUrls:["stun:example.invalid"]});
 assert.deepEqual(capturePeerIcePolicy("relay-only",relay,now),{mode:"relay-only",relays:[{url:relay.url,username:relay.username,credential:relay.credential,expiresAt:now+1200000}]});
 for(const fields of [empty,{...relay,expiryUtc:""},{...relay,credential:""},{...relay,credential:"uapg1_fixture"},{...empty,expiryUtc:relay.expiryUtc,stun:"stun:example.invalid"}])assert.throws(()=>capturePeerIcePolicy("direct-preferred",fields,now),/Invalid or expired/);
});

test("capture preserves earliest TURN deadline without embedding it in native ICE config",()=>{
 const now=Date.now(),a={url:"turns:example.invalid:5349?transport=tcp",username:"u",credential:"p",expiresAt:now+6000};
 const capture=capturePeerRtcConfig({mode:"direct-preferred",stunUrls:["stun:s.example"],relays:[a,{...a,expiresAt:now+5000}]},now);
 assert.equal(capture.relayExpiresAt,now+5000);assert.doesNotMatch(JSON.stringify(capture.rtcConfig),/expiresAt/);
 assert.equal(capturePeerRtcConfig({mode:"host-only"},now).relayExpiresAt,undefined);
 assert.equal(capturePeerRtcConfig({mode:"direct-preferred",stunUrls:["stun:s.example"]},now).relayExpiresAt,undefined);
});
