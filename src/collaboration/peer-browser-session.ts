/** Browser-native encrypted session. Wire-compatible with PeerDataSession's
 * hello/frame envelopes and existing v1 protocol. No Node runtime imports.
 */
import { BrowserPeerHandshake, type BrowserPeerMessageChannel } from "./peer-webcrypto.js";
import type { PeerDataTransport, PeerSessionState, PeerCloseReason } from "./peer-data-channel.js";
import { relayDeadlineExpired, validateRelayDeadline } from "./peer-ice-config.js";
import type { PeerRole } from "./peer-messages.js";

const LABEL = "uap-peer-v1";
const MAX_FRAME = 34_000;
const MAX_QUEUE_BYTES = 256 * 1024;
const MAX_QUEUE_FRAMES = 32;
const MAX_CONNECTION_TIMEOUT = 5 * 60_000;
const MAX_HANDSHAKE_TIMEOUT = 60_000;
const encoder = new TextEncoder();
export interface BrowserPeerSessionOptions {
  invitation: string;
  role: PeerRole;
  transport: PeerDataTransport;
  onMessage: (message: Readonly<{ text: string; sender: PeerRole }>) => void;
  onState?: (state: PeerSessionState, reason?: PeerCloseReason) => void;
  crypto?: Crypto;
  now?: () => number;
  connectionTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  /** Host connectivity gate; checked before and after async encryption. */
  canSend?: () => boolean;
  /** Local absolute TURN expiry; closes even if direct path was selected. */
  relayExpiresAt?: number;
}
function fail(): never { throw new Error("Peer transport unavailable or invalid."); }
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

