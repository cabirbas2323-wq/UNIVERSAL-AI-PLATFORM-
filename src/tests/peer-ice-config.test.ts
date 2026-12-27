import assert from "node:assert/strict";
import { test } from "node:test";
import { relayOnlyRtcConfig } from "../collaboration/peer-ice-config.js";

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
    { expiresAt: now },
    { expiresAt: now + 60 * 60_000 + 1 },
    { credential: "contains a space" },
  ]) assert.throws(() => relayOnlyRtcConfig([{ ...relay, ...bad }], now), /Invalid or expired/);
});
