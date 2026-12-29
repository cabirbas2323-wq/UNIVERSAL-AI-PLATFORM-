/** Opt-in interpretation of selected structural evidence. No I/O, actions or capture. */
import { ValidationError } from "../platform/models.js";
import type { ElementDiagnosis, StructuralContextUpdate, StructuralElementGeometry } from "./context.js";
import { record, validId, sameObservation, validGuidanceSample, validateSelectedGeometry,
  validSelectedDiagnosis, consistentDiagnosisGeometry } from "./context-guidance-evidence.js";

export type ContextGuidanceGoal = "structure" | "local_geometry" | "world_geometry" | "event_history";

export interface ContextGuidanceTarget {
  readonly elementId: string;
  readonly goal: ContextGuidanceGoal;
  /** Caller knows the target has a separately reviewable local visual surface. */
  readonly visualSurfaceConfirmed?: boolean;
}

export interface ContextGuidanceOptions {
  /** Pass the caller clock explicitly for reproducible decisions. */
  readonly nowMs: number;
  readonly maxAgeMs?: number;
}

type GuidanceDecision =
  | { readonly recommendation: "structure_may_suffice"; readonly reason:
      "target_observed" | "reported_hidden" | "reported_window_hidden" | "outside_frame" |
      "partly_outside_frame" | "local_geometry_reported" | "world_2d_reported" | "world_3d_reported" }
  | { readonly recommendation: "refresh_structural_sample"; readonly reason:
      "stale_sample" | "future_sample" | "document_boundary" | "world_boundary" | "not_observed" |
      "not_observed_bounded" | "geometry_not_requested" }
  | { readonly recommendation: "visual_review_may_help"; readonly reason: "local_bounds_unreported" }
  | { readonly recommendation: "uncertain"; readonly reason:
      "selected_evidence_missing" | "inconsistent_evidence" | "local_geometry_unavailable" |
      "world_geometry_unavailable" | "world_geometry_has_no_local_projection" |
      "event_window_gap" | "event_sample_truncated" | "event_history_unavailable" | "event_continuity_unreliable" };

type SampleCaveat = "coverage_bounded_or_unknown" | "delta_truncated" | "event_window_gap" |
  "event_sample_truncated" | "event_coverage_unknown" | "event_continuity_unreliable";

export interface ContextGuidance {
  readonly schemaVersion: 1;
  /** A reference to the source sample, not an independent proof. */
  readonly observationId: string;
  readonly sampleCaveats: readonly SampleCaveat[];
  readonly targets: readonly (GuidanceDecision & { readonly elementId: string })[];
}

const MAX_TARGETS = 64;
const DEFAULT_AGE_MS = 5_000;
const goals: readonly ContextGuidanceGoal[] = ["structure", "local_geometry", "world_geometry", "event_history"];

function indexTargets<T extends { elementId: string }>(items: readonly T[], selected: Set<string>): Map<string, T | null> {
  if (!Array.isArray(items) || items.length > MAX_TARGETS) throw new ValidationError("Invalid context guidance evidence list");
  const indexed = new Map<string, T | null>();
  for (const item of items) {
    if (!record(item as unknown) || !validId(item.elementId)) throw new ValidationError("Invalid context guidance evidence identity");
    if (!selected.has(item.elementId)) continue;
    indexed.set(item.elementId, indexed.has(item.elementId) ? null : item);
  }
  return indexed;
}

