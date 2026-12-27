/**
 * Local host adapter for a reliable ordered RTCDataChannel-compatible endpoint.
 * The Node crypto module in PeerHandshake intentionally stays local. A browser
 * renderer must provide a safe local transport bridge or WebCrypto port.
 * Does not create peer connections, signaling or a remote command interface.
 */
import { PeerHandshake, type PeerMessageChannel, type PeerRole } from "./peer-messages.js";

export const PEER_DATA_CHANNEL_LABEL = "uap-peer-v1";
export const PEER_DATA_CHANNEL_PROTOCOL = "uap-peer-v1";
const MAX_FRAME_BYTES = 34_000;
const MAX_BUFFERED_BYTES = 256 * 1024;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_HANDSHAKE_TIMEOUT_MS = 60_000;
const CONNECTION_TIMEOUT_MS = 5 * 60_000;

type ChannelEvent = "open" | "message" | "close" | "error";
/** The structural subset implemented by RTCDataChannel and injectable local transports. */
export interface PeerDataTransport {
  readonly label: string;
  readonly protocol: string;
  readonly ordered: boolean;
  readonly maxPacketLifeTime: number | null;
  readonly maxRetransmits: number | null;
  readonly readyState: "connecting" | "open" | "closing" | "closed";
  readonly bufferedAmount: number;
  addEventListener(type: ChannelEvent, listener: EventListener): void;
  removeEventListener(type: ChannelEvent, listener: EventListener): void;
  send(data: string): void;
  close(): void;
}
export type PeerSessionState = "connecting" | "negotiating" | "ready" | "closed";
export type PeerCloseReason = "local" | "remote" | "transport" | "protocol" | "timeout";
export interface PeerSessionOptions {
  invitation: string;
  role: PeerRole;
  transport: PeerDataTransport;
  onMessage: (message: Readonly<{ text: string; sender: PeerRole }>) => void;
  onState?: (state: PeerSessionState, reason?: PeerCloseReason) => void;
  handshakeTimeoutMs?: number;
  connectionTimeoutMs?: number;
  now?: () => number;
}
function exact(input: unknown, keys: string[]): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input) &&
    Object.keys(input).length === keys.length && keys.every(k => Object.hasOwn(input, k));
}
function reject(): never { throw new Error("Peer transport unavailable or invalid."); }

/**
 * One-shot, fail-closed session. Construct then start; send is permitted only
 * after both a role-authenticated hello and encrypted key confirmation.
 * No queues, message persistence, retries/reconnections or account identity.
 */
