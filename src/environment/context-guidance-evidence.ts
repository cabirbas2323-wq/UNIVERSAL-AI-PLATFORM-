/** Semantic checks for caller-supplied guidance evidence, independent of HTTP
 * validation. A shape may be syntactically valid but internally contradictory. */
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "./coordinates.js";
import type { DiagnosticFinding, ElementDiagnosis, LocalGeometryIssue, ObservationReference, StructuralContextUpdate } from "./context.js";
import { CONTEXT_EVENT_KINDS } from "./context-events.js";

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
}

function validTime(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));
}

function reference(value: unknown): value is ObservationReference {
  return record(value) && validId(value.observationId) && validTime(value.capturedAt);
}

export function sameObservation(a: unknown, b: ObservationReference): boolean {
  return reference(a) && a.observationId === b.observationId && a.capturedAt === b.capturedAt;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function positive(value: unknown): value is number {
  return finite(value) && value > 0;
}

const bool = (v: unknown): boolean => typeof v === "boolean";
const oneOf = (value: unknown, values: readonly unknown[]): boolean => values.includes(value);
const distinct = (values: readonly unknown[]): boolean => new Set(values).size === values.length;
const frameFields = ["space", "width", "height", "unit", "origin", "xAxis", "yAxis", "scaleFactor", "screenOffsetX", "screenOffsetY"];
const elementFields = ["role", "frameId", "bounds", "visible", "enabled", "worldGeometry3D"];

/** Validate the sample-wide evidence before making any target recommendation.
 * Evidence for unselected targets is not interpreted by this helper. */
export function validGuidanceSample(value: unknown): value is StructuralContextUpdate {
  if (!record(value) || value.schemaVersion !== 1 || !reference(value.observation) ||
      !Number.isSafeInteger(value.sampleSequence) || Number(value.sampleSequence) < 1 ||
      !record(value.eventSummary)) return false;
  const e = value.eventSummary;
  if (!oneOf(e.coverage, ["sample_only", "unknown"]) || !bool(e.truncated) ||
      !(e.sourceRevision === null || (typeof e.sourceRevision === "number" && Number.isSafeInteger(e.sourceRevision) && e.sourceRevision >= 0)) ||
      !oneOf(e.sourceContinuity, ["initial", "continuous", "advanced", "gap", "stale", "source_changed", "unknown"]) ||
      !oneOf(e.eventOrder, ["ordered", "unknown", "reordered"]) || !oneOf(e.sequenceGap, ["detected", "none_observed", "unknown"]) ||
      !bool(e.staleEvents) || !bool(e.duplicateEvents) ||
      !oneOf(e.gap, [undefined, "lookback_exceeded"]) ||
      !Array.isArray(e.counts) || e.counts.length > CONTEXT_EVENT_KINDS.length) return false;
  let total = 0;
  const kinds = new Set<unknown>();
  for (const item of e.counts) {
    if (!record(item) || !oneOf(item.kind, CONTEXT_EVENT_KINDS) || kinds.has(item.kind) ||
        typeof item.count !== "number" || !Number.isInteger(item.count) || item.count < 1 || item.count > 256) return false;
    kinds.add(item.kind);
    total += item.count;
  }
  if (total > 256) return false;
  if (value.delta === null) return value.sampleSequence === 1 && e.gap === undefined;
  const d = value.delta;
  if (!record(d) || value.sampleSequence === 1 || d.schemaVersion !== 1 ||
      !validId(d.adapterId) || !validId(d.environmentId) || !reference(d.previous) || !reference(d.current) ||
      !oneOf(d.coverage, ["bounded_or_unknown", "adapter_reports_not_truncated"]) ||
      ![d.pageOriginChanged, d.documentBoundaryChanged, d.worldBoundaryChanged, d.outputTruncated].every(bool) ||
      !Array.isArray(d.changes) || d.changes.length > 1000 ||
      !Array.isArray(d.windowStateChanged) || d.windowStateChanged.length > 2 || !distinct(d.windowStateChanged) ||
      !Array.from(d.windowStateChanged).every(v => oneOf(v, ["windowActive", "windowVisible"]))) return false;
  const elapsed = Date.parse(d.current.capturedAt) - Date.parse(d.previous.capturedAt);
  if (elapsed < 0 || d.previous.observationId === d.current.observationId ||
      (e.gap === "lookback_exceeded") !== (elapsed > 120_000) ||
      (d.outputTruncated === true && d.changes.length !== 1000)) return false;
  const boundary = d.pageOriginChanged === true || d.documentBoundaryChanged === true || d.worldBoundaryChanged === true;
  const changed = new Set<string>();
  for (const change of d.changes) {
    if (!record(change) || !oneOf(change.subject, ["frame", "element"]) || !validId(change.id) ||
        !oneOf(change.kind, ["first_observed", "no_longer_observed", "changed"]) ||
        !Array.isArray(change.fields) || change.fields.length > 10 || !distinct(change.fields) ||
        !Array.from(change.fields).every(f => oneOf(f, change.subject === "frame" ? frameFields : elementFields)) ||
        (change.kind === "changed") !== (change.fields.length > 0) ||
        (boundary && change.subject === "element")) return false;
    const key = JSON.stringify([change.subject, change.id]);
    if (changed.has(key)) return false;
    changed.add(key);
  }
  return true;
}

type Clipping = "inside_frame" | "outside_frame" | "partly_outside_frame" | "zero_area";
export interface ValidatedGeometry {
  readonly local: boolean;
  readonly world: "world_2d_reported" | "world_3d_reported" | null;
  readonly clipping: Clipping | null;
  readonly hasLocal2D: boolean;
  /** Existing frame-local conversion, retained for pure selected geometry consumers. */
  readonly localEdges?: Readonly<{left:number;top:number;right:number;bottom:number}>;
}
const noGeometry: ValidatedGeometry = { local: false, world: null, clipping: null, hasLocal2D: false };
const localSpaces = [CoordinateSpace.WINDOW, CoordinateSpace.VIEWPORT, CoordinateSpace.SCREEN, CoordinateSpace.APPLICATION];
const knownSpaces = [...localSpaces, CoordinateSpace.DOCUMENT, CoordinateSpace.CUSTOM, CoordinateSpace.GAME_WORLD];

function dataShape(value: Record<string, unknown>, required: readonly string[]): boolean {
  return Object.keys(value).length === required.length && required.every(key => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property !== undefined && property.enumerable && "value" in property;
  });
}

