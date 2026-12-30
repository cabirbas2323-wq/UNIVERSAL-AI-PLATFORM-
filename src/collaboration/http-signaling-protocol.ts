/** Browser/Worker-compatible wire validation. No Node runtime imports. */
import { cleanDataChannelSignal, type DataChannelDescription } from "./peer-sdp.js";
export const SIGNALING_BASE_PATH = "/v1/signaling";
export const SIGNALING_ROUTES = ["grant", "revoke-grant", "create", "join", "publish", "poll", "close"] as const;
export type SignalingRoute = typeof SIGNALING_ROUTES[number];
export const MAX_SIGNALING_JSON_BYTES = 40 * 1024;
export const SIGNALING_TTL_MS = 5 * 60_000;

export function validConnectionId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}
export function validCapabilityToken(value: unknown): value is string {
  // 32 bytes = 43 base64url characters, with the final two bits necessarily 0.
  return typeof value === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
}
/** Scoped owner create grants use a distinct marker so public UI can reject the legacy operator secret. */
export function validCreateGrantToken(value: unknown): value is string {
  return typeof value === "string" && /^uapg1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
}
/** Trio owns two independent signaling rooms, so each owner create needs a distinct bearer grant. */
export function validDistinctCreateGrants(value: unknown): value is readonly [string, string] {
  return Array.isArray(value) && value.length === 2 && validCreateGrantToken(value[0]) &&
    validCreateGrantToken(value[1]) && value[0] !== value[1];
}
export function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
export function routeFrom(url: URL): SignalingRoute | null {
  if (url.search || url.hash) return null;
  return SIGNALING_ROUTES.find(r => url.pathname === SIGNALING_BASE_PATH + "/" + r) ?? null;
}
export function isLocalHttp(url: URL): boolean {
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}
export function isAllowedTransport(url: URL, allowLoopbackHttp: boolean): boolean {
  return !url.username && !url.password &&
    (url.protocol === "https:" || (allowLoopbackHttp && isLocalHttp(url)));
}
export class WireError extends Error {
  constructor(readonly status: number) { super("Signaling request rejected."); }
}
function invalid(): never { throw new WireError(400); }
const ip = "(?:[0-9]{1,3}(?:\\.[0-9]{1,3}){3}|[A-Fa-f0-9:]{2,45})";
const originLine = new RegExp("^o=- [0-9]{1,20} [0-9]{1,20} IN IP[46] " + ip + "$");
const connectionLine = new RegExp("^c=IN IP[46] " + ip + "$");
const boundedUnsigned = (value: string, max: number) =>
  /^[0-9]{1,10}$/.test(value) && Number(value) <= max;
function safeCandidateExtensions(line: string): boolean {
  // Base field syntax was already validated by the shared peer parser.
  const fields = line.slice("a=candidate:".length).split(" ");
  const host = fields[4];
  if (!(new RegExp("^" + ip + "$").test(host) ||
      /^[a-f0-9-]{8,63}\.local$/i.test(host))) return false;
  for (let i = 8; i < fields.length; i += 2) {
    const [key, value] = [fields[i], fields[i + 1]];
    if (key === "raddr") {
      if (!new RegExp("^" + ip + "$").test(value)) return false;
    } else if (key === "rport") {
      if (!boundedUnsigned(value, 65535)) return false;
    } else if (["generation", "network-id", "network-cost"].includes(key)) {
      if (!boundedUnsigned(value, 0xffffffff)) return false;
    } else if (key === "tcptype") {
      if (!/^(active|passive|so)$/.test(value)) return false;
    } else if (key === "ufrag") {
      if (!/^[A-Za-z0-9+/]{4,256}$/.test(value)) return false;
    } else return false;
  }
  return true;
}
/** More restrictive network boundary than local SDP parser. It accepts a
 * known browser data-channel subset and rejects arbitrary attribute names,
 * media, and data fields. It is NOT a complete SDP validator or DLP: ICE
 * credential/fingerprint/candidate fields remain an inherent covert channel. */
export function cleanHttpSignal(value: unknown): DataChannelDescription {
  let description: DataChannelDescription;
  try { description = cleanDataChannelSignal(value); } catch { return invalid(); }
  const lines = description.sdp.split(/\r?\n/).filter(Boolean);
  const singleton = new Set<string>();
  function onlyOnce(name: string): boolean {
    if (singleton.has(name)) return false;
    singleton.add(name); return true;
  }
  for (const line of lines) {
    if (line.startsWith("a=candidate:")) {
      if (!safeCandidateExtensions(line)) invalid();
      continue;
    }
    const rules: Array<[string, boolean]> = [
      ["v", line === "v=0"], ["o", originLine.test(line)], ["s", line === "s=-"], ["t", line === "t=0 0"],
      ["m", /^m=application [1-9][0-9]{0,4} UDP\/DTLS\/SCTP webrtc-datachannel$/.test(line)],
      ["c", connectionLine.test(line)],
      ["group", /^a=group:BUNDLE [0-9]{1,4}$/.test(line)],
      // Chromium emits this bare session-level flag even for data-channel-only SDP.
      ["extmap-allow-mixed", line === "a=extmap-allow-mixed"],
      ["msid-semantic", /^a=msid-semantic: ?WMS ?$/.test(line)],
      ["ufrag", /^a=ice-ufrag:[A-Za-z0-9+/]{4,256}$/.test(line)],
      ["pwd", /^a=ice-pwd:[A-Za-z0-9+/]{22,256}$/.test(line)],
      ["options", /^a=ice-options:trickle(?: renomination)?$/.test(line)],
      ["fingerprint", /^a=fingerprint:sha-256 (?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}$/.test(line)],
      ["setup", /^a=setup:(actpass|active|passive)$/.test(line)],
      ["mid", /^a=mid:[0-9]{1,4}$/.test(line)],
      ["sctp-port", /^a=sctp-port:[1-9][0-9]{0,4}$/.test(line)],
      ["max-message-size", line.startsWith("a=max-message-size:") &&
        boundedUnsigned(line.slice("a=max-message-size:".length), 0xffffffff)],
      ["end", line === "a=end-of-candidates"], ["ice-lite", line === "a=ice-lite"],
    ];
    const match = rules.find(([, ok]) => ok);
    if (!match || !onlyOnce(match[0])) invalid();
  }
  if (!["v", "o", "s", "t", "m", "c", "ufrag", "pwd", "fingerprint", "sctp-port"].every(k => singleton.has(k))) invalid();
  return description;
}
export async function readBoundedJson(message: Request | Response, decode: (text: string) => unknown = JSON.parse): Promise<unknown> {
  const length = message.headers.get("content-length");
  if (length !== null && (!/^\d{1,10}$/.test(length) || Number(length) > MAX_SIGNALING_JSON_BYTES)) {
    throw new WireError(413);
  }
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(message.headers.get("content-type") ?? "")) {
    throw new WireError(415);
  }
  const encoding = message.headers.get("content-encoding");
  if (encoding && encoding !== "identity") throw new WireError(415);
  if (!message.body) invalid();
  const reader = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(new WireError(408));
      void reader.cancel().catch(() => undefined);
    }, 10_000);
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_SIGNALING_JSON_BYTES) { void reader.cancel().catch(() => undefined); throw new WireError(413); }
      chunks.push(next.value);
    }
  } finally {
    if (timeout) clearTimeout(timeout);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return decode(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return invalid(); }
}