function classify(
  target: ContextGuidanceTarget,
  update: StructuralContextUpdate,
  time: number,
  maxAge: number,
  diagnosis: ElementDiagnosis | null | undefined,
  geometry: StructuralElementGeometry | null | undefined,
): GuidanceDecision {
  if (time < 0) return { recommendation: "refresh_structural_sample", reason: "future_sample" };
  if (time > maxAge) return { recommendation: "refresh_structural_sample", reason: "stale_sample" };
  const numeric = validateSelectedGeometry(geometry);
  if ((update.delta && !sameObservation(update.delta.current, update.observation)) ||
      diagnosis === null || !numeric ||
      (diagnosis !== undefined && !validSelectedDiagnosis(diagnosis, update.observation)) ||
      !consistentDiagnosisGeometry(diagnosis, numeric, geometry !== undefined)) {
    return { recommendation: "uncertain", reason: "inconsistent_evidence" };
  }
  if (update.delta?.pageOriginChanged || update.delta?.documentBoundaryChanged || diagnosis?.continuity === "document_boundary") {
    return { recommendation: "refresh_structural_sample", reason: "document_boundary" };
  }
  if (update.delta?.worldBoundaryChanged || diagnosis?.continuity === "world_boundary") {
    return { recommendation: "refresh_structural_sample", reason: "world_boundary" };
  }
  const findings = diagnosis?.findings ?? [];
  const has = (code: ElementDiagnosis["findings"][number]["code"]) => findings.some(f => f.code === code);
  const absent = has("not_observed") || geometry?.presence === "not_observed";
  const clipping = has("outside_frame") ? "outside_frame" : has("partly_outside_frame") ? "partly_outside_frame" : null;
  const observed = geometry?.presence === "observed" || has("inside_frame") || clipping !== null ||
    has("zero_area") || has("geometry_unavailable") || has("visibility_unreported") ||
    has("visibility_reported_hidden") || has("enabled_reported_false");
  const change = update.delta?.changes.find(c => c.subject === "element" && c.id === target.elementId);
  if ((absent && observed) || (change && (
      (observed && change.kind === "no_longer_observed") ||
      (absent && change.kind !== "no_longer_observed")))) {
    return { recommendation: "uncertain", reason: "inconsistent_evidence" };
  }
  if (target.goal === "event_history") {
    if (update.eventSummary.gap) return { recommendation: "uncertain", reason: "event_window_gap" };
    if (["gap", "stale", "source_changed"].includes(update.eventSummary.sourceContinuity) ||
        update.eventSummary.eventOrder === "reordered" || update.eventSummary.sequenceGap === "detected" ||
        update.eventSummary.staleEvents || update.eventSummary.duplicateEvents) {
      return { recommendation: "uncertain", reason: "event_continuity_unreliable" };
    }
    if (update.eventSummary.truncated) return { recommendation: "uncertain", reason: "event_sample_truncated" };
    return { recommendation: "uncertain", reason: "event_history_unavailable" };
  }
  if (absent) {
    const bounded = has("observation_bounded_or_unknown") || update.delta?.coverage !== "adapter_reports_not_truncated";
    return { recommendation: "refresh_structural_sample", reason: bounded ? "not_observed_bounded" : "not_observed" };
  }
  if (!observed) return { recommendation: "uncertain", reason: "selected_evidence_missing" };

  const world = numeric.world;
  if (target.goal === "world_geometry") {
    if (world) return { recommendation: "structure_may_suffice", reason: world };
    return geometry
      ? { recommendation: "uncertain", reason: "world_geometry_unavailable" }
      : { recommendation: "refresh_structural_sample", reason: "geometry_not_requested" };
  }
  if (target.goal === "local_geometry" && !numeric.local && (world ||
      findings.some(f => f.geometryIssue === "world_geometry_only"))) {
    return { recommendation: "uncertain", reason: "world_geometry_has_no_local_projection" };
  }
  if (target.goal === "structure") {
    if (has("window_reported_hidden")) return { recommendation: "structure_may_suffice", reason: "reported_window_hidden" };
    if (has("visibility_reported_hidden")) return { recommendation: "structure_may_suffice", reason: "reported_hidden" };
    return { recommendation: "structure_may_suffice", reason: clipping ?? "target_observed" };
  }
  if (numeric.local) return { recommendation: "structure_may_suffice", reason: clipping ?? "local_geometry_reported" };
  if (!geometry) return { recommendation: "refresh_structural_sample", reason: "geometry_not_requested" };
  if (target.visualSurfaceConfirmed === true && !numeric.hasLocal2D && !has("window_reported_hidden") && !has("visibility_reported_hidden") &&
      !clipping && !has("zero_area") && findings.some(f => f.geometryIssue === "bounds_unreported")) {
    return { recommendation: "visual_review_may_help", reason: "local_bounds_unreported" };
  }
  return { recommendation: "uncertain", reason: "local_geometry_unavailable" };
}

export function guideStructuralContext(
  update: StructuralContextUpdate,
  targets: readonly ContextGuidanceTarget[],
  options: ContextGuidanceOptions,
): ContextGuidance {
  if (!record(options) || !validGuidanceSample(update)) {
    throw new ValidationError("Invalid structural context guidance input");
  }
  const maxAge = options.maxAgeMs === undefined ? DEFAULT_AGE_MS : options.maxAgeMs;
  const capturedAt = Date.parse(update.observation.capturedAt);
  if (!Number.isSafeInteger(options.nowMs) || options.nowMs < 0 ||
      !Number.isSafeInteger(maxAge) || maxAge < 1 ||
      !Array.isArray(targets) || targets.length > MAX_TARGETS) {
    throw new ValidationError("Invalid structural context guidance input");
  }
  const selected = new Set<string>();
  for (const target of targets) {
    if (!record(target as unknown) || !validId(target.elementId) || !goals.includes(target.goal) || selected.has(target.elementId) ||
        (target.visualSurfaceConfirmed !== undefined && typeof target.visualSurfaceConfirmed !== "boolean")) {
      throw new ValidationError("Invalid or duplicate structural guidance target");
    }
    selected.add(target.elementId);
  }
  const diagnoses = indexTargets(update.diagnoses, selected);
  const geometry = indexTargets(update.geometry === undefined ? [] : update.geometry, selected);
  const sampleCaveats: SampleCaveat[] = [];
  if (!update.delta || update.delta.coverage === "bounded_or_unknown") sampleCaveats.push("coverage_bounded_or_unknown");
  if (update.delta?.outputTruncated) sampleCaveats.push("delta_truncated");
  if (update.eventSummary.gap) sampleCaveats.push("event_window_gap");
  if (["gap", "stale", "source_changed"].includes(update.eventSummary.sourceContinuity) ||
      update.eventSummary.eventOrder === "reordered" || update.eventSummary.sequenceGap === "detected" ||
      update.eventSummary.staleEvents || update.eventSummary.duplicateEvents) sampleCaveats.push("event_continuity_unreliable");
  if (update.eventSummary.truncated) sampleCaveats.push("event_sample_truncated");
  if (update.eventSummary.coverage === "unknown") sampleCaveats.push("event_coverage_unknown");

  return {
    schemaVersion: 1, observationId: update.observation.observationId, sampleCaveats,
    targets: targets.map(target => ({ elementId: target.elementId,
      ...classify(target, update, options.nowMs - capturedAt, maxAge,
        diagnoses.get(target.elementId), geometry.get(target.elementId)) })),
  };
}
