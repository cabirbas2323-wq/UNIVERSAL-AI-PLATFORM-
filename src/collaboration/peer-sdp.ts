/** Shared browser/Node, bounded signaling parser. Not a general SDP parser or DLP. */
const MAX_BYTES = 16 * 1024;
const MAX_LINES = 256;
const MAX_CANDIDATES = 32;
export type DataChannelDescription = Readonly<{ type: "offer" | "answer"; sdp: string }>;
function reject(): never { throw new Error("Invalid, expired or unauthorized signaling request."); }
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
const address = /^[A-Za-z0-9.:-]{1,253}$/;
function port(value: string): boolean {
  return /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65535;
}
function candidate(line: string): boolean {
  const fields = line.slice("a=candidate:".length).split(" ");
  if (fields.length < 8 || fields.length > 32 || (fields.length - 8) % 2 !== 0) return false;
  const [foundation, component, transport, priority, host, p, typ, kind] = fields;
  if (!/^[A-Za-z0-9+/]{1,32}$/.test(foundation) || component !== "1" || !/^(?:udp|tcp)$/i.test(transport) ||
    !/^[0-9]{1,10}$/.test(priority) || Number(priority) > 0xffffffff || !address.test(host) ||
    !port(p) || typ !== "typ" || !/^(?:host|srflx|prflx|relay)$/.test(kind)) return false;
  const seen = new Set<string>();
  for (let i = 8; i < fields.length; i += 2) {
    const name = fields[i], value = fields[i + 1];
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || seen.has(name) || !/^[A-Za-z0-9+/_.:-]{1,256}$/.test(value)) return false;
    seen.add(name);
    if (name === "raddr" && !address.test(value)) return false;
    // WebRTC may use related port 0 for privacy-redacted relay candidates.
    if (name === "rport" && value !== "0" && !port(value)) return false;
    if (name === "tcptype" && !/^(?:active|passive|so)$/.test(value)) return false;
  }
  return !/^tcp$/i.test(transport) || seen.has("tcptype");
}
/** Accept exactly one bounded data-channel SDP description with a bounded ICE
 * candidate list. A real peer connection remains responsible for full SDP/ICE
 * validation; arbitrary data can still be hidden in allowed SDP fields. */
export function cleanDataChannelSignal(input: unknown): DataChannelDescription {
  if (!exact(input, ["type", "sdp"]) ||
    (input.type !== "offer" && input.type !== "answer") || typeof input.sdp !== "string" ||
    input.sdp.length > MAX_BYTES || /[^\x20-\x7e\r\n]|\r(?!\n)/.test(input.sdp)) reject();
  // ASCII-only check above ensures character count equals UTF-8 byte count.
  const lines = input.sdp.split(/\r?\n/).filter(Boolean);
  if (lines.length > MAX_LINES || lines.some(line => line.length > 1024 || !/^[a-z]=/.test(line)) ||
    lines[0] !== "v=0") reject();
  const media = lines.filter(line => line.startsWith("m="));
  const application = /^m=application ([1-9][0-9]{0,4}) UDP\/DTLS\/SCTP webrtc-datachannel$/.exec(media[0] ?? "");
  const sctp = lines.filter(line => line.startsWith("a=sctp-port:"));
  const sctpPort = /^a=sctp-port:([1-9][0-9]{0,4})$/.exec(sctp[0] ?? "");
  const fingerprints = lines.filter(line => line.startsWith("a=fingerprint:"));
  const ufrags = lines.filter(line => line.startsWith("a=ice-ufrag:"));
  const passwords = lines.filter(line => line.startsWith("a=ice-pwd:"));
  const candidates = lines.filter(line => line.startsWith("a=candidate:"));
  if (media.length !== 1 || !application || !port(application[1]) ||
    sctp.length !== 1 || !sctpPort || !port(sctpPort[1]) ||
    fingerprints.length !== 1 || !/^a=fingerprint:sha-256 (?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(fingerprints[0]) ||
    ufrags.length !== 1 || !/^a=ice-ufrag:[A-Za-z0-9+/]{4,256}$/.test(ufrags[0]) ||
    passwords.length !== 1 || !/^a=ice-pwd:[A-Za-z0-9+/]{22,256}$/.test(passwords[0]) ||
    candidates.length > MAX_CANDIDATES || !candidates.every(candidate)) reject();
  return { type: input.type, sdp: input.sdp };
}
