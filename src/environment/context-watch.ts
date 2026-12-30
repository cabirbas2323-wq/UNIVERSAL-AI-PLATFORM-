/** Demand-driven polling over an explicitly authorized structural observer. */
import { ValidationError } from "../platform/models.js";
import { contextId } from "./context-client-validation.js";
import { validControlStateSelection } from "./context-control-states.js";
import { hasUnreliableEventContinuity } from "./context-events.js";
import type { ContextObserveRequest, ContextScope } from "./context-client.js";
import type { ObservationReference, StructuralContextUpdate } from "./context.js";

export interface ContextWatchOptions {
  /** The same explicit target list is applied to diagnoses, delta and opt-in geometry. */
  readonly elementIds: readonly string[];
  readonly includeGeometry?: boolean;
  /** Opt in to target state; an empty elementIds selection is valid only with this option. */
  readonly includeTargetState?: boolean;
  /** Include current checked state of the existing selected opaque element IDs. */
  readonly includeControlStates?: boolean;
  readonly maxSamples: number;
  readonly maxDurationMs: number;
  readonly minIntervalMs?: number;
  readonly maxIntervalMs?: number;
  readonly signal?: AbortSignal;
}

interface WatchEvidence {
  readonly observation: ObservationReference;
  readonly sampleSequence: number;
  readonly coverage: "unknown" | NonNullable<StructuralContextUpdate["delta"]>["coverage"];
  readonly deltaTruncated: boolean;
  readonly eventCoverage: StructuralContextUpdate["eventSummary"]["coverage"];
  readonly eventsTruncated: boolean;
  readonly eventGap: boolean;
  /** Explicit integrity warning for this sample, not a history completeness claim. */
  readonly eventContinuityUnreliable: boolean;
}

export type ContextWatchUpdateReason = "structural_delta" | "selected_state_changed" | "target_state_changed" | "control_state_changed" |
  "events_reported" | "coverage_changed" | "event_window_gap" |
  "event_continuity_unreliable" | "event_continuity_changed";

export type ContextWatchItem = {
  readonly evidence: WatchEvidence;
  /** Earlier accepted observations coalesced since the previous emission. */
  readonly coalescedSamples: number;
} & (
  | { readonly kind: "initial"; readonly context: Omit<StructuralContextUpdate, "delta"> }
  | { readonly kind: "update"; readonly context: StructuralContextUpdate; readonly reasons: readonly ContextWatchUpdateReason[] }
  | { readonly kind: "checkpoint" }
  | { readonly kind: "refresh"; readonly reason:
      "server_baseline_lost" | "sequence_discontinuity" | "document_boundary" | "world_boundary" }
);

interface WatchClock {
  now(): number;
  schedule(delay: number, callback: () => void): () => void;
}

const clock: WatchClock = {
  now: () => performance.now(),
  schedule(delay, callback) {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  },
};
const QUIET_CHECKPOINT_SAMPLES = 4;
const MAX_TARGETS = 16;

function evidenceOf(update: StructuralContextUpdate): WatchEvidence {
  return {
    observation: { ...update.observation },
    sampleSequence: update.sampleSequence,
    coverage: update.delta?.coverage ?? "unknown",
    deltaTruncated: update.delta?.outputTruncated === true,
    eventCoverage: update.eventSummary.coverage,
    eventsTruncated: update.eventSummary.truncated,
    eventGap: update.eventSummary.gap === "lookback_exceeded",
    eventContinuityUnreliable: hasUnreliableEventContinuity(update.eventSummary),
  };
}

function selectedStateKey(update: StructuralContextUpdate): string {
  return JSON.stringify([
    update.geometry,
    update.diagnoses.map(diagnosis => [
      diagnosis.elementId, diagnosis.continuity,
      diagnosis.findings.map(({ code, basis, evidence, geometryIssue }) => [code, basis, evidence, geometryIssue]),
    ]),
  ]);
}

