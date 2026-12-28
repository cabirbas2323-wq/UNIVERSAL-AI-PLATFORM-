/** Bounded, payload-free event projection. Only explicitly recognized local adapter
 * event kinds can enter the context response; no remote actions or storage. */
import { createHash } from "node:crypto";
import type { EnvironmentObservation } from "./models.js";

export const CONTEXT_EVENT_KINDS = ["viewport_resized", "page_loaded", "document_updated", "accessibility_updated", "window_activated", "window_visibility_changed", "entity_moved", "game_paused", "game_resumed", "collision_reported", "application_state_changed"] as const;
export type ContextEventKind = typeof CONTEXT_EVENT_KINDS[number];
const allowed = new Set<string>(CONTEXT_EVENT_KINDS);
const MAX_EVENTS = 256;
const MAX_RECENT = 1024;
const MAX_AGE_MS = 120_000;
export interface ContextEventSummary {
  readonly coverage: "sample_only" | "unknown";
  readonly counts: readonly { readonly kind: ContextEventKind; readonly count: number }[];
  /** True when adapter or projection capped input/output. Not a complete event history. */
  readonly truncated: boolean;
  /** Set when the elapsed time since the prior sample exceeds the event lookback. */
  readonly gap?: "lookback_exceeded";
}
export function summarizeContextEvents(observation: EnvironmentObservation, previousCapturedAt: string | null,
  prior: readonly string[]): { summary: ContextEventSummary; recent: string[] } {
  const captured = Date.parse(observation.capturedAt);
  // Strict lower bound on successive samples; equal-clock events from the older
  // sample are suppressed rather than double-counted. Never claim completeness.
  const oldestEligibleTime = captured - MAX_AGE_MS;
  const previousTime = previousCapturedAt === null ? null : Date.parse(previousCapturedAt);
  const lower = Math.max(oldestEligibleTime, previousTime ?? -Infinity);
  const recent = new Set(prior.slice(-MAX_RECENT));
  const counts = new Map<ContextEventKind, number>();
  const events = Array.isArray(observation.events) ? observation.events : [];
  const truncated = observation.metadata.eventsTruncated === true || events.length > MAX_EVENTS;
  for (const e of events.slice(0, MAX_EVENTS)) {
    if (!e || e.schemaVersion !== 1 || typeof e.eventType !== "string" || !allowed.has(e.eventType) ||
        typeof e.eventId !== "string" || !e.eventId.trim() || e.eventId.length > 512 ||
        typeof e.occurredAt !== "string" || e.occurredAt.length > 64) continue;
    const t = Date.parse(e.occurredAt);
    if (!Number.isFinite(t) || t <= lower || t > captured) continue;
    // IDs are retained as fixed-length digests only, within this owner/scope.
    // Neither IDs, sequence supplied by an adapter, timestamps nor payload escape.
    const digest = createHash("sha256").update(e.eventId).digest("hex");
    if (recent.has(digest)) continue;
    recent.add(digest);
    const kind = e.eventType as ContextEventKind;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return { summary: {
    coverage: observation.metadata.eventCoverage === "sample_only" ? "sample_only" : "unknown",
    counts: CONTEXT_EVENT_KINDS.filter(kind => counts.has(kind)).map(kind => ({kind, count: counts.get(kind)!})),
    truncated,
    ...(previousTime !== null && previousTime < oldestEligibleTime ? { gap: "lookback_exceeded" } : {}),
  }, recent: [...recent].slice(-MAX_RECENT) };
}
