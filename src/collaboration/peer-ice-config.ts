/** Host-supplied temporary TURN credentials. This helper performs no network or storage I/O. */
export interface TemporaryTurnRelay {
  readonly url: string;
  readonly username: string;
  readonly credential: string;
  readonly expiresAt: number;
}

/** Turn on TLS TURN and suppress non-relay ICE candidates for this connection. */
export function relayOnlyRtcConfig(relays: readonly TemporaryTurnRelay[], now = Date.now()): RTCConfiguration {
  const invalid = () => new Error("Invalid or expired temporary TURN relay configuration.");
  if (!Array.isArray(relays) || relays.length < 1 || relays.length > 4 || !Number.isFinite(now)) throw invalid();
  const iceServers = relays.map(relay => {
    const url = typeof relay?.url === "string"
      ? /^turns:([a-z0-9.-]{1,253}|\[[a-f0-9:]{2,45}\])(?::([1-9]\d{0,4}))?\?transport=tcp$/i.exec(relay.url)
      : null;
    if (!url || (url[2] && Number(url[2]) > 65535) ||
        typeof relay.username !== "string" || !/^[\x21-\x7e]{1,256}$/.test(relay.username) ||
        typeof relay.credential !== "string" || !/^[\x21-\x7e]{1,512}$/.test(relay.credential) ||
        !Number.isSafeInteger(relay.expiresAt) || relay.expiresAt <= now || relay.expiresAt > now + 60 * 60_000) {
      throw invalid();
    }
    try { new URL("https://" + url[1]); } catch { throw invalid(); }
    return { urls: relay.url, username: relay.username, credential: relay.credential };
  });
  return { iceServers, iceTransportPolicy: "relay", iceCandidatePoolSize: 0 };
}