function targetStateKey(update: StructuralContextUpdate): string | undefined {
  const t = update.targetState;
  if (t === undefined) return undefined;
  if (t === null) return "unknown";
  // Compare typed scalar fields only, not the fresh observation reference
  // (which changes even on quiet polls). No labels or metadata are retained.
  return JSON.stringify([t.kind,t.frameId,t.width,t.height,t.unit,
    ...(t.kind === "browser_visual_viewport" ? [t.visualScale] :
      [t.screenOffsetX,t.screenOffsetY,t.windowActive,t.windowVisible])]);
}
function controlStateKey(update:StructuralContextUpdate):string|undefined {
  // Fresh observation references are intentionally excluded from quiet compare.
  return update.controlStates===undefined?undefined:
    JSON.stringify(update.controlStates.entries.map(e=>[e.elementId,e.presence,e.role,e.checked]));
}
function refreshReason(update: StructuralContextUpdate, previous: WatchEvidence) {
  const delta = update.delta;
  if (!delta) return "server_baseline_lost" as const;
  if (update.sampleSequence !== previous.sampleSequence + 1 ||
      delta.previous.observationId !== previous.observation.observationId ||
      delta.previous.capturedAt !== previous.observation.capturedAt) return "sequence_discontinuity" as const;
  if (delta.pageOriginChanged || delta.documentBoundaryChanged) return "document_boundary" as const;
  if (delta.worldBoundaryChanged) return "world_boundary" as const;
  return undefined;
}

function sleep(delay: number, signal: AbortSignal, timer: WatchClock): Promise<void> {
  if (delay <= 0 || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const cancel = timer.schedule(delay, finish);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      cancel();
      signal.removeEventListener("abort", finish);
      resolve();
    }
  });
}

