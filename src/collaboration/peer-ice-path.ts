export type IceCandidateKind = "host" | "srflx" | "prflx" | "relay";
export interface SelectedPeerIcePath {
  readonly kind: "direct" | "relay";
  readonly local: IceCandidateKind;
  readonly remote: IceCandidateKind;
  readonly localRelayProtocol: "tls" | "tcp" | "udp" | null;
}
function candidateKind(value: unknown): value is IceCandidateKind {
  return value === "host" || value === "srflx" || value === "prflx" || value === "relay";
}
/** Resolve only the selected, succeeded pair; candidate addresses never leave this module. */
export async function readSelectedPeerIcePath(peer: Pick<RTCPeerConnection, "getStats">): Promise<SelectedPeerIcePath | null> {
  try {
    const report = await peer.getStats(), selected = new Set<string>();
    report.forEach(stat => { if (stat.type === "transport" && typeof stat.selectedCandidatePairId === "string") selected.add(stat.selectedCandidatePairId); });
    if (selected.size !== 1) return null;
    const pair = report.get([...selected][0]);
    if (pair?.type !== "candidate-pair" || pair.state !== "succeeded") return null;
    const local = report.get(pair.localCandidateId), remote = report.get(pair.remoteCandidateId);
    if (local?.type !== "local-candidate" || remote?.type !== "remote-candidate" || !candidateKind(local.candidateType) || !candidateKind(remote.candidateType)) return null;
    const protocol = local.relayProtocol;
    return { kind: local.candidateType === "relay" || remote.candidateType === "relay" ? "relay" : "direct",
      local: local.candidateType, remote: remote.candidateType,
      localRelayProtocol: local.candidateType === "relay" && (protocol === "tls" || protocol === "tcp" || protocol === "udp") ? protocol : null };
  } catch { return null; }
}
/** Discard a selected path if the connection changes state during the async stats read. */
export async function readConnectedPeerIcePath(peer: RTCPeerConnection): Promise<SelectedPeerIcePath | null> {
  const connected = () => peer.connectionState === "connected" && (peer.iceConnectionState === "connected" || peer.iceConnectionState === "completed");
  if (!connected()) return null;
  let changed = false; const invalidate = () => { changed = true; };
  peer.addEventListener("connectionstatechange", invalidate); peer.addEventListener("iceconnectionstatechange", invalidate);
  try { const path = await readSelectedPeerIcePath(peer); return !changed && connected() ? path : null; }
  finally { peer.removeEventListener("connectionstatechange", invalidate); peer.removeEventListener("iceconnectionstatechange", invalidate); }
}
