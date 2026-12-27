/**
 * One-owner, one-guest host API. Composes signaling-only negotiation and the
 * encrypted local transport; the owner gives the private invite out of band.
 * No account identity, platform-wide room membership, or browser-native Node
 * bridge is implemented.
 */
import { createPeerInvitation, matchesPeerInvitationRoom, type PeerRole } from "./peer-messages.js";
import { prepareOwnerNegotiation, joinGuestNegotiation, type NegotiationOptions } from "./peer-negotiation.js";
import { PeerDataSession, type PeerSessionState, type PeerCloseReason } from "./peer-data-channel.js";

export type PrivateRoomInvite = Readonly<{
  v: 1;
  connectionId: string;
  ticket: string;
  invitation: string;
}>;
export interface RoomOptions extends Omit<NegotiationOptions, "onChannel" | "onClosed"> {
  onMessage: (message: Readonly<{ text: string; sender: PeerRole }>) => void;
  onState?: (state: PeerSessionState, reason?: PeerCloseReason) => void;
  now?: () => number;
  handshakeTimeoutMs?: number;
}
export interface PeerRoom {
  readonly role: PeerRole;
  readonly state: PeerSessionState;
  /** Only resolves after encrypted key confirmation. */
  readonly ready: Promise<void>;
  send(text: string): void;
  close(): Promise<void>;
}
export interface OwnerPeerRoom extends PeerRoom {
  readonly invite: PrivateRoomInvite;
  readonly signalingExpiresAt: number;
}

function fail(): never { throw new Error("Peer room unavailable, expired or unauthorized."); }
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function validateInvite(value: unknown, now: number): PrivateRoomInvite {
  if (!exact(value, ["v", "connectionId", "ticket", "invitation"]) || value.v !== 1 ||
    typeof value.connectionId !== "string" || !/^[a-f0-9]{32}$/.test(value.connectionId) ||
    typeof value.ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.ticket) ||
    typeof value.invitation !== "string" ||
    !matchesPeerInvitationRoom(value.invitation, value.connectionId, now)) fail();
  return { v: 1, connectionId: value.connectionId, ticket: value.ticket, invitation: value.invitation };
}
class RoomLifecycle {
  readonly role: PeerRole;
  readonly #options: RoomOptions;
  readonly #ready: Promise<void>;
  #resolve!: () => void;
  #reject!: () => void;
  #session?: PeerDataSession;
  #transportClose?: () => Promise<void>;
  #closed = false;
  #transportAvailable = true;
  constructor(role: PeerRole, options: RoomOptions) {
    this.role = role; this.#options = options;
    this.#ready = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = () => reject(new Error("Peer room unavailable, expired or unauthorized."));
    });
    void this.#ready.catch(() => {});
  }
  get state(): PeerSessionState { return this.#closed ? "closed" : this.#session?.state ?? "connecting"; }
  get ready(): Promise<void> { return this.#ready; }
  attach(channel: RTCDataChannel, invitation: string): void {
    if (this.#closed || this.#session) fail();
    this.#session = new PeerDataSession({ invitation, role: this.role, transport: channel,
      now: this.#options.now, handshakeTimeoutMs: this.#options.handshakeTimeoutMs,
      onMessage: this.#options.onMessage,
      onState: (state, reason) => {
        if (state === "ready") this.#resolve();
        if (state === "closed") {
          this.#closed = true; this.#reject();
          void this.#transportClose?.().catch(() => {});
        }
        try { this.#options.onState?.(state, reason); } catch {}
      } });
    this.#session.start();
  }
  setTransportAvailable(available: boolean): void { this.#transportAvailable = available; }
  setTransportClose(close: () => Promise<void>): void {
    this.#transportClose = close;
    if (this.#closed) void close().catch(() => {});
  }
  transportClosed(): void {
    if (this.#closed) return;
    if (this.#session) {
      this.#session.close();
    } else {
      this.#closed = true; this.#reject();
      try { this.#options.onState?.("closed", "transport"); } catch {}
    }
  }
  send(text: string): void {
    if (this.state !== "ready" || !this.#session || !this.#transportAvailable) fail();
    this.#session.send(text);
  }
  async close(): Promise<void> {
    this.transportClosed();
    await this.#transportClose?.();
  }
  api(): PeerRoom {
    const self = this;
    return {
      role: self.role,
      get state() { return self.state; },
      ready: self.ready,
      send: text => self.send(text),
      close: () => self.close(),
    };
  }
}

/** Prepare a room. Only the owner receives the signaling capability internally;
 * the guest bundle contains a one-use guest ticket plus a private peer secret.
 * Share the bundle privately (for example through an invitation-code UI). */
export async function createOwnerPeerRoom(options: RoomOptions): Promise<OwnerPeerRoom> {
  const room = new RoomLifecycle("owner", options);
  let invitation = "";
  const owner = await prepareOwnerNegotiation({ ...options,
    onTransportAvailability: available => { room.setTransportAvailable(available); try { options.onTransportAvailability?.(available); } catch {} },
    onChannel: (channel, context) => {
      invitation = createPeerInvitation(context.connectionId, (options.now ?? Date.now)());
      room.attach(channel, invitation);
    },
    onClosed: () => room.transportClosed(),
  });
  room.setTransportClose(() => owner.close());
  // On transport failure reject the room-ready promise even if the channel
  // never opens. The room transport and mailbox are closed by negotiation.
  void owner.ready.catch(() => room.transportClosed());
  try {
    const invite = validateInvite({ v: 1, ...owner.join, invitation }, (options.now ?? Date.now)());
    const api = room.api();
    return { ...api, get state() { return room.state; }, invite, signalingExpiresAt: owner.expiresAt };
  } catch { await room.close(); fail(); }
}

/** The supplied invite is verified and bound before the one-time signaling
 * ticket is consumed; only {connectionId,ticket} goes to the provider. */
export async function joinGuestPeerRoom(input: unknown, options: RoomOptions): Promise<PeerRoom> {
  const invite = validateInvite(input, (options.now ?? Date.now)());
  const room = new RoomLifecycle("guest", options);
  const { connectionId, ticket, invitation } = invite;
  const transport = await joinGuestNegotiation({ connectionId, ticket }, { ...options,
    onTransportAvailability: available => { room.setTransportAvailable(available); try { options.onTransportAvailability?.(available); } catch {} },
    onChannel: (channel, context) => {
      if (context.connectionId !== connectionId) fail();
      room.attach(channel, invitation);
    },
    onClosed: () => room.transportClosed(),
  });
  room.setTransportClose(() => transport.close());
  return room.api();
}
