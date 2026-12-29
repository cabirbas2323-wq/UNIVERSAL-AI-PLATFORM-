import type { AgentSession } from "../platform/models.js";
import type { LocalAcpProvider, LocalAcpSession, LocalAcpActivePrompt, LocalAcpCancellation, LocalAcpPromptResult, LocalAcpEvent, LocalAcpPermission, LocalAcpBulkStopResult } from "./local-room-types.js";
import { only, integer, boundedText, record, strings, choices } from "./local-room-validation.js";
import { isSession } from "./local-room-projections.js";

export const ACP_PROVIDER = /^[a-z][a-z0-9_-]{0,63}$/;
const ACP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const ACP_EVENT_KINDS = [
  "agent_message_chunk", "agent_thought_chunk", "user_message_chunk", "tool_call", "tool_call_update",
  "plan", "current_mode_update", "available_commands_update", "config_option_update",
];

export function acpUuid(value: unknown): value is string {
  return typeof value === "string" && ACP_UUID.test(value);
}

export function isAcpBulkStopResult(value: unknown, roomId: string, selectedIds: string[]): value is LocalAcpBulkStopResult {
  return only(value, "roomId", "results") && value.roomId === roomId && Array.isArray(value.results) &&
    value.results.length === selectedIds.length && value.results.every((item: unknown, index: number) =>
      only(item, "sessionId", "outcome") && item.sessionId === selectedIds[index] &&
      typeof item.outcome === "string" && ["stopped", "already_stopped", "unverified", "denied"].includes(item.outcome));
}

export function acpSummary({ sessionId, roomId, provider, label, status }: AgentSession): LocalAcpSession {
  return { sessionId, roomId, provider, label, status };
}

export function isAcpProviders(value: unknown): value is { providers: LocalAcpProvider[] } {
  return only(value, "providers") && Array.isArray(value.providers) && value.providers.length <= 64 &&
    value.providers.every((provider: unknown) => only(provider, "providerId", "executable", "args", "installHint") &&
      typeof provider.providerId === "string" && ACP_PROVIDER.test(provider.providerId)) &&
    new Set(value.providers.map((provider: LocalAcpProvider) => provider.providerId)).size === value.providers.length;
}

export function isAcpActivePrompt(value: unknown): value is { activePrompt: LocalAcpActivePrompt | null } {
  return only(value, "activePrompt") && (value.activePrompt === null ||
    (only(value.activePrompt, "promptRunId", "cancelRequested", "clientRequestId") &&
      acpUuid(value.activePrompt.promptRunId) && typeof value.activePrompt.cancelRequested === "boolean" &&
      (value.activePrompt.clientRequestId === null || acpUuid(value.activePrompt.clientRequestId))));
}

export function isAcpCancellation(value: unknown): value is LocalAcpCancellation {
  return only(value, "promptRunId", "cancelRequested", "verifiedCancelled") &&
    acpUuid(value.promptRunId) && value.cancelRequested === true && value.verifiedCancelled === false;
}

export type WireAcpPrompt = Omit<LocalAcpPromptResult, "session"> & { session: AgentSession };

export function isAcpPrompt(value: unknown): value is WireAcpPrompt {
  return only(value, "session", "response", "stopReason", "promptRunId", "cancelRequested", "acpSessionId", "simulated") &&
    value.simulated === false && isSession(value.session) && value.session.status === "ready" &&
    typeof value.response === "string" && value.response.length <= 100_000 &&
    boundedText(value.stopReason, 256) && acpUuid(value.promptRunId) && typeof value.cancelRequested === "boolean";
}

export type WireAcpEvent = Omit<LocalAcpEvent, "kind"> & { update: Record<string, unknown> };

export function isAcpEvents(value: unknown): value is { events: WireAcpEvent[] } {
  return only(value, "events") && Array.isArray(value.events) && value.events.length <= 200 &&
    value.events.every((event: unknown) => only(event, "sequence", "occurredAt", "update") &&
      integer(event.sequence, 1) && boundedText(event.occurredAt, 64) && record(event.update));
}

export type WireAcpPermission = Omit<LocalAcpPermission, "tool"> & { toolCall: LocalAcpPermission["tool"] };

export function isAcpPermissions(value: unknown): value is { requests: WireAcpPermission[] } {
  return only(value, "requests") && Array.isArray(value.requests) && value.requests.length <= 200 &&
    value.requests.every((permission: unknown) =>
      only(permission, "permissionId", "sessionId", "createdAt", "toolCall", "options") && acpUuid(permission.permissionId) &&
      strings(permission, "sessionId", "createdAt") &&
      only(permission.toolCall, "toolCallId", "title", "name", "kind", "status", "rawInput", "locations", "locationsTruncated") &&
      (permission.toolCall.locationsTruncated === undefined || permission.toolCall.locationsTruncated === true) &&
      typeof permission.toolCall.title === "string" && permission.toolCall.title.length <= 500 &&
      typeof permission.toolCall.name === "string" && permission.toolCall.name.length <= 128 &&
      typeof permission.toolCall.kind === "string" && permission.toolCall.kind.length <= 64 &&
      Array.isArray(permission.options) && permission.options.length > 0 && permission.options.length <= 128 &&
      permission.options.every((option: unknown) => only(option, "optionId", "name", "kind") &&
        typeof option.optionId === "string" && option.optionId.length <= 128 &&
        typeof option.name === "string" && option.name.length <= 200 && choices(option.kind, ["allow_once", "reject_once"]))
    );
}
