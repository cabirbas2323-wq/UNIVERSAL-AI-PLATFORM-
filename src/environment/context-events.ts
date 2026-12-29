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
  /** Revision and opaque source binding supplied by the trusted local adapter. */
  readonly sourceRevision: number | null;
  readonly sourceContinuity: "initial" | "continuous" | "advanced" | "gap" | "stale" | "source_changed" | "unknown";
  /** Input order is checked before projection. No event identifiers or payloads escape. */
  readonly eventOrder: "ordered" | "unknown" | "reordered";
  readonly sequenceGap: "detected" | "none_observed" | "unknown";
  readonly staleEvents: boolean;
  readonly duplicateEvents: boolean;
  /** Set when the elapsed time since the prior sample exceeds the event lookback. */
  readonly gap?: "lookback_exceeded";
}
export function summarizeContextEvents(observation: EnvironmentObservation, previousCapturedAt: string | null,
  prior: readonly string[], previousSource?: { identity: string | null; revision: number | null; semantics: string | null }): { summary: ContextEventSummary; recent: string[] } {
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
  const sourceRevision = Number.isSafeInteger(observation.metadata.sourceRevision) && Number(observation.metadata.sourceRevision) >= 0
    ? Number(observation.metadata.sourceRevision) : null;
  const identity = typeof observation.metadata.sourceIdentity === "string" && /^[a-f0-9]{64}$/.test(observation.metadata.sourceIdentity)
    ? observation.metadata.sourceIdentity : null;
  const sourceSemantics = typeof observation.metadata.sourceRevisionSemantics === "string"
    ? observation.metadata.sourceRevisionSemantics : null;
  let sourceContinuity: ContextEventSummary["sourceContinuity"] = "unknown";
  if (sourceRevision !== null) {
    if (!previousSource || previousSource.revision === null) sourceContinuity = "initial";
    else if (identity !== previousSource.identity) sourceContinuity = "source_changed";
    else if (sourceRevision < previousSource.revision) sourceContinuity = "stale";
    else if (sourceSemantics !== previousSource.semantics) sourceContinuity = "unknown";
    else if (sourceSemantics === "contiguous_sample_counter") {
      sourceContinuity = sourceRevision <= previousSource.revision + 1 ? "continuous" : "gap";
    } else if (sourceSemantics === "monotonic_revision" || sourceSemantics === "monotonic_tick") {
      sourceContinuity = sourceRevision === previousSource.revision ? "continuous" : "advanced";
    } else sourceContinuity = "unknown";
  }
  let lastSequence: number | null = null;
  let hasSequence = false;
  let allHaveSequence = true;
  let reordered = false;
  let sequenceGapDetected = false;
  let staleEvents = false;
  let duplicateEvents = false;
  const sampleIds = new Set<string>();
  for (const e of events.slice(0, MAX_EVENTS)) {
    if (!e || e.schemaVersion !== 1 || typeof e.eventType !== "string" || !allowed.has(e.eventType) ||
        typeof e.eventId !== "string" || !e.eventId.trim() || e.eventId.length > 512 ||
        typeof e.occurredAt !== "string" || e.occurredAt.length > 64) continue;
    const t = Date.parse(e.occurredAt);
    if (!Number.isFinite(t) || t > captured) continue;
    if (t <= lower) { staleEvents = true; continue; }
    if (typeof e.sequence === "number" && Number.isSafeInteger(e.sequence) && e.sequence >= 0) {
      hasSequence = true;
      if (lastSequence !== null && e.sequence < lastSequence) reordered = true;
      if (lastSequence !== null && e.sequence > lastSequence + 1) sequenceGapDetected = true;
      lastSequence = e.sequence;
    } else allHaveSequence = false;
    // IDs are retained as fixed-length digests only, within this owner/scope.
    // Neither IDs, sequence supplied by an adapter, timestamps nor payload escape.
    const digest = createHash("sha256").update(e.eventId).digest("hex");
    if (sampleIds.has(digest) || recent.has(digest)) { duplicateEvents = true; continue; }
    sampleIds.add(digest);
    recent.add(digest);
    const kind = e.eventType as ContextEventKind;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  // A numeric hole is meaningful only for adapters that promise a contiguous
  // per-event counter. Game adapters expose ticks, which may legitimately skip.
  const eventOrder: ContextEventSummary["eventOrder"] = reordered ? "reordered" : hasSequence && allHaveSequence ? "ordered" : "unknown";
  const sequenceGap: ContextEventSummary["sequenceGap"] = observation.metadata.eventSequenceSemantics === "contiguous_event_counter" &&
    observation.metadata.eventCoverage === "sample_only" && !truncated && !staleEvents && !duplicateEvents &&
    hasSequence && allHaveSequence && !reordered ? sequenceGapDetected ? "detected" : "none_observed" : "unknown";
  return { summary: {
    coverage: observation.metadata.eventCoverage === "sample_only" ? "sample_only" : "unknown",
    counts: CONTEXT_EVENT_KINDS.filter(kind => counts.has(kind)).map(kind => ({kind, count: counts.get(kind)!})),
    truncated,
    sourceRevision,
    sourceContinuity,
    eventOrder,
    sequenceGap,
    staleEvents,
    duplicateEvents,
    ...(previousTime !== null && previousTime < oldestEligibleTime ? { gap: "lookback_exceeded" } : {}),
  }, recent: [...recent].slice(-MAX_RECENT) };
}
