export type IceCandidateKind = "host" | "srflx" | "prflx" | "relay";
export interface SelectedPeerIcePath {
  readonly kind: "direct" | "relay";
  readonly local: IceCandidateKind;
  readonly remote: IceCandidateKind;
  readonly localRelayProtocol: "tls" | "tcp" | "udp" | null;
}
const ICE_STATS_TIMEOUT_MS = 1_000;
function candidateKind(value: unknown): value is IceCandidateKind {
  return value === "host" || value === "srflx" || value === "prflx" || value === "relay";
}
async function readBoundedIcePath(
  peer: Pick<RTCPeerConnection, "getStats">, invalidated?: Promise<null>,
): Promise<SelectedPeerIcePath | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), ICE_STATS_TIMEOUT_MS);
    });
    // A native getStats() cannot be aborted. Only parse a report that wins
    // the race; late resolutions/rejections never become new observations.
    const work = peer.getStats();
    const report = await Promise.race(invalidated ? [work, deadline, invalidated] : [work, deadline]);
    if (!report) return null;
    const selected = new Set<string>();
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
  finally { if (timer !== undefined) clearTimeout(timer); }
}
/** Resolve only the selected, succeeded pair; candidate addresses never leave this module. */
export async function readSelectedPeerIcePath(peer: Pick<RTCPeerConnection, "getStats">): Promise<SelectedPeerIcePath | null> {
  return readBoundedIcePath(peer);
}
/** Discard a selected path if the connection changes state during the async stats read. */
export async function readConnectedPeerIcePath(peer: RTCPeerConnection): Promise<SelectedPeerIcePath | null> {
  const connected = () => peer.connectionState === "connected" && (peer.iceConnectionState === "connected" || peer.iceConnectionState === "completed");
  if (!connected()) return null;
  let changed = false;
  let resolveInvalidated!: (value: null) => void;
  const invalidated = new Promise<null>(resolve => { resolveInvalidated = resolve; });
  const invalidate = () => { changed = true; resolveInvalidated(null); };
  try {
    peer.addEventListener("connectionstatechange", invalidate);
    peer.addEventListener("iceconnectionstatechange", invalidate);
    if (changed || !connected()) return null;
    const path = await readBoundedIcePath(peer, invalidated);
    return !changed && connected() ? path : null;
  } finally {
    peer.removeEventListener("connectionstatechange", invalidate);
    peer.removeEventListener("iceconnectionstatechange", invalidate);
  }
}