function within(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Internal scheduler seam. The SDK entry uses the client's existing loopback observation path. */
export function createContextWatch(
  observe: (request: ContextObserveRequest, signal: AbortSignal) => Promise<StructuralContextUpdate>,
  scope: ContextScope,
  options: ContextWatchOptions,
  timer = clock,
): AsyncIterableIterator<ContextWatchItem, undefined> {
  const { elementIds, includeGeometry, includeTargetState, includeControlStates, maxSamples, maxDurationMs, signal: callerSignal } = options;
  const minInterval = options.minIntervalMs ?? 500;
  const maxInterval = options.maxIntervalMs ?? Math.max(minInterval, 4_000);
  if (!Array.isArray(elementIds) || !within(elementIds.length, includeTargetState === true ? 0 : 1, MAX_TARGETS) ||
      !Array.from(elementIds).every(contextId) || new Set(elementIds).size !== elementIds.length ||
      (includeGeometry !== undefined && typeof includeGeometry !== "boolean") ||
      (includeTargetState !== undefined && typeof includeTargetState !== "boolean") ||
      (includeControlStates !== undefined && typeof includeControlStates !== "boolean") ||
      (includeControlStates === true && (elementIds.length === 0 || !validControlStateSelection(elementIds))) ||
      !within(minInterval, 250, 10_000) || !within(maxInterval, minInterval, 10_000) ||
      !within(maxSamples, 1, 128) || !within(maxDurationMs, 100, 300_000)) {
    throw new ValidationError("Invalid structural context watch scope or limits");
  }
  const targets = Object.freeze([...elementIds]);
  const request = Object.freeze({ ...scope, deltaElementIds: targets, diagnoseElementIds: targets,
    ...(includeGeometry === true ? { geometryElementIds: targets } : {}),
    ...(includeTargetState === true ? { includeTargetState: true } : {}),
    ...(includeControlStates === true ? { controlStateElementIds: targets } : {}) });
  const controller = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
  let active = false;
  let deadlineExpired = false;
  let explicitlyStopped = false;
  let expiresAt: number | undefined;
  let cancelDeadline: (() => void) | undefined;
  let interval = minInterval;
  let nextAt = 0;
  let accepted = 0;
  let quiet = 0;
  let previous: WatchEvidence | undefined;
  let previousKey: string | undefined;
  let previousTargetKey: string | undefined;
  let previousControlKey: string | undefined;
  const done = { done: true, value: undefined } as const;
  function stop() {
    cancelDeadline?.();
    cancelDeadline = undefined;
    callerSignal?.removeEventListener("abort", stopByCaller);
    controller.abort();
  }
  function stopByCaller() { explicitlyStopped = true; stop(); }
  function expire() { deadlineExpired = true; stop(); }
  function emit(item: ContextWatchItem) {
    quiet = 0;
    if (accepted >= maxSamples || item.kind === "refresh") stop();
    return { done: false, value: item } as const;
  }

  function finishDeadline() {
    // A quiet observation was still accepted under authorization before the
    // deadline. Report its final reference once, but never emit after explicit
    // caller cancellation or an actual access/transport failure.
    if (deadlineExpired && !explicitlyStopped && !callerSignal?.aborted && previous && quiet > 0) {
      return emit({ kind: "checkpoint", evidence: { ...previous, observation: { ...previous.observation } },
        coalescedSamples: quiet - 1 });
    }
    return done;
  }
  return {
    [Symbol.asyncIterator]() { return this; },
    async return() { stopByCaller(); return done; },
    async next() {
      if (signal.aborted) return active ? done : finishDeadline();
      if (active) throw new ValidationError("A structural context watch already has a pending next call");
      active = true;
      try {
        if (expiresAt === undefined) {
          expiresAt = timer.now() + maxDurationMs;
          cancelDeadline = timer.schedule(maxDurationMs, expire);
          callerSignal?.addEventListener("abort", stopByCaller, { once: true });
        }
        while (!signal.aborted) {
          await sleep(nextAt - timer.now(), signal, timer);
          if (signal.aborted) break;
          if (timer.now() >= expiresAt) { expire(); break; }
          const update = await observe(request, signal);
          if (signal.aborted) break;
          if (timer.now() >= expiresAt) { expire(); break; }
          accepted++;
          const evidence = evidenceOf(update);
          const prior = previous;
          // Keep scalar copies. Mutation of an emitted item cannot alter the next comparison.
          previous = { ...evidence, observation: { ...evidence.observation } };
          const coalescedSamples = quiet;
          const base = { evidence, coalescedSamples };
          const key = selectedStateKey(update);
          const reasons: ContextWatchUpdateReason[] = [];
          if (key !== previousKey) reasons.push("selected_state_changed");
          const targetKey = targetStateKey(update);
          if (includeTargetState === true && targetKey !== previousTargetKey) reasons.push("target_state_changed");
          previousTargetKey = targetKey;
          const controlKey=controlStateKey(update);
          if (includeControlStates===true && controlKey!==previousControlKey) reasons.push("control_state_changed");
          previousControlKey=controlKey;
          if (update.delta?.changes.length || update.delta?.windowStateChanged.length) reasons.push("structural_delta");
          if (update.eventSummary.counts.length) reasons.push("events_reported");
          if (evidence.eventGap) reasons.push("event_window_gap");
          // Even when unreliable counts were withheld and selected structure is
          // unchanged, an explicit integrity warning must not be coalesced.
          if (evidence.eventContinuityUnreliable) reasons.push("event_continuity_unreliable");
          if (prior && evidence.eventContinuityUnreliable !== prior.eventContinuityUnreliable) {
            reasons.push("event_continuity_changed");
          }
          if (prior && (evidence.coverage !== prior.coverage || evidence.deltaTruncated !== prior.deltaTruncated ||
              evidence.eventCoverage !== prior.eventCoverage || evidence.eventsTruncated !== prior.eventsTruncated ||
              evidence.eventGap !== prior.eventGap)) reasons.push("coverage_changed");
          previousKey = key;

          if (!prior || reasons.length > 0) interval = minInterval;
          else interval = Math.min(maxInterval, interval * 2);
          nextAt = timer.now() + interval;

          if (!prior) {
            const { delta: _unownedBaseline, ...context } = update;
            return emit({ ...base, evidence: { ...evidence, coverage: "unknown", deltaTruncated: false },
              kind: "initial", context });
          }
          const reason = refreshReason(update, prior);
          if (reason) return emit({ ...base, kind: "refresh", reason });
          if (reasons.length > 0) return emit({ ...base, kind: "update", context: update, reasons });
          if (quiet + 1 >= QUIET_CHECKPOINT_SAMPLES || accepted === maxSamples) {
            return emit({ ...base, kind: "checkpoint" });
          }
          quiet++;
        }
        stop();
        return finishDeadline();
      } catch (error) {
        const cancelled = signal.aborted;
        stop();
        if (cancelled) return finishDeadline();
        throw error;
      } finally {
        active = false;
      }
    },
  };
}
