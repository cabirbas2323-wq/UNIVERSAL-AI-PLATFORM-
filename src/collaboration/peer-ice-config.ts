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

/** Parse the actual credential expiry supplied by its issuer, not an estimated TTL. */
export function parseTemporaryTurnExpiryUtc(value: unknown, now = Date.now()): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) invalid();
  const time = Date.parse(value), canonical = value.length === 20 ? value.slice(0,-1) + ".000Z" : value;
  if (!Number.isFinite(now) || !Number.isSafeInteger(time) || new Date(time).toISOString() !== canonical ||
      time <= now || time > now + 60 * 60_000) invalid();
  return time;
}

/** Validate one explicitly entered network policy before consuming an invite or grant. */
export function capturePeerIcePolicy(mode: string, fields: {
  url: string; username: string; credential: string; expiryUtc: string; stun: string;
}, now = Date.now()): PeerIcePolicy | undefined {
  if (mode === "host-only") return undefined;
  if (mode !== "direct-preferred" && mode !== "relay-only") invalid();
  const {url, username, credential, expiryUtc, stun} = fields;
  const hasTurn = mode === "relay-only" || !!(url || username || credential || expiryUtc);
  const uapCredential = /^(?:uapg1_)?[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
  if (hasTurn && [username, credential].some(v => uapCredential.test(v) || v.startsWith("uapg1_") || v.startsWith("uapd1_"))) invalid();
  const relays = hasTurn ? [{url, username, credential, expiresAt: parseTemporaryTurnExpiryUtc(expiryUtc, now)}] : [];
  const policy: PeerIcePolicy = mode === "relay-only" ? {mode, relays} :
    {mode, relays, ...(stun ? {stunUrls: [stun]} : {})};
  peerRtcConfig(policy, now);
  return policy;
}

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

/** Keep the earliest actual local relay expiry alongside the detached native
 * ICE configuration. The deadline is local-only, not signaling metadata. */
export function capturePeerRtcConfig(policy: PeerIcePolicy = {mode:"host-only"}, now = Date.now()):
  {rtcConfig: RTCConfiguration; relayExpiresAt?: number} {
  const rtcConfig = peerRtcConfig(policy,now);
  const relays = policy.mode === "host-only" ? [] : policy.relays ?? [];
  return {rtcConfig, ...(relays.length ? {relayExpiresAt: Math.min(...relays.map(r=>r.expiresAt))} : {})};
}
/** Raw trusted hosts must also supply the known expiry for configured TURN. */
export function validateRelayDeadline(config: RTCConfiguration | undefined, expiresAt: number | undefined, now = Date.now()): void {
  const hasTurn = config?.iceServers?.some(server => [server.urls].flat().some(url => typeof url==="string" && /^turns?:/i.test(url.trim()))) ?? false;
  if (expiresAt===undefined) { if(hasTurn) invalid(); return; }
  if (!Number.isFinite(now)||!Number.isSafeInteger(expiresAt)||expiresAt<=now||expiresAt>now+3600000) invalid();
}
export function relayDeadlineExpired(expiresAt: number | undefined, now = Date.now()): boolean {
  return expiresAt!==undefined && (!Number.isFinite(now)||now>=expiresAt);
}
