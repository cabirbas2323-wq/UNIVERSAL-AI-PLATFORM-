/**
 * Experimental two-peer, message-only wire protocol. No network listener,
 * signaling server, credential access, execution bridge, or platform RBAC.
 * A random invitation shared out of band authenticates possession only.
 */
import {
  createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync,
  randomBytes, timingSafeEqual,
} from "node:crypto";

export type PeerRole = "owner" | "guest";
type Invite = { v: 1; roomId: string; secret: string; expiresAt: number };
export type PeerHello = { v: 1; roomId: string; role: PeerRole; nonce: string; proof: string };
export type PeerPacket = { kind: "message"; text: string } | { kind: "control"; operation: "confirm" | "close" };
export type PeerFrame = {
  v: 1; roomId: string; sender: PeerRole; seq: number; ciphertext: string; tag: string;
};

const MAX_INVITE_LENGTH = 512;
const MAX_INVITE_TTL = 15 * 60_000;
const MAX_MESSAGE_CHARS = 4000;
const MAX_CIPHERTEXT_BYTES = 24_000;
const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER - 1;
const DOMAIN = "uap-peer-message-v1";
const CHANNEL_CONSTRUCTOR = Symbol("channel constructor");

function fail(): never {
  // Do not return the untrusted wire contents, invite secret or plaintext in errors.
  throw new Error("Invalid, expired, replayed or unauthenticated peer message.");
}

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const found = Object.keys(value);
  return found.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function room(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function role(value: unknown): value is PeerRole {
  return value === "owner" || value === "guest";
}
function other(value: PeerRole): PeerRole { return value === "owner" ? "guest" : "owner"; }
function decode(value: unknown, max: number, expected?: number): Buffer {
  if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3) + 2 ||
    !/^[A-Za-z0-9_-]+$/.test(value)) fail();
  const buffer = Buffer.from(value, "base64url");
  if (buffer.length > max || (expected !== undefined && buffer.length !== expected) ||
    buffer.toString("base64url") !== value) fail();
  return buffer;
}
function bytes(values: readonly unknown[]): Buffer {
  return Buffer.from(JSON.stringify(values), "utf8");
}
function parseInvite(code: string, now: number): Invite {
  if (typeof code !== "string" || code.length > MAX_INVITE_LENGTH || !code.startsWith("uap1.")) fail();
  let record: unknown;
  try { record = JSON.parse(decode(code.slice(5), MAX_INVITE_LENGTH).toString("utf8")); }
  catch { fail(); }
  if (!exact(record, ["v", "roomId", "secret", "expiresAt"]) || record.v !== 1 ||
    !room(record.roomId) || typeof record.expiresAt !== "number" ||
    !Number.isSafeInteger(record.expiresAt) || !Number.isFinite(now) ||
    record.expiresAt <= now || record.expiresAt - now > MAX_INVITE_TTL) fail();
  decode(record.secret, 32, 32);
  return record as Invite;
}

/** Check the private invitation belongs to the selected signaling connection,
 * without exposing the secret to callers or a signaling provider. */
export function matchesPeerInvitationRoom(code: string, roomId: string, now = Date.now()): boolean {
  try { return parseInvite(code, now).roomId === roomId; } catch { return false; }
}

/** Share this high-entropy invitation privately, never with a signaling service. */
export function createPeerInvitation(roomId: string, now = Date.now()): string {
  if (!room(roomId) || !Number.isSafeInteger(now) || !Number.isSafeInteger(now + MAX_INVITE_TTL)) fail();
  const invite: Invite = {
    v: 1, roomId, secret: randomBytes(32).toString("base64url"), expiresAt: now + MAX_INVITE_TTL,
  };
  return "uap1." + Buffer.from(JSON.stringify(invite), "utf8").toString("base64url");
}
function proof(key: Buffer, roomId: string, sender: PeerRole, nonce: string, expiresAt: number): Buffer {
  return createHmac("sha256", key).update(bytes([DOMAIN, "hello", roomId, sender, nonce, expiresAt])).digest();
}
function nonceFor(seq: number): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(seq), 4);
  return nonce;
}
function aad(roomId: string, sender: PeerRole, seq: number): Buffer {
  return bytes([DOMAIN, "frame", roomId, sender, seq]);
}
function messageText(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_MESSAGE_CHARS && value.trim().length > 0;
}

