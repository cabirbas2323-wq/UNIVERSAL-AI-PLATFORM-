/** Opt-in interpretation of selected structural evidence. No I/O, actions or capture. */
import { ValidationError } from "../platform/models.js";
import type { ElementDiagnosis, ObservationReference, StructuralContextUpdate, StructuralElementGeometry } from "./context.js";
import { CoordinateSpace, CoordinateUnit, type Rect } from "./coordinates.js";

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
      "event_window_gap" | "event_sample_truncated" | "event_history_unavailable" };

type SampleCaveat = "coverage_bounded_or_unknown" | "delta_truncated" | "event_window_gap" |
  "event_sample_truncated" | "event_coverage_unknown";

export interface ContextGuidance {
  readonly schemaVersion: 1;
  /** A reference to the source sample, not an independent proof. */
  readonly observationId: string;
  readonly sampleCaveats: readonly SampleCaveat[];
  readonly targets: readonly (GuidanceDecision & { readonly elementId: string })[];
}

const MAX_TARGETS = 64;
const DEFAULT_AGE_MS = 5_000;
const localSpaces = new Set([CoordinateSpace.VIEWPORT, CoordinateSpace.WINDOW, CoordinateSpace.SCREEN,
  CoordinateSpace.APPLICATION, CoordinateSpace.DOCUMENT]);
const goals: readonly ContextGuidanceGoal[] = ["structure", "local_geometry", "world_geometry", "event_history"];

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
}

function sameObservation(a: ObservationReference, b: ObservationReference): boolean {
  return a?.observationId === b.observationId && a?.capturedAt === b.capturedAt;
}

function indexTargets<T extends { elementId: string }>(items: readonly T[], selected: Set<string>): Map<string, T | null> {
  if (!Array.isArray(items) || items.length > MAX_TARGETS) throw new ValidationError("Invalid context guidance evidence list");
  const indexed = new Map<string, T | null>();
  for (const item of items) {
    if (!item || !selected.has(item.elementId)) continue;
    indexed.set(item.elementId, indexed.has(item.elementId) ? null : item);
  }
  return indexed;
}

function finiteBounds(bounds: Rect): boolean {
  return [bounds.x, bounds.y, bounds.width, bounds.height, bounds.x + bounds.width, bounds.y + bounds.height]
    .every(Number.isFinite) && bounds.width >= 0 && bounds.height >= 0;
}

function localGeometry(geometry: StructuralElementGeometry | undefined): boolean {
  const local = geometry?.local2D;
  return !!local && localSpaces.has(local.frame.space) &&
    (local.frame.unit === CoordinateUnit.PIXEL || local.frame.unit === CoordinateUnit.DIP) &&
    finiteBounds(local.bounds) && local.bounds.width > 0 && local.bounds.height > 0;
}

