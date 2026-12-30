/** Browser-native entry point. All runtime imports are browser-compatible. */
import {
  createBrowserOwnerPeerRoom as createOwnerRoom, joinBrowserGuestPeerRoom as joinGuestRoom,
  type BrowserOwnerPeerRoom, type BrowserPeerRoom, type BrowserRoomOptions,
} from "./peer-browser-room.js";
import { capturePeerRtcConfig, type PeerIcePolicy } from "./peer-ice-config.js";
import { BrowserOwnerPeerGroup, type OwnerGroupOptions } from "./peer-owner-group.js";
import { readConnectedPeerIcePath, type SelectedPeerIcePath } from "./peer-ice-path.js";
export { readSelectedPeerIcePath, type SelectedPeerIcePath } from "./peer-ice-path.js";

export { HttpSignalingProvider, type HttpSignalingOptions } from "./http-signaling.js";
export { directPreferredRtcConfig, relayOnlyRtcConfig, peerRtcConfig, capturePeerRtcConfig, parseTemporaryTurnExpiryUtc,
  type PeerIcePolicy, type TemporaryTurnRelay } from "./peer-ice-config.js";
export type { SignalingProvider } from "./signaling.js";
export type { PrivateRoomInvite } from "./peer-room.js";
export type { BrowserOwnerPeerGroup, OwnerGroupInvitation, OwnerGroupMember, OwnerGroupMemberState, GroupSendResult } from "./peer-owner-group.js";

export interface BrowserPeerSdkOptions extends Omit<BrowserRoomOptions, "rtcConfig" | "rtcFactory" | "now" | "relayExpiresAt"> {
  /** Host-only is the default. Relay credentials must be explicitly supplied by the host. */
  readonly ice?: PeerIcePolicy;
}

export interface BrowserSdkPeerRoom extends BrowserPeerRoom {
  /** Sanitized current selected pair. Null when the browser reports no usable selection. */
  getSelectedIcePath(): Promise<SelectedPeerIcePath | null>;
}
export type BrowserGuestRecoveryState = "open" | "new-invite-required";
export type BrowserOwnerRecoveryState = "open" | "required" | "recovering" | "invite-issued";
export type BrowserPeerRecoveryErrorReason = "room-still-open" | "new-room-create-failed";
export class BrowserPeerRecoveryError extends Error {
  constructor(readonly reason: BrowserPeerRecoveryErrorReason) {
    super(reason === "room-still-open" ? "Close the current peer room before recovery." : "A fresh peer room could not be created.");
    this.name = "BrowserPeerRecoveryError";
  }
}
export interface BrowserSdkGuestPeerRoom extends BrowserSdkPeerRoom {
  /** A closed guest room cannot reuse its consumed invite; the owner must share a new one. */
  readonly recoveryState: BrowserGuestRecoveryState;
}
export type BrowserSdkOwnerPeerRoom = Omit<BrowserOwnerPeerRoom, "getSelectedIcePath"> & BrowserSdkPeerRoom & {
  /** Fresh owner room action, available only after this room has closed.
   * The returned room has a new signaling capability and invitation. */
  recover(options: BrowserPeerSdkOptions): Promise<BrowserSdkOwnerPeerRoom>;
  /** Observable state of the explicit fresh-room recovery action. */
  readonly recoveryState: BrowserOwnerRecoveryState;
};

function optionsForRoom(options: BrowserPeerSdkOptions) {
  const { ice, ...roomOptions } = options;
  let peer: RTCPeerConnection | undefined;
  // Capture actual host-supplied expiry with the native config. The final
  // properties prevent untyped JS callers injecting a raw config/deadline.
  const {rtcConfig,relayExpiresAt} = capturePeerRtcConfig(ice);
  const supplied: BrowserRoomOptions = {
    ...roomOptions, rtcConfig, relayExpiresAt,
    rtcFactory(config) {
      try {
        peer = new RTCPeerConnection(config);
        return peer;
      } catch {
        throw new Error("Browser WebRTC transport unavailable.");
      } finally {
        // The native connection has copied its configuration. Drop password
        // references from this detached local object, not caller's policy.
        rtcConfig.iceServers=[];
      }
    },
  };
  async function icePath(): Promise<SelectedPeerIcePath | null> {
    const current = peer;
    return current ? readConnectedPeerIcePath(current) : null;
  }
  return { supplied, icePath };
}

export async function createBrowserOwnerPeerRoom(options: BrowserPeerSdkOptions): Promise<BrowserSdkOwnerPeerRoom> {
  const { supplied, icePath } = optionsForRoom(options);
  const room = await createOwnerRoom(supplied);
  let recoveryState: "recovering" | "invite-issued" | undefined;
  let recoveryPromise: Promise<BrowserSdkOwnerPeerRoom> | undefined;
  const recover = (nextOptions: BrowserPeerSdkOptions): Promise<BrowserSdkOwnerPeerRoom> => {
    if (recoveryPromise) return recoveryPromise;
    if (room.state !== "closed") throw new BrowserPeerRecoveryError("room-still-open");
    recoveryState = "recovering";
    const pending = Promise.resolve().then(() => createBrowserOwnerPeerRoom(nextOptions)).then(
      next => {
        if (next.state === "closed") throw new BrowserPeerRecoveryError("new-room-create-failed");
        recoveryState = "invite-issued";
        return next;
      },
      () => { throw new BrowserPeerRecoveryError("new-room-create-failed"); },
    ).catch(error => {
      recoveryState = undefined; recoveryPromise = undefined;
      if (error instanceof BrowserPeerRecoveryError) throw error;
      throw new BrowserPeerRecoveryError("new-room-create-failed");
    });
    recoveryPromise = pending;
    return pending;
  };
  return { ...room, get state() { return room.state; },
    get recoveryState() { return recoveryState ?? (room.state === "closed" ? "required" : "open"); },
    recover,
    async getSelectedIcePath() {
      if (room.state !== "ready") return null;
      const path = await icePath();
      return room.state === "ready" ? path : null;
    } };
}

export async function joinBrowserGuestPeerRoom(invitation: unknown, options: BrowserPeerSdkOptions): Promise<BrowserSdkGuestPeerRoom> {
  const { supplied, icePath } = optionsForRoom(options);
  const room = await joinGuestRoom(invitation, supplied);
  return { ...room, get state() { return room.state; },
    get recoveryState() { return room.state === "closed" ? "new-invite-required" : "open"; },
    async getSelectedIcePath() {
      if (room.state !== "ready") return null;
      const path = await icePath();
      return room.state === "ready" ? path : null;
    } };
}

export interface BrowserPeerSdkGroupOptions extends Omit<OwnerGroupOptions, "createOwner" | "roomOptions"> {
  readonly roomOptions?: Omit<BrowserPeerSdkOptions, "signaling" | "signal" | "onMessage" | "onState">;
}

export function createBrowserOwnerPeerGroup(options: BrowserPeerSdkGroupOptions): BrowserOwnerPeerGroup {
  const { roomOptions, maxMembers, onGuestMessage, onMemberState } = options;
  const captured = capturePeerRtcConfig(roomOptions?.ice);
  const fixedOptions = {...roomOptions,ice: roomOptions?.ice ? structuredClone(roomOptions.ice):undefined};
  return new BrowserOwnerPeerGroup({ maxMembers, onGuestMessage, onMemberState, roomOptions:captured,
    createOwner: ({ signaling, signal, onMessage, onState }) =>
      createBrowserOwnerPeerRoom({ ...fixedOptions, signaling, signal, onMessage, onState }),
  });
}