/** Each new handshake generates fresh per-direction keys; a handshake is single-use. */
export class PeerHandshake {
  readonly #invite: Invite;
  readonly #secret: Buffer;
  readonly #role: PeerRole;
  readonly #nonce = randomBytes(32).toString("base64url");
  #used = false;
  constructor(code: string, peerRole: PeerRole, now = Date.now()) {
    if (!role(peerRole)) fail();
    this.#invite = parseInvite(code, now);
    this.#secret = decode(this.#invite.secret, 32, 32);
    this.#role = peerRole;
  }
  hello(): PeerHello {
    if (this.#used) fail();
    const { roomId, expiresAt } = this.#invite;
    return {
      v: 1, roomId, role: this.#role, nonce: this.#nonce,
      proof: proof(this.#secret, roomId, this.#role, this.#nonce, expiresAt).toString("base64url"),
    };
  }
  abort(): void {
    this.#used = true;
    this.#secret.fill(0);
    this.#invite.secret = "";
  }
  complete(input: unknown, now = Date.now()): PeerMessageChannel {
    const { roomId, expiresAt } = this.#invite;
    if (this.#used || !Number.isFinite(now) || now >= expiresAt ||
      !exact(input, ["v", "roomId", "role", "nonce", "proof"]) || input.v !== 1 ||
      input.roomId !== roomId || input.role !== other(this.#role)) fail();
    const remoteNonce = decode(input.nonce, 32, 32).toString("base64url");
    const actual = decode(input.proof, 32, 32);
    const expected = proof(this.#secret, roomId, other(this.#role), remoteNonce, expiresAt);
    if (!timingSafeEqual(actual, expected) || remoteNonce === this.#nonce) fail();
    const ownerNonce = this.#role === "owner" ? this.#nonce : remoteNonce;
    const guestNonce = this.#role === "guest" ? this.#nonce : remoteNonce;
    const salt = createHash("sha256").update(bytes([DOMAIN, roomId, ownerNonce, guestNonce, expiresAt])).digest();
    const derive = (sender: PeerRole) => Buffer.from(hkdfSync("sha256", this.#secret, salt,
      bytes([DOMAIN, "key", sender]), 32));
    const channel = new PeerMessageChannel(CHANNEL_CONSTRUCTOR, roomId, this.#role, derive(this.#role), derive(other(this.#role)));
    this.abort();
    return channel;
  }
}

/**
 * Works over a reliable ordered transport. Only plain display text is accepted,
 * never RPC methods, file transfers or tool calls. No reconnect/retry protocol.
 */
export class PeerMessageChannel {
  #sendSeq = 0;
  #receiveSeq = 0;
  #closed = false;
  readonly #roomId: string;
  readonly #role: PeerRole;
  readonly #sendKey: Buffer;
  readonly #receiveKey: Buffer;
  constructor(token: typeof CHANNEL_CONSTRUCTOR, roomId: string, peerRole: PeerRole, sendKey: Buffer, receiveKey: Buffer) {
    if (token !== CHANNEL_CONSTRUCTOR || !room(roomId) || !role(peerRole) || sendKey.length !== 32 ||
      receiveKey.length !== 32 || timingSafeEqual(sendKey, receiveKey)) fail();
    this.#roomId = roomId;
    this.#role = peerRole;
    this.#sendKey = Buffer.from(sendKey);
    this.#receiveKey = Buffer.from(receiveKey);
  }
  seal(text: string): PeerFrame {
    if (!messageText(text)) fail();
    return this.#seal({ kind: "message", text });
  }
  /** Authenticated session lifecycle only; no tools or remote commands. */
  sealControl(operation: "confirm" | "close"): PeerFrame {
    if (operation !== "confirm" && operation !== "close") fail();
    return this.#seal({ kind: "control", operation });
  }
  #seal(packet: PeerPacket): PeerFrame {
    if (this.#closed || this.#sendSeq >= MAX_SEQUENCE) fail();
    const seq = this.#sendSeq + 1;
    const payload = Buffer.from(JSON.stringify(packet), "utf8");
    if (payload.length > MAX_CIPHERTEXT_BYTES) fail();
    const cipher = createCipheriv("aes-256-gcm", this.#sendKey, nonceFor(seq));
    cipher.setAAD(aad(this.#roomId, this.#role, seq));
    const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
    this.#sendSeq = seq;
    return { v: 1, roomId: this.#roomId, sender: this.#role, seq,
      ciphertext: ciphertext.toString("base64url"), tag: cipher.getAuthTag().toString("base64url") };
  }
  open(input: unknown): { kind: "message"; text: string } {
    const packet = this.#open(input, false);
    if (packet.kind !== "message") fail();
    return packet;
  }
  openPacket(input: unknown): PeerPacket { return this.#open(input, true); }
  #open(input: unknown, allowControl: boolean): PeerPacket {
    if (this.#closed || !exact(input, ["v", "roomId", "sender", "seq", "ciphertext", "tag"]) ||
      input.v !== 1 || input.roomId !== this.#roomId || input.sender !== other(this.#role) ||
      typeof input.seq !== "number" || !Number.isSafeInteger(input.seq) ||
      input.seq !== this.#receiveSeq + 1 || input.seq > MAX_SEQUENCE) fail();
    const ciphertext = decode(input.ciphertext, MAX_CIPHERTEXT_BYTES);
    const tag = decode(input.tag, 16, 16);
    let payload: unknown;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#receiveKey, nonceFor(input.seq));
      decipher.setAAD(aad(this.#roomId, other(this.#role), input.seq));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      payload = JSON.parse(plaintext.toString("utf8"));
    } catch { fail(); }
    if (exact(payload, ["kind", "text"]) && payload.kind === "message" && messageText(payload.text)) {
      this.#receiveSeq = input.seq;
      return { kind: "message", text: payload.text };
    }
    if (allowControl && exact(payload, ["kind", "operation"]) && payload.kind === "control" &&
      (payload.operation === "confirm" || payload.operation === "close")) {
      this.#receiveSeq = input.seq;
      return { kind: "control", operation: payload.operation };
    }
    fail();
  }
  close(): void {
    this.#closed = true;
    this.#sendKey.fill(0);
    this.#receiveKey.fill(0);
  }
}
