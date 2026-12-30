/** Browser-native composition: non-trickle signaling + ordered RTCDataChannel
 * + v1 Web Crypto session. No Node runtime imports and no default remote ICE or
 * signaling service. A SignalingProvider implementation is still required.
 */
import { createBrowserPeerInvitation, matchesBrowserPeerInvitationRoom } from "./peer-webcrypto.js";
import { BrowserPeerDataSession } from "./peer-browser-session.js";
import { prepareOwnerNegotiation, joinGuestNegotiation, type NegotiationOptions } from "./peer-negotiation.js";
import { relayDeadlineExpired } from "./peer-ice-config.js";
import type { PeerRole } from "./peer-messages.js";
import type { PeerSessionState, PeerCloseReason } from "./peer-data-channel.js";
import type { PrivateRoomInvite } from "./peer-room.js";
import { readConnectedPeerIcePath, type SelectedPeerIcePath } from "./peer-ice-path.js";

export interface BrowserRoomOptions extends Omit<NegotiationOptions, "onChannel" | "onClosed"> {
  onMessage: (message: Readonly<{ text: string; sender: PeerRole }>) => void;
  onState?: (state: PeerSessionState, reason?: PeerCloseReason) => void;
  now?: () => number;
  crypto?: Crypto;
  handshakeTimeoutMs?: number;
}
export interface BrowserPeerRoom {
  readonly role: PeerRole;
  readonly state: PeerSessionState;
  readonly ready: Promise<void>;
  /** Rejects concurrent sends; callers must await each send. */
  send(text: string): Promise<void>;
  /** Current selected path, with no address or credential data. */
  getSelectedIcePath?(): Promise<SelectedPeerIcePath | null>;
  close(): Promise<void>;
}
export interface BrowserOwnerPeerRoom extends BrowserPeerRoom {
  readonly invite: PrivateRoomInvite;
  readonly signalingExpiresAt: number;
}
function fail(): never { throw new Error("Peer room unavailable, expired or unauthorized."); }
function validate(value: unknown, now: number): PrivateRoomInvite {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 4 || !["v", "connectionId", "ticket", "invitation"].every(k => Object.hasOwn(record, k)) ||
    record.v !== 1 || typeof record.connectionId !== "string" || !/^[a-f0-9]{32}$/.test(record.connectionId) ||
    typeof record.ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(record.ticket) ||
    typeof record.invitation !== "string" || !matchesBrowserPeerInvitationRoom(record.invitation, record.connectionId, now)) fail();
  return { v: 1, connectionId: record.connectionId, ticket: record.ticket, invitation: record.invitation };
}
class BrowserRoomLifecycle {
  readonly role: PeerRole;
  readonly #options: Pick<BrowserRoomOptions, "crypto" | "now" | "handshakeTimeoutMs" | "onMessage" | "onState" | "relayExpiresAt">;
  readonly #ready: Promise<void>;
  #resolved!: () => void;
  #rejected!: () => void;
  #session?: BrowserPeerDataSession;
  #connection?: RTCPeerConnection;
  #transportClose?: () => Promise<void>;
  #closed = false;
  #transportAvailable = true;
  constructor(role: PeerRole, options: BrowserRoomOptions) {
    this.role = role;
    const { crypto, now, handshakeTimeoutMs, onMessage, onState, relayExpiresAt } = options;
    this.#options = { crypto, now, handshakeTimeoutMs, onMessage, onState, relayExpiresAt };
    this.#ready = new Promise((resolve, reject) => {
      this.#resolved = resolve;
      this.#rejected = () => reject(new Error("Peer room unavailable, expired or unauthorized."));
    });
    void this.#ready.catch(() => {});
  }
  get state(): PeerSessionState {
    if(!this.#closed && relayDeadlineExpired(this.#options.relayExpiresAt)){
      void this.transportClosed(); void this.#transportClose?.().catch(()=>{});
      return "closed";
    }
    return this.#closed ? "closed" : this.#session?.state ?? "connecting";
  }
  attach(channel: RTCDataChannel, invitation: string): void {
    if (this.state==="closed" || this.#session) fail();
    this.#session = new BrowserPeerDataSession({ invitation, role: this.role, transport: channel,
      crypto: this.#options.crypto, now: this.#options.now, handshakeTimeoutMs: this.#options.handshakeTimeoutMs, relayExpiresAt: this.#options.relayExpiresAt,
      onMessage: this.#options.onMessage, canSend: () => this.#transportAvailable,
      onState: (state, reason) => {
        if (state === "ready") this.#resolved();
        if (state === "closed") {
          this.#closed = true; this.#rejected();
          void this.#transportClose?.().catch(() => {});
        }
        try { this.#options.onState?.(state, reason); } catch {}
      } });
    this.#session.start();
  }
  setTransportAvailable(available: boolean): void { this.#transportAvailable = available; }
  setConnection(connection: RTCPeerConnection): void { this.#connection = connection; }
  async getSelectedIcePath(): Promise<SelectedPeerIcePath | null> {
    const connection = this.#connection;
    if (!connection || this.state==="closed") return null;
    const path = await readConnectedPeerIcePath(connection);
    return (this.state as PeerSessionState)!=="closed" && this.#connection === connection ? path : null;
  }
  setTransportClose(close: () => Promise<void>): void {
    this.#transportClose = close;
    if (this.#closed) void close().catch(() => {});
  }
  async transportClosed(): Promise<void> {
    if (this.#closed) return;
    if (this.#session) await this.#session.close();
    else {
      this.#closed = true; this.#rejected();
      try { this.#options.onState?.("closed", "transport"); } catch {}
    }
  }
  async send(text: string): Promise<void> {
    if (this.state !== "ready" || !this.#session || !this.#transportAvailable) fail();
    await this.#session.send(text);
    if((this.state as PeerSessionState)!=="ready")fail();
  }
  async close(): Promise<void> {
    await this.transportClosed();
    await this.#transportClose?.();
  }
  api(): BrowserPeerRoom {
    const self = this;
    return { role: self.role, get state() { return self.state; }, ready: self.#ready,
      send: text => self.send(text), getSelectedIcePath: () => self.getSelectedIcePath(), close: () => self.close() };
  }
}
export async function createBrowserOwnerPeerRoom(options: BrowserRoomOptions): Promise<BrowserOwnerPeerRoom> {
  const room = new BrowserRoomLifecycle("owner", options);
  const { now, crypto, onTransportAvailability } = options;
  let invitation = "";
  const owner = await prepareOwnerNegotiation({ ...options,
    onTransportAvailability: available => { room.setTransportAvailable(available); try { onTransportAvailability?.(available); } catch {} },
    onChannel: (channel, context) => {
      invitation = createBrowserPeerInvitation(context.connectionId, (now ?? Date.now)(), crypto ?? globalThis.crypto);
      room.attach(channel, invitation);
    },
    onClosed: () => { void room.transportClosed(); },
  });
  room.setTransportClose(() => owner.close());
  void owner.ready.then(endpoint => room.setConnection(endpoint.connection), () => {});
  void owner.ready.catch(() => room.transportClosed());
  try {
    const invite = validate({ v: 1, ...owner.join, invitation }, (options.now ?? Date.now)());
    return { ...room.api(), get state() { return room.state; }, getSelectedIcePath: () => room.getSelectedIcePath(), invite, signalingExpiresAt: owner.expiresAt };
  } catch { await room.close(); fail(); }
}
export async function joinBrowserGuestPeerRoom(input: unknown, options: BrowserRoomOptions): Promise<BrowserPeerRoom> {
  const { connectionId, ticket, invitation } = validate(input, (options.now ?? Date.now)());
  const room = new BrowserRoomLifecycle("guest", options);
  const { onTransportAvailability } = options;
  const endpoint = await joinGuestNegotiation({ connectionId, ticket }, {
    ...options,
    onTransportAvailability: available => { room.setTransportAvailable(available); try { onTransportAvailability?.(available); } catch {} },
    onChannel: (channel, context) => {
      if (context.connectionId !== connectionId) fail();
      room.attach(channel, invitation);
    },
    onClosed: () => { void room.transportClosed(); },
  });
  room.setTransportClose(() => endpoint.close());
  room.setConnection(endpoint.connection);
  return room.api();
}
