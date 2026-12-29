/** Browser-native entry point. All runtime imports are browser-compatible. */
import {
  createBrowserOwnerPeerRoom as createOwnerRoom, joinBrowserGuestPeerRoom as joinGuestRoom,
  type BrowserOwnerPeerRoom, type BrowserPeerRoom, type BrowserRoomOptions,
} from "./peer-browser-room.js";
import { peerRtcConfig, type PeerIcePolicy } from "./peer-ice-config.js";
import { BrowserOwnerPeerGroup, type OwnerGroupOptions } from "./peer-owner-group.js";

export { HttpSignalingProvider, type HttpSignalingOptions } from "./http-signaling.js";
export { directPreferredRtcConfig, relayOnlyRtcConfig, peerRtcConfig,
  type PeerIcePolicy, type TemporaryTurnRelay } from "./peer-ice-config.js";
export type { SignalingProvider } from "./signaling.js";
export type { PrivateRoomInvite } from "./peer-room.js";
export type { BrowserOwnerPeerGroup, OwnerGroupInvitation, OwnerGroupMember, GroupSendResult } from "./peer-owner-group.js";

export interface BrowserPeerSdkOptions extends Omit<BrowserRoomOptions, "rtcConfig" | "rtcFactory" | "now"> {
  /** Host-only is the default. Relay credentials must be explicitly supplied by the host. */
  readonly ice?: PeerIcePolicy;
}

type IceCandidateKind = "host" | "srflx" | "prflx" | "relay";
export interface SelectedPeerIcePath {
  readonly kind: "direct" | "relay";
  readonly local: IceCandidateKind;
  readonly remote: IceCandidateKind;
  readonly localRelayProtocol: "tls" | "tcp" | "udp" | null;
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
export interface BrowserSdkOwnerPeerRoom extends BrowserOwnerPeerRoom, BrowserSdkPeerRoom {
  /** Fresh owner room action, available only after this room has closed.
   * The returned room has a new signaling capability and invitation. */
  recover(options: BrowserPeerSdkOptions): Promise<BrowserSdkOwnerPeerRoom>;
  /** Observable state of the explicit fresh-room recovery action. */
  readonly recoveryState: BrowserOwnerRecoveryState;
}

function candidateKind(value: unknown): value is IceCandidateKind {
  return value === "host" || value === "srflx" || value === "prflx" || value === "relay";
}

/** Resolve only the transport's selected, succeeded pair; never infer from SDP or candidate presence. */
export async function readSelectedPeerIcePath(peer: Pick<RTCPeerConnection, "getStats">): Promise<SelectedPeerIcePath | null> {
  try {
    const report = await peer.getStats();
    const selected = new Set<string>();
    report.forEach(stat => {
      if (stat.type === "transport" && typeof stat.selectedCandidatePairId === "string") {
        selected.add(stat.selectedCandidatePairId);
      }
    });
    if (selected.size !== 1) return null;
    const pair = report.get([...selected][0]);
    if (pair?.type !== "candidate-pair" || pair.state !== "succeeded") return null;
    const local = report.get(pair.localCandidateId);
    const remote = report.get(pair.remoteCandidateId);
    if (local?.type !== "local-candidate" || remote?.type !== "remote-candidate" ||
        !candidateKind(local.candidateType) || !candidateKind(remote.candidateType)) return null;
    const protocol = local.relayProtocol;
    return {
      kind: local.candidateType === "relay" || remote.candidateType === "relay" ? "relay" : "direct",
      local: local.candidateType, remote: remote.candidateType,
      localRelayProtocol: local.candidateType === "relay" &&
        (protocol === "tls" || protocol === "tcp" || protocol === "udp") ? protocol : null,
    };
  } catch {
    return null;
  }
}

function optionsForRoom(options: BrowserPeerSdkOptions) {
  const { ice, ...roomOptions } = options;
  let peer: RTCPeerConnection | undefined;
  // Validate at the point where the browser actually consumes the credential.
  // These final properties also prevent untyped JS callers from injecting RTCConfiguration.
  let pendingIce = ice;
  const supplied: BrowserRoomOptions = {
    ...roomOptions, rtcConfig: undefined,
    rtcFactory() {
      const config = peerRtcConfig(pendingIce);
      pendingIce = undefined;
      try {
        peer = new RTCPeerConnection(config);
        return peer;
      } catch {
        throw new Error("Browser WebRTC transport unavailable.");
      }
    },
  };
  async function icePath(): Promise<SelectedPeerIcePath | null> {
    const current = peer;
    const isConnected = () => current?.connectionState === "connected" &&
      (current.iceConnectionState === "connected" || current.iceConnectionState === "completed");
    if (!current || !isConnected()) return null;
    // A previously succeeded selected pair is not current evidence while
    // transport is reconnecting. Invalidate even a transient outage/recovery
    // during the asynchronous statistics read.
    let changed = false;
    const invalidate = () => { changed = true; };
    current.addEventListener("connectionstatechange", invalidate);
    current.addEventListener("iceconnectionstatechange", invalidate);
    try {
      const path = await readSelectedPeerIcePath(current);
      return !changed && peer === current && isConnected() ? path : null;
    } finally {
      current.removeEventListener("connectionstatechange", invalidate);
      current.removeEventListener("iceconnectionstatechange", invalidate);
    }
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
  return new BrowserOwnerPeerGroup({ maxMembers, onGuestMessage, onMemberState,
    createOwner: ({ signaling, signal, onMessage, onState }) =>
      createBrowserOwnerPeerRoom({ ...roomOptions, signaling, signal, onMessage, onState }),
  });
}