function rectangle(value: unknown, world = false): value is Record<string, unknown> & { x: number; y: number; width: number; height: number } {
  return record(value) && dataShape(value, world ? ["x", "y", "width", "height", "z", "depth"]
    : ["x", "y", "width", "height"]) && finite(value.x) && finite(value.y) && finite(value.width) && finite(value.height) &&
    value.width >= 0 && value.height >= 0 &&
    finite(value.x + value.width) && finite(value.y + value.height);
}

/** Invalid or ambiguous geometry is null; an explicitly unreported geometry
 * field is a valid absence. Never derive screen projection from a world frame. */
export function validateSelectedGeometry(value: unknown): ValidatedGeometry | null {
  if (value === undefined) return noGeometry;
  if (!record(value) || !dataShape(value, ["elementId", "presence", "local2D", "world3D"]) ||
      !oneOf(value.presence, ["observed", "not_observed"])) return null;
  const local = value.local2D, world = value.world3D;
  if (value.presence === "not_observed") return local === null && world === null ? noGeometry : null;
  if (local !== null && world !== null) return null;
  if (local === null && world === null) return noGeometry;
  if (world !== null) {
    if (!record(world) || !dataShape(world, ["frameId", "basis", "unit", "bounds"]) || !validId(world.frameId) || world.basis !== "right_handed_y_up" ||
        world.unit !== "world" || !record(world.bounds) || !rectangle(world.bounds, true) ||
        !finite(world.bounds.z) || !finite(world.bounds.depth) || world.bounds.depth < 0 ||
        !finite(world.bounds.z + world.bounds.depth) ||
        ![world.bounds.x, world.bounds.y, world.bounds.z, world.bounds.width, world.bounds.height, world.bounds.depth]
          .every(n => Math.abs(n) <= 1e9)) return null;
    return { ...noGeometry, world: "world_3d_reported" };
  }
  if (!record(local) || !dataShape(local, ["frame", "bounds"]) || !record(local.frame) ||
      !dataShape(local.frame, ["frameId", ...frameFields]) || !rectangle(local.bounds)) return null;
  const f = local.frame, b = local.bounds;
  if (!validId(f.frameId) || !oneOf(f.space, knownSpaces) ||
      !oneOf(f.unit, [CoordinateUnit.PIXEL, CoordinateUnit.DIP, CoordinateUnit.WORLD]) ||
      !positive(f.width) || !positive(f.height) || !positive(f.scaleFactor) ||
      !oneOf(f.origin, [CoordinateOrigin.TOP_LEFT, CoordinateOrigin.CENTER]) ||
      !oneOf(f.xAxis, [AxisDirection.POSITIVE_RIGHT, AxisDirection.POSITIVE_LEFT]) ||
      !oneOf(f.yAxis, [AxisDirection.POSITIVE_DOWN, AxisDirection.POSITIVE_UP]) ||
      !((f.screenOffsetX === null && f.screenOffsetY === null) ||
        (finite(f.screenOffsetX) && finite(f.screenOffsetY)))) return null;
  if (f.space === CoordinateSpace.GAME_WORLD) {
    return f.unit === CoordinateUnit.WORLD && f.screenOffsetX === null && f.screenOffsetY === null
      ? { ...noGeometry, hasLocal2D: true, world: "world_2d_reported" } : null;
  }
  // A custom frame has no declared local interpretation in this helper.
  if (f.space === CoordinateSpace.CUSTOM) return f.unit === CoordinateUnit.WORLD && f.screenOffsetX !== null
    ? null : { ...noGeometry, hasLocal2D: true };
  if (f.unit === CoordinateUnit.WORLD) return null;
  const convertX = (x: number) => (f.xAxis === AxisDirection.POSITIVE_RIGHT ? x : -x) +
    (f.origin === CoordinateOrigin.CENTER ? Number(f.width) / 2 : 0);
  const convertY = (y: number) => (f.yAxis === AxisDirection.POSITIVE_DOWN ? y : -y) +
    (f.origin === CoordinateOrigin.CENTER ? Number(f.height) / 2 : 0);
  const xs = [convertX(b.x), convertX(b.x + b.width)], ys = [convertY(b.y), convertY(b.y + b.height)];
  if (![...xs, ...ys].every(Number.isFinite)) return null;
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  if ((b.width > 0 && right === left) || (b.height > 0 && bottom === top)) return null;
  let clipping: Clipping | null = null;
  if (oneOf(f.space, localSpaces)) {
    if (b.width === 0 || b.height === 0) clipping = "zero_area";
    else if (right <= 0 || bottom <= 0 || left >= f.width || top >= f.height) clipping = "outside_frame";
    else if (left < 0 || top < 0 || right > f.width || bottom > f.height) clipping = "partly_outside_frame";
    else clipping = "inside_frame";
  }
  return { local: b.width > 0 && b.height > 0, world: null, clipping, hasLocal2D: true,
    ...(clipping !== null && {localEdges:{left,top,right,bottom}}) };
}

