/**
 * Experimental signaling-only contract, with an in-process reference mailbox.
 * No HTTP, Cloudflare, WebRTC, chat relay, invite secret or user account access.
 * Uses non-trickle negotiation: one data-channel-only offer and answer.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type SignalingCapability = Readonly<{ connectionId: string; token: string }>;
export type SignalingJoin = Readonly<{ connectionId: string; ticket: string }>;
export type SignalDescription = Readonly<{ type: "offer" | "answer"; sdp: string }>;
export interface SignalingProvider {
  create(): Promise<{ owner: SignalingCapability; join: SignalingJoin; expiresAt: number }>;
  join(request: SignalingJoin): Promise<SignalingCapability>;
  publish(capability: SignalingCapability, description: SignalDescription): Promise<void>;
  poll(capability: SignalingCapability): Promise<SignalDescription | null>;
  close(capability: SignalingCapability): Promise<void>;
}

const TTL_MS = 5 * 60_000;
const MAX_SDP_BYTES = 16 * 1024;
const MAX_CONNECTIONS = 64;

function reject(): never { throw new Error("Invalid, expired or unauthorized signaling request."); }

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function randomToken(): string { return randomBytes(32).toString("base64url"); }
function hashToken(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}
function validToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value;
}
function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}
function matches(value: unknown, hash: Buffer | null): boolean {
  return validToken(value) && hash !== null && timingSafeEqual(hashToken(value), hash);
}

// Intentionally limited to completed SDP offer/answer records for a single
// data-channel media section. This is not a general SDP parser or DLP filter:
// a malicious peer can encode data into SDP strings, so production requires
// stricter negotiation validation and abuse safeguards.
function cleanSignal(input: unknown): SignalDescription {
  if (!exact(input, ["type", "sdp"]) ||
    (input.type !== "offer" && input.type !== "answer") || typeof input.sdp !== "string" ||
    input.sdp.length > MAX_SDP_BYTES || Buffer.byteLength(input.sdp, "utf8") > MAX_SDP_BYTES ||
    /[^\x20-\x7e\r\n]|\r(?!\n)/.test(input.sdp)) reject();
  const lines = input.sdp.split(/\r?\n/).filter(Boolean);
  if (lines.length > 256 || lines.some(line => line.length > 1024 || !/^[a-z]=/.test(line)) ||
    lines[0] !== "v=0") reject();
  const media = lines.filter(line => line.startsWith("m="));
  const application = /^m=application ([1-9][0-9]{0,4}) UDP\/DTLS\/SCTP webrtc-datachannel$/.exec(media[0] ?? "");
  const sctp = lines.filter(line => line.startsWith("a=sctp-port:"));
  const sctpPort = /^a=sctp-port:([1-9][0-9]{0,4})$/.exec(sctp[0] ?? "");
  if (media.length !== 1 || !application || Number(application[1]) > 65535 ||
    sctp.length !== 1 || !sctpPort || Number(sctpPort[1]) > 65535 ||
    !lines.some(line => /^a=fingerprint:sha-256 (?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(line)) ||
    !lines.some(line => /^a=ice-ufrag:[A-Za-z0-9+/]{4,256}$/.test(line)) ||
    !lines.some(line => /^a=ice-pwd:[A-Za-z0-9+/]{22,256}$/.test(line))) reject();
  return { type: input.type, sdp: input.sdp };
}

type Mailbox = {
  expiresAt: number;
  ownerHash: Buffer;
  joinHash: Buffer | null;
  guestHash: Buffer | null;
  offer: SignalDescription | null;
  answer: SignalDescription | null;
};
type Side = "owner" | "guest";

/**
 * Single-process reference only, never listen publicly. Production requires a
 * durable/atomic per-connection coordinator, real authentication, rate limits
 * and an independent security review. Expired records are removed on access.
 */
export class InMemorySignalingProvider implements SignalingProvider {
  readonly #connections = new Map<string, Mailbox>();
  readonly #maxConnections: number;
  readonly #clock: () => number;
  constructor(options: { now?: () => number; maxConnections?: number } = {}) {
    const max = options.maxConnections ?? MAX_CONNECTIONS;
    if (!Number.isInteger(max) || max < 1 || max > MAX_CONNECTIONS) reject();
    this.#maxConnections = max;
    this.#clock = options.now ?? Date.now;
  }
  #now(): number {
    const now = this.#clock();
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(now + TTL_MS)) reject();
    return now;
  }
  #prune(now: number): void {
    for (const [id, entry] of this.#connections) {
      if (entry.expiresAt <= now) this.#connections.delete(id);
    }
  }
  async create() {
    const now = this.#now();
    this.#prune(now);
    if (this.#connections.size >= this.#maxConnections) reject();
    let connectionId: string;
    do { connectionId = randomBytes(16).toString("hex"); }
    while (this.#connections.has(connectionId));
    const token = randomToken(), ticket = randomToken(), expiresAt = now + TTL_MS;
    this.#connections.set(connectionId, {
      expiresAt, ownerHash: hashToken(token), joinHash: hashToken(ticket),
      guestHash: null, offer: null, answer: null,
    });
    return { owner: { connectionId, token }, join: { connectionId, ticket }, expiresAt };
  }
  #entry(id: unknown): Mailbox {
    this.#prune(this.#now());
    if (!validId(id)) reject();
    const entry = this.#connections.get(id);
    if (!entry) reject();
    return entry;
  }
  async join(request: SignalingJoin): Promise<SignalingCapability> {
    if (!exact(request, ["connectionId", "ticket"])) reject();
    const entry = this.#entry(request.connectionId);
    if (!matches(request.ticket, entry.joinHash) || entry.guestHash) reject();
    const token = randomToken();
    entry.guestHash = hashToken(token);
    entry.joinHash = null; // A join ticket is consumed exactly once.
    return { connectionId: request.connectionId, token };
  }
  #authorized(capability: SignalingCapability): { entry: Mailbox; side: Side } {
    if (!exact(capability, ["connectionId", "token"])) reject();
    const entry = this.#entry(capability.connectionId);
    if (matches(capability.token, entry.ownerHash)) return { entry, side: "owner" };
    if (matches(capability.token, entry.guestHash)) return { entry, side: "guest" };
    reject();
  }
  async publish(capability: SignalingCapability, description: SignalDescription): Promise<void> {
    const { entry, side } = this.#authorized(capability);
    const signal = cleanSignal(description);
    if (side === "owner") {
      if (signal.type !== "offer" || (entry.offer && entry.offer.sdp !== signal.sdp)) reject();
      entry.offer ??= signal; // Identical retry is harmless.
    } else {
      if (signal.type !== "answer" || !entry.offer ||
        (entry.answer && entry.answer.sdp !== signal.sdp)) reject();
      entry.answer ??= signal;
    }
  }
  async poll(capability: SignalingCapability): Promise<SignalDescription | null> {
    const { entry, side } = this.#authorized(capability);
    const result = side === "owner" ? entry.answer : entry.offer;
    return result ? { ...result } : null;
  }
  async close(capability: SignalingCapability): Promise<void> {
    this.#authorized(capability);
    this.#connections.delete(capability.connectionId);
  }
}