export class BrowserPeerDataSession {
  readonly #options: BrowserPeerSessionOptions;
  readonly #handshake: BrowserPeerHandshake;
  readonly #connectionTimeout: number;
  readonly #handshakeTimeout: number;
  #channel?: BrowserPeerMessageChannel;
  #timer?: ReturnType<typeof setTimeout>;
  #relayTimer?: ReturnType<typeof setTimeout>;
  #state: PeerSessionState = "connecting";
  #started = false;
  #closing = false;
  #closePromise?: Promise<void>;
  #sending = false;
  #helloSent?: Promise<void>;
  #queue: Promise<void> = Promise.resolve();
  #queuedCount = 0;
  #queuedBytes = 0;
  readonly #onOpen: EventListener = () => this.#opened();
  readonly #onMessage: EventListener = event => this.#enqueue((event as MessageEvent).data);
  readonly #onClose: EventListener = () => this.#finish("transport");
  readonly #onError: EventListener = () => this.#finish("transport");
  constructor(options: BrowserPeerSessionOptions) {
    validateRelayDeadline(undefined,options.relayExpiresAt);
    const { transport: t } = options;
    const connectionTimeout = options.connectionTimeoutMs ?? MAX_CONNECTION_TIMEOUT;
    const handshakeTimeout = options.handshakeTimeoutMs ?? 10_000;
    if (!Number.isInteger(connectionTimeout) || connectionTimeout < 1 || connectionTimeout > MAX_CONNECTION_TIMEOUT ||
      !Number.isInteger(handshakeTimeout) || handshakeTimeout < 1 || handshakeTimeout > MAX_HANDSHAKE_TIMEOUT ||
      t.label !== LABEL || t.protocol !== LABEL || t.ordered !== true ||
      t.maxRetransmits !== null || t.maxPacketLifeTime !== null) fail();
    this.#options = { ...options, invitation: "" };
    this.#connectionTimeout = connectionTimeout; this.#handshakeTimeout = handshakeTimeout;
    this.#handshake = new BrowserPeerHandshake(options.invitation, options.role, this.#now(), options.crypto ?? globalThis.crypto);
  }
  get state(): PeerSessionState { this.#expireIfNeeded(); return this.#closing ? "closed" : this.#state; }
  #expireIfNeeded():void { if (this.#state!=="closed" && relayDeadlineExpired(this.#options.relayExpiresAt)) this.#finish("timeout"); }
  #isClosed(): boolean { return this.state === "closed"; }
  #now(): number { return (this.#options.now ?? Date.now)(); }
  #notify(state: PeerSessionState, reason?: PeerCloseReason): void {
    try { this.#options.onState?.(state, reason); } catch {}
  }
  start(): void {
    if (this.#started || this.state === "closed") fail();
    this.#started = true;
    if(this.#options.relayExpiresAt!==undefined) this.#relayTimer=setTimeout(()=>this.#finish("timeout"),Math.max(0,this.#options.relayExpiresAt-Date.now()));
    const t = this.#options.transport;
    t.addEventListener("open", this.#onOpen);
    t.addEventListener("message", this.#onMessage);
    t.addEventListener("close", this.#onClose);
    t.addEventListener("error", this.#onError);
    this.#timer = setTimeout(() => this.#finish("timeout"), this.#connectionTimeout);
    if (t.readyState === "open") this.#opened();
    else if (t.readyState !== "connecting") this.#finish("transport");
  }
  #opened(): void {
    if (this.state !== "connecting" || this.#closing) return;
    this.#state = "negotiating";
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#finish("timeout"), this.#handshakeTimeout);
    this.#helloSent = (async () => {
      try {
        const hello = await this.#handshake.hello();
        if (this.state === "closed") return;
        this.#write({ type: "hello", value: hello });
      } catch { this.#finish("transport"); }
    })();
    this.#notify("negotiating");
  }
  #capacity(): void {
    const t = this.#options.transport;
    if (t.readyState !== "open" || !Number.isSafeInteger(t.bufferedAmount) ||
      t.bufferedAmount < 0 || t.bufferedAmount > MAX_QUEUE_BYTES - MAX_FRAME) fail();
  }
  #write(envelope: unknown): void {
    this.#expireIfNeeded();
    if (this.#state === "closed") fail();
    this.#capacity();
    const text = JSON.stringify(envelope);
    if (encoder.encode(text).byteLength > MAX_FRAME) fail();
    this.#expireIfNeeded();
    if ((this.#state as PeerSessionState) === "closed") fail();
    this.#options.transport.send(text);
  }
  #enqueue(raw: unknown): void {
    if (this.state === "closed") return;
    if (typeof raw !== "string" || raw.length > MAX_FRAME ||
      (this.#state !== "negotiating" && this.#state !== "ready")) { this.#finish("protocol"); return; }
    const size = encoder.encode(raw).byteLength;
    if (size > MAX_FRAME || this.#queuedCount >= MAX_QUEUE_FRAMES ||
      this.#queuedBytes > MAX_QUEUE_BYTES - size) { this.#finish("protocol"); return; }
    this.#queuedCount++; this.#queuedBytes += size;
    // The crypto APIs yield, so serialize inbound records and bound pending
    // work. A synchronous EventTarget burst cannot consume unbounded memory.
    this.#queue = this.#queue.then(async () => {
      try {
        await this.#helloSent;
        if (this.state !== "closed") await this.#receive(raw);
      } catch { this.#finish("protocol"); }
      finally { this.#queuedCount--; this.#queuedBytes -= size; }
    });
  }
  async #receive(raw: string): Promise<void> {
    if (this.state === "closed") return;
    const envelope: unknown = JSON.parse(raw);
    if (!exact(envelope, ["type", "value"])) fail();
    if (!this.#channel) {
      if (this.#state !== "negotiating" || envelope.type !== "hello") fail();
      const channel = await this.#handshake.complete(envelope.value, this.#now());
      if (this.#isClosed()) { channel.close(); return; }
      this.#channel = channel;
      const frame = await channel.sealControl("confirm");
      if (!this.#isClosed()) this.#write({ type: "frame", value: frame });
      return;
    }
    if (envelope.type !== "frame") fail();
    const packet = await this.#channel.openPacket(envelope.value);
    if (this.#isClosed()) return;
    if (packet.kind === "control" && packet.operation === "close") {
      this.#finish("remote"); return;
    }
    if (this.#state === "negotiating") {
      if (packet.kind !== "control" || packet.operation !== "confirm") fail();
      clearTimeout(this.#timer);
      this.#state = "ready";
      this.#notify("ready");
      return;
    }
    if (packet.kind !== "message") fail();
    if(this.#isClosed())return;
    this.#options.onMessage({ text: packet.text, sender: this.#options.role === "owner" ? "guest" : "owner" });
  }
  async send(text: string): Promise<void> {
    if (this.state !== "ready" || !this.#channel || this.#sending || this.#options.canSend?.() === false) fail();
    this.#capacity();
    this.#sending = true;
    try {
      const frame = await this.#channel.seal(text);
      if (this.state !== "ready") fail();
      // Nonce was consumed; dropping this encrypted frame would leave a sequence gap.
      try {
        if (this.#options.canSend?.() === false) fail();
        this.#write({ type: "frame", value: frame });
      }
      catch { this.#finish("transport"); fail(); }
    } catch {
      if (this.#channel?.closed) this.#finish("transport");
      fail();
    } finally { this.#sending = false; }
  }
  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    if (this.state === "closed") return Promise.resolve();
    this.#closing = true;
    this.#closePromise = this.#doClose();
    return this.#closePromise;
  }
  async #doClose(): Promise<void> {
    // While an application encryption is pending, retire the session instead
    // of racing for its nonce. Peer transport closure still closes the room.
    if (this.#state !== "ready" || this.#sending || !this.#channel) {
      this.#finish("local"); return;
    }
    // Best-effort authenticated close, with bounded local cleanup even if a
    // browser crypto provider becomes stalled. Never wait for remote receipt.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); });
    const sendClose = (async () => {
      try {
        const frame = await this.#channel!.sealControl("close");
        if (this.#state !== "closed") this.#write({ type: "frame", value: frame });
      } catch {}
    })();
    try { await Promise.race([sendClose, timeout]); }
    finally { clearTimeout(timer); this.#finish("local"); }
  }
  #finish(reason: PeerCloseReason): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    clearTimeout(this.#timer);
    clearTimeout(this.#relayTimer); this.#relayTimer=undefined;
    this.#handshake.abort();
    this.#channel?.close();
    this.#channel = undefined;
    const t = this.#options.transport;
    t.removeEventListener("open", this.#onOpen);
    t.removeEventListener("message", this.#onMessage);
    t.removeEventListener("close", this.#onClose);
    t.removeEventListener("error", this.#onError);
    try { t.close(); } catch {}
    this.#notify("closed", reason);
  }
}