export class PeerDataSession {
  readonly #options: PeerSessionOptions;
  readonly #handshake: PeerHandshake;
  readonly #timeoutMs: number;
  readonly #connectionTimeoutMs: number;
  #timer?: ReturnType<typeof setTimeout>;
  #channel?: PeerMessageChannel;
  #state: PeerSessionState = "connecting";
  #started = false;
  readonly #onOpen: EventListener = () => this.#opened();
  readonly #onMessage: EventListener = event => this.#receive((event as MessageEvent).data);
  readonly #onClose: EventListener = () => this.#finish("transport");
  readonly #onError: EventListener = () => this.#finish("transport");
  constructor(options: PeerSessionOptions) {
    const { transport: t } = options;
    const timeout = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    const connectionTimeout = options.connectionTimeoutMs ?? CONNECTION_TIMEOUT_MS;
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_HANDSHAKE_TIMEOUT_MS ||
      !Number.isInteger(connectionTimeout) || connectionTimeout < 1 || connectionTimeout > CONNECTION_TIMEOUT_MS ||
      t.label !== PEER_DATA_CHANNEL_LABEL || t.protocol !== PEER_DATA_CHANNEL_PROTOCOL ||
      t.ordered !== true || t.maxPacketLifeTime !== null || t.maxRetransmits !== null) reject();
    this.#options = { ...options };
    this.#timeoutMs = timeout;
    this.#connectionTimeoutMs = connectionTimeout;
    this.#handshake = new PeerHandshake(options.invitation, options.role, this.#now());
    // Avoid retaining the original invitation string after parsing.
    this.#options.invitation = "";
  }
  get state(): PeerSessionState { return this.#state; }
  #now(): number { return (this.#options.now ?? Date.now)(); }
  #notify(state: PeerSessionState, reason?: PeerCloseReason): void {
    try { this.#options.onState?.(state, reason); } catch { /* consumer cannot break cleanup */ }
  }
  start(): void {
    if (this.#started || this.#state === "closed") reject();
    this.#started = true;
    const t = this.#options.transport;
    t.addEventListener("open", this.#onOpen);
    t.addEventListener("message", this.#onMessage);
    t.addEventListener("close", this.#onClose);
    t.addEventListener("error", this.#onError);
    this.#timer = setTimeout(() => this.#finish("timeout"), this.#connectionTimeoutMs);
    this.#timer.unref?.();
    if (t.readyState === "open") this.#opened();
    else if (t.readyState !== "connecting") this.#finish("transport");
  }
  #opened(): void {
    if (this.#state !== "connecting") return;
    this.#state = "negotiating";
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#finish("timeout"), this.#timeoutMs);
    this.#timer.unref?.();
    try {
      this.#write({ type: "hello", value: this.#handshake.hello() });
      this.#notify("negotiating");
    } catch { this.#finish("transport"); }
  }
  #capacity(): void {
    const t = this.#options.transport;
    if (t.readyState !== "open" || !Number.isSafeInteger(t.bufferedAmount) ||
      t.bufferedAmount < 0 || t.bufferedAmount > MAX_BUFFERED_BYTES - MAX_FRAME_BYTES) reject();
  }
  #write(envelope: unknown): void {
    this.#capacity();
    const serialized = JSON.stringify(envelope);
    if (Buffer.byteLength(serialized, "utf8") > MAX_FRAME_BYTES) reject();
    this.#options.transport.send(serialized);
  }
  #receive(raw: unknown): void {
    if (this.#state === "closed") return;
    try {
      if (this.#state !== "negotiating" && this.#state !== "ready") reject();
      if (typeof raw !== "string" || raw.length > MAX_FRAME_BYTES ||
        Buffer.byteLength(raw, "utf8") > MAX_FRAME_BYTES) reject();
      const envelope: unknown = JSON.parse(raw);
      if (!exact(envelope, ["type", "value"])) reject();
      if (!this.#channel) {
        if (this.#state !== "negotiating" || envelope.type !== "hello") reject();
        this.#channel = this.#handshake.complete(envelope.value, this.#now());
        this.#write({ type: "frame", value: this.#channel.sealControl("confirm") });
        return;
      }
      if (envelope.type !== "frame") reject();
      const packet = this.#channel.openPacket(envelope.value);
      if (packet.kind === "control" && packet.operation === "close") {
        this.#finish("remote");
        return;
      }
      if (this.#state === "negotiating") {
        if (packet.kind !== "control" || packet.operation !== "confirm") reject();
        clearTimeout(this.#timer);
        this.#state = "ready";
        this.#notify("ready");
        return;
      }
      if (packet.kind !== "message") reject();
      // This is inert plain text; consumers must render it as text, not HTML.
      this.#options.onMessage({ text: packet.text, sender: this.#options.role === "owner" ? "guest" : "owner" });
    } catch { this.#finish("protocol"); }
  }
  send(text: string): void {
    if (this.#state !== "ready" || !this.#channel) reject();
    this.#capacity(); // A full transport queue does not consume a sequence number.
    const frame = this.#channel.seal(text);
    try { this.#write({ type: "frame", value: frame }); }
    catch { this.#finish("transport"); reject(); }
  }
  close(): void {
    if (this.#state === "closed") return;
    // Best effort authenticated close; a transport close/error also terminates
    // the remote room. Neither side may reopen this single-connection session.
    try {
      if (this.#state === "ready" && this.#channel) {
        this.#write({ type: "frame", value: this.#channel.sealControl("close") });
      }
    } catch { /* close locally even on backpressure */ }
    this.#finish("local");
  }
  #finish(reason: PeerCloseReason): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    clearTimeout(this.#timer);
    this.#handshake.abort();
    this.#channel?.close();
    this.#channel = undefined;
    const t = this.#options.transport;
    t.removeEventListener("open", this.#onOpen);
    t.removeEventListener("message", this.#onMessage);
    t.removeEventListener("close", this.#onClose);
    t.removeEventListener("error", this.#onError);
    try { t.close(); } catch { /* keys and local state already closed */ }
    this.#notify("closed", reason);
  }
}
