/** ACP v1 prompt completion reasons. Unknown provider-supplied values are
 * not safe metadata: they may contain arbitrary text or secrets.
 * https://agentclientprotocol.com/protocol/v1/prompt-turn#stop-reasons */
export type AcpStopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

export function isAcpStopReason(value: unknown): value is AcpStopReason {
  return value === "end_turn" || value === "max_tokens" || value === "max_turn_requests" ||
    value === "refusal" || value === "cancelled";
}
