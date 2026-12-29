/** Host-supplied temporary TURN credentials. This helper performs no network or storage I/O. */
export interface TemporaryTurnRelay {
  readonly url: string;
  readonly username: string;
  readonly credential: string;
  readonly expiresAt: number;
}

export type PeerIcePolicy =
  | { readonly mode: "host-only" }
  | { readonly mode: "direct-preferred"; readonly relays?: readonly TemporaryTurnRelay[]; readonly stunUrls?: readonly string[] }
  | { readonly mode: "relay-only"; readonly relays: readonly TemporaryTurnRelay[] };

function invalid(): never { throw new Error("Invalid or expired temporary TURN relay configuration."); }

function printableCredential(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max && !/[^\x21-\x7e]/.test(value);
}

function validHost(host: string): boolean {
  try {
    if (!host.startsWith("[") && (host.length > 253 || host.split(".").some(label =>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) return false;
    const parsed = new URL("https://" + host).hostname;
    return !!parsed && !parsed.startsWith(".") && !parsed.endsWith(".");
  } catch { return false; }
}
function turnServers(relays: readonly TemporaryTurnRelay[], now: number, allowEmpty = false): RTCIceServer[] {
  if (!Array.isArray(relays) || relays.length > 4 || (!allowEmpty && relays.length < 1) || !Number.isFinite(now)) invalid();
  const iceServers = Array.from(relays, relay => {
    const url = typeof relay?.url === "string"
      ? /^turns:([a-z0-9.-]{1,253}|\[[a-f0-9:]{2,45}\])(?::([1-9]\d{0,4}))?\?transport=tcp$/i.exec(relay.url)
      : null;
    if (!url || url[0] !== relay.url || (url[2] && Number(url[2]) > 65535) ||
        !printableCredential(relay.username, 256) || !printableCredential(relay.credential, 512) ||
        !Number.isSafeInteger(relay.expiresAt) || relay.expiresAt <= now || relay.expiresAt > now + 60 * 60_000) {
      invalid();
    }
    if (!validHost(url[1])) invalid();
    return { urls: relay.url, username: relay.username, credential: relay.credential };
  });
  return iceServers;
}
function stunServers(urls: readonly string[]): RTCIceServer[] {
  if (!Array.isArray(urls) || urls.length > 4) invalid();
  return Array.from(urls, raw => {
    const parsed = typeof raw === "string"
      ? /^stun:([a-z0-9.-]{1,253}|\[[a-f0-9:]{2,45}\])(?::([1-9]\d{0,4}))?$/i.exec(raw)
      : null;
    if (!parsed || parsed[0] !== raw || parsed[2] && Number(parsed[2]) > 65535 || !validHost(parsed[1])) invalid();
    return { urls: raw };
  });
}

/** Turn on TLS TURN and suppress non-relay ICE candidates for this connection. */
export function relayOnlyRtcConfig(relays: readonly TemporaryTurnRelay[], now = Date.now()): RTCConfiguration {
  return { iceServers: turnServers(relays, now), iceTransportPolicy: "relay", iceCandidatePoolSize: 0 };
}

/** Allow direct and relay candidates. The browser makes the actual ICE selection. */
export function directPreferredRtcConfig(relays: readonly TemporaryTurnRelay[] = [], now = Date.now(), stunUrls: readonly string[] = []): RTCConfiguration {
  const iceServers=[...stunServers(stunUrls),...turnServers(relays,now,true)];
  if (!iceServers.length) invalid();
  return { iceServers, iceTransportPolicy: "all", iceCandidatePoolSize: 0 };
}

/** Build a fresh browser configuration without default network ICE services. */
export function peerRtcConfig(policy: PeerIcePolicy = { mode: "host-only" }, now = Date.now()): RTCConfiguration {
  switch (policy?.mode) {
    case "host-only": return { iceServers: [], iceCandidatePoolSize: 0 };
    case "direct-preferred": return directPreferredRtcConfig(policy.relays ?? [], now, policy.stunUrls ?? []);
    case "relay-only": return relayOnlyRtcConfig(policy.relays, now);
    default: return invalid();
  }
}