const bases: Record<DiagnosticFinding, "reported" | "derived" | "unknown"> = {
  not_observed: "reported", observation_bounded_or_unknown: "unknown",
  visibility_reported_hidden: "reported", visibility_unreported: "unknown",
  enabled_reported_false: "reported", window_reported_hidden: "reported", window_reported_inactive: "reported",
  outside_frame: "derived", partly_outside_frame: "derived", inside_frame: "derived", zero_area: "derived",
  geometry_unavailable: "unknown",
};
const issues: readonly LocalGeometryIssue[] = ["bounds_unreported", "bounds_invalid", "frame_unavailable",
  "frame_unsupported", "world_geometry_only", "coordinate_overflow"];

export function validSelectedDiagnosis(value: unknown, observation: ObservationReference): value is ElementDiagnosis {
  if (!record(value) || value.schemaVersion !== 1 || !sameObservation(value.observation, observation) ||
      !oneOf(value.continuity, [undefined, "document_boundary", "world_boundary", "no_longer_observed"]) ||
      !Array.isArray(value.findings) || value.findings.length > 16) return false;
  const seen = new Set<DiagnosticFinding>();
  for (const f of value.findings) {
    if (!record(f) || typeof f.code !== "string" || !Object.hasOwn(bases, f.code) ||
        f.basis !== bases[f.code as DiagnosticFinding] || !sameObservation(f.observation, observation) ||
        !Array.isArray(f.evidence) || f.evidence.length > 16 ||
        !Array.from(f.evidence).every(e => typeof e === "string" && e.length <= 512) ||
        seen.has(f.code as DiagnosticFinding) ||
        (f.code === "geometry_unavailable" ? !oneOf(f.geometryIssue, issues) : f.geometryIssue !== undefined)) return false;
    seen.add(f.code as DiagnosticFinding);
  }
  if (seen.has("visibility_reported_hidden") && seen.has("visibility_unreported")) return false;
  const geometryClaims: DiagnosticFinding[] = ["inside_frame", "outside_frame", "partly_outside_frame", "zero_area", "geometry_unavailable"];
  if (geometryClaims.filter(code => seen.has(code)).length > 1) return false;
  if (!seen.has("not_observed") &&
      (seen.has("observation_bounded_or_unknown") || value.continuity === "no_longer_observed")) return false;
  return true;
}

/** Cross-check reported clipping/availability against selected numeric data
 * when present. Missing geometry selection alone is not a contradiction. */
export function consistentDiagnosisGeometry(diagnosis: ElementDiagnosis | undefined, geometry: ValidatedGeometry, supplied: boolean): boolean {
  if (!diagnosis || !supplied) return true;
  for (const finding of diagnosis.findings) {
    if (oneOf(finding.code, ["inside_frame", "outside_frame", "partly_outside_frame", "zero_area"]) &&
        finding.code !== geometry.clipping) return false;
    if (finding.code === "geometry_unavailable") {
      switch (finding.geometryIssue) {
        case "world_geometry_only":
          if (geometry.hasLocal2D && geometry.world !== "world_2d_reported") return false;
          break;
        case "frame_unsupported":
          if (geometry.clipping !== null || geometry.world !== null) return false;
          break;
        default:
          if (geometry.hasLocal2D || geometry.world !== null) return false;
      }
    }
  }
  return true;
}