function worldGeometry(geometry: StructuralElementGeometry | undefined): "world_2d_reported" | "world_3d_reported" | null {
  const world = geometry?.world3D;
  if (world?.basis === "right_handed_y_up" && world.unit === "world" && finiteBounds(world.bounds) &&
      Number.isFinite(world.bounds.z) && Number.isFinite(world.bounds.depth) && world.bounds.depth >= 0) {
    return "world_3d_reported";
  }
  const local = geometry?.local2D;
  return local?.frame.space === CoordinateSpace.GAME_WORLD && local.frame.unit === CoordinateUnit.WORLD &&
    finiteBounds(local.bounds) ? "world_2d_reported" : null;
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
  if ((update.delta && !sameObservation(update.delta.current, update.observation)) ||
      diagnosis === null || geometry === null ||
      (diagnosis && (!sameObservation(diagnosis.observation, update.observation) ||
      !Array.isArray(diagnosis.findings) || diagnosis.findings.length > 16 ||
      diagnosis.findings.some(f => !f || !sameObservation(f.observation, update.observation))))) {
    return { recommendation: "uncertain", reason: "inconsistent_evidence" };
  }
  if (update.delta?.pageOriginChanged || update.delta?.documentBoundaryChanged || diagnosis?.continuity === "document_boundary") {
    return { recommendation: "refresh_structural_sample", reason: "document_boundary" };
  }
  if (update.delta?.worldBoundaryChanged || diagnosis?.continuity === "world_boundary") {
    return { recommendation: "refresh_structural_sample", reason: "world_boundary" };
  }
  if (target.goal === "event_history") {
    if (update.eventSummary.gap) return { recommendation: "uncertain", reason: "event_window_gap" };
    if (update.eventSummary.truncated) return { recommendation: "uncertain", reason: "event_sample_truncated" };
    return { recommendation: "uncertain", reason: "event_history_unavailable" };
  }
  const findings = diagnosis?.findings ?? [];
  const has = (code: ElementDiagnosis["findings"][number]["code"]) => findings.some(f => f.code === code);
  const absent = has("not_observed") || geometry?.presence === "not_observed";
  const clipping = has("outside_frame") ? "outside_frame" : has("partly_outside_frame") ? "partly_outside_frame" : null;
  const observed = geometry?.presence === "observed" || has("inside_frame") || clipping !== null ||
    has("zero_area") || has("geometry_unavailable") || has("visibility_unreported") ||
    has("visibility_reported_hidden") || has("enabled_reported_false");
  if (absent && observed) return { recommendation: "uncertain", reason: "inconsistent_evidence" };
  if (absent) {
    const bounded = has("observation_bounded_or_unknown") || update.delta?.coverage !== "adapter_reports_not_truncated";
    return { recommendation: "refresh_structural_sample", reason: bounded ? "not_observed_bounded" : "not_observed" };
  }
  if (!observed) return { recommendation: "uncertain", reason: "selected_evidence_missing" };

  const world = worldGeometry(geometry);
  if (target.goal === "world_geometry") {
    if (world) return { recommendation: "structure_may_suffice", reason: world };
    return geometry
      ? { recommendation: "uncertain", reason: "world_geometry_unavailable" }
      : { recommendation: "refresh_structural_sample", reason: "geometry_not_requested" };
  }
  if (target.goal === "local_geometry" && !localGeometry(geometry) && (world ||
      findings.some(f => f.geometryIssue === "world_geometry_only"))) {
    return { recommendation: "uncertain", reason: "world_geometry_has_no_local_projection" };
  }
  if (target.goal === "structure") {
    if (has("window_reported_hidden")) return { recommendation: "structure_may_suffice", reason: "reported_window_hidden" };
    if (has("visibility_reported_hidden")) return { recommendation: "structure_may_suffice", reason: "reported_hidden" };
    return { recommendation: "structure_may_suffice", reason: clipping ?? "target_observed" };
  }
  if (localGeometry(geometry)) return { recommendation: "structure_may_suffice", reason: clipping ?? "local_geometry_reported" };
  if (!geometry) return { recommendation: "refresh_structural_sample", reason: "geometry_not_requested" };
  if (target.visualSurfaceConfirmed === true && !has("window_reported_hidden") && !has("visibility_reported_hidden") &&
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
  const maxAge = options.maxAgeMs ?? DEFAULT_AGE_MS;
  const capturedAt = Date.parse(update?.observation?.capturedAt);
  if (update?.schemaVersion !== 1 || !validId(update.observation?.observationId) ||
      !Number.isFinite(capturedAt) || !Number.isSafeInteger(options.nowMs) || options.nowMs < 0 ||
      !Number.isSafeInteger(maxAge) || maxAge < 1 || !update.eventSummary ||
      !Array.isArray(targets) || targets.length > MAX_TARGETS) {
    throw new ValidationError("Invalid structural context guidance input");
  }
  const selected = new Set<string>();
  for (const target of targets) {
    if (!target || !validId(target.elementId) || !goals.includes(target.goal) || selected.has(target.elementId)) {
      throw new ValidationError("Invalid or duplicate structural guidance target");
    }
    selected.add(target.elementId);
  }
  const diagnoses = indexTargets(update.diagnoses, selected);
  const geometry = indexTargets(update.geometry ?? [], selected);
  const sampleCaveats: SampleCaveat[] = [];
  if (!update.delta || update.delta.coverage === "bounded_or_unknown") sampleCaveats.push("coverage_bounded_or_unknown");
  if (update.delta?.outputTruncated) sampleCaveats.push("delta_truncated");
  if (update.eventSummary.gap) sampleCaveats.push("event_window_gap");
  if (update.eventSummary.truncated) sampleCaveats.push("event_sample_truncated");
  if (update.eventSummary.coverage === "unknown") sampleCaveats.push("event_coverage_unknown");

  return {
    schemaVersion: 1, observationId: update.observation.observationId, sampleCaveats,
    targets: targets.map(target => ({ elementId: target.elementId,
      ...classify(target, update, options.nowMs - capturedAt, maxAge,
        diagnoses.get(target.elementId), geometry.get(target.elementId)) })),
  };
}
