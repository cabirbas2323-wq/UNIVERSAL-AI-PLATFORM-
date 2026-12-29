/** Host-supplied temporary TURN credentials. This helper performs no network or storage I/O. */
export interface TemporaryTurnRelay {
  readonly url: string;
  readonly username: string;
  readonly credential: string;
  readonly expiresAt: number;
}

export type PeerIcePolicy =
  | { readonly mode: "host-only" }
  | { readonly mode: "direct-preferred" | "relay-only"; readonly relays: readonly TemporaryTurnRelay[] };

function invalid(): never { throw new Error("Invalid or expired temporary TURN relay configuration."); }

function printableCredential(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max && !/[^\x21-\x7e]/.test(value);
}

function turnRtcConfig(
  relays: readonly TemporaryTurnRelay[], policy: RTCIceTransportPolicy, now: number,
): RTCConfiguration {
  if (!Array.isArray(relays) || relays.length < 1 || relays.length > 4 || !Number.isFinite(now)) invalid();
  const iceServers = Array.from(relays, relay => {
    const url = typeof relay?.url === "string"
      ? /^turns:([a-z0-9.-]{1,253}|\[[a-f0-9:]{2,45}\])(?::([1-9]\d{0,4}))?\?transport=tcp$/i.exec(relay.url)
      : null;
    if (!url || url[0] !== relay.url || (url[2] && Number(url[2]) > 65535) ||
        !printableCredential(relay.username, 256) || !printableCredential(relay.credential, 512) ||
        !Number.isSafeInteger(relay.expiresAt) || relay.expiresAt <= now || relay.expiresAt > now + 60 * 60_000) {
      invalid();
    }
    try {
      if (!url[1].startsWith("[") && (url[1].length > 253 || url[1].split(".").some(label =>
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) invalid();
      const host = new URL("https://" + url[1]).hostname;
      if (!host || host.startsWith(".") || host.endsWith(".")) invalid();
    } catch { invalid(); }
    return { urls: relay.url, username: relay.username, credential: relay.credential };
  });
  return { iceServers, iceTransportPolicy: policy, iceCandidatePoolSize: 0 };
}

/** Turn on TLS TURN and suppress non-relay ICE candidates for this connection. */
export function relayOnlyRtcConfig(relays: readonly TemporaryTurnRelay[], now = Date.now()): RTCConfiguration {
  return turnRtcConfig(relays, "relay", now);
}

/** Allow direct and relay candidates. The browser makes the actual ICE selection. */
export function directPreferredRtcConfig(relays: readonly TemporaryTurnRelay[], now = Date.now()): RTCConfiguration {
  return turnRtcConfig(relays, "all", now);
}

/** Build a fresh browser configuration without default network ICE services. */
export function peerRtcConfig(policy: PeerIcePolicy = { mode: "host-only" }, now = Date.now()): RTCConfiguration {
  switch (policy?.mode) {
    case "host-only": return { iceServers: [], iceCandidatePoolSize: 0 };
    case "direct-preferred": return directPreferredRtcConfig(policy.relays, now);
    case "relay-only": return relayOnlyRtcConfig(policy.relays, now);
    default: return invalid();
  }
}
