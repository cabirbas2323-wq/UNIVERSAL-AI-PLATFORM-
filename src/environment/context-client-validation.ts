import { CONTEXT_EVENT_KINDS } from "./context-events.js";
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "./coordinates.js";
import type { ObservationReference, StructuralContextUpdate } from "./context.js";

type JsonRecord = Record<string, unknown>;
type Check = (value: unknown) => boolean;

function shape(value: unknown, required: Record<string, Check>, optional: Record<string, Check> = {}): value is JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as JsonRecord;
  return Object.keys(record).every(key => Object.hasOwn(required, key) || Object.hasOwn(optional, key)) &&
    Object.entries(required).every(([key, check]) => Object.hasOwn(record, key) && check(record[key])) &&
    Object.entries(optional).every(([key, check]) => !Object.hasOwn(record, key) || check(record[key]));
}
const oneOf = (...values: readonly unknown[]): Check => value => values.includes(value);
const list = (limit: number, check: Check): Check =>
  value => Array.isArray(value) && value.length <= limit && value.every(check);
const bool: Check = value => typeof value === "boolean";
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const nonnegative: Check = value => finite(value) && value >= 0;
const positive: Check = value => finite(value) && value > 0;
export const contextId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 512 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
const timestamp: Check = value => typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));
function reference(value: unknown): value is ObservationReference {
  return shape(value, { observationId: contextId, capturedAt: timestamp });
}
const frameFields = ["space", "width", "height", "unit", "origin", "xAxis", "yAxis",
  "scaleFactor", "screenOffsetX", "screenOffsetY"];
const elementFields = ["role", "frameId", "bounds", "visible", "enabled", "worldGeometry3D"];
const frame: Check = value => shape(value, {
  frameId: contextId, space: oneOf(...Object.values(CoordinateSpace)), unit: oneOf(...Object.values(CoordinateUnit)),
  width: positive, height: positive, origin: oneOf(...Object.values(CoordinateOrigin)),
  xAxis: oneOf(AxisDirection.POSITIVE_LEFT, AxisDirection.POSITIVE_RIGHT),
  yAxis: oneOf(AxisDirection.POSITIVE_UP, AxisDirection.POSITIVE_DOWN),
  scaleFactor: positive, screenOffsetX: val => val === null || finite(val),
  screenOffsetY: val => val === null || finite(val),
}) && (value.screenOffsetX === null) === (value.screenOffsetY === null);
function rectangle(value: unknown, world3D = false): boolean {
  if (!shape(value, { x: finite, y: finite, width: nonnegative, height: nonnegative,
    ...(world3D ? { z: finite, depth: nonnegative } : {}),
  })) return false;
  return Number.isFinite(Number(value.x) + Number(value.width)) &&
    Number.isFinite(Number(value.y) + Number(value.height)) &&
    (!world3D || Object.values(value).every(item => Math.abs(Number(item)) <= 1e9));
}
const local2D: Check = value => value === null || shape(value, { frame, bounds: rectangle });
const world3D: Check = value => value === null || shape(value, {
  frameId: contextId, basis: oneOf("right_handed_y_up"), unit: oneOf("world"), bounds: item => rectangle(item, true),
});
const geometry: Check = value => shape(value, {
  elementId: contextId, presence: oneOf("observed", "not_observed"), local2D, world3D,
}) && (value.presence === "observed" || (value.local2D === null && value.world3D === null));
const findingCodes = ["not_observed", "observation_bounded_or_unknown", "visibility_reported_hidden",
  "enabled_reported_false", "outside_frame", "partly_outside_frame", "inside_frame", "zero_area",
  "geometry_unavailable", "visibility_unreported", "window_reported_hidden", "window_reported_inactive"];
const finding: Check = value => shape(value, {
  code: oneOf(...findingCodes), basis: oneOf("reported", "derived", "unknown"),
  observation: reference, evidence: list(16, item => typeof item === "string" && item.length <= 512),
}, { geometryIssue: oneOf("bounds_unreported", "bounds_invalid", "frame_unavailable", "frame_unsupported",
  "world_geometry_only", "coordinate_overflow") });
const diagnosis: Check = value => shape(value, {
  schemaVersion: oneOf(1), elementId: contextId, observation: reference, findings: list(16, finding),
}, { continuity: oneOf("document_boundary", "world_boundary", "no_longer_observed") });
const change: Check = value => shape(value, {
  subject: oneOf("frame", "element"), id: contextId, kind: oneOf("first_observed", "no_longer_observed", "changed"),
  fields: list(10, oneOf(...frameFields, ...elementFields)),
}) && (value.fields as unknown[]).every(oneOf(...(value.subject === "frame" ? frameFields : elementFields)));
const delta: Check = value => value === null || shape(value, {
  schemaVersion: oneOf(1), adapterId: contextId, environmentId: contextId, previous: reference, current: reference,
  coverage: oneOf("bounded_or_unknown", "adapter_reports_not_truncated"), pageOriginChanged: bool,
  documentBoundaryChanged: bool, worldBoundaryChanged: bool, changes: list(1_000, change),
  outputTruncated: bool, windowStateChanged: list(2, oneOf("windowActive", "windowVisible")),
});
const eventSummary: Check = value => shape(value, {
  coverage: oneOf("sample_only", "unknown"), truncated: bool,
  counts: list(CONTEXT_EVENT_KINDS.length, item => shape(item, {
    kind: oneOf(...CONTEXT_EVENT_KINDS), count: n => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 256,
  })),
}, { gap: oneOf("lookback_exceeded") });

interface RequestScope {
  readonly adapterId: string;
  readonly environmentId: string;
  readonly diagnoseElementIds?: readonly string[];
  readonly geometryElementIds?: readonly string[];
  readonly deltaElementIds?: readonly string[];
}

export function contextResponse(value: unknown, scope: RequestScope): StructuralContextUpdate | undefined {
  if (!shape(value, { context: item => shape(item, {
    schemaVersion: oneOf(1), observation: reference, delta, diagnoses: list(64, diagnosis),
    sampleSequence: n => typeof n === "number" && Number.isSafeInteger(n) && n > 0, eventSummary,
  }, { geometry: list(64, geometry) }) })) return undefined;
  const result = value.context as StructuralContextUpdate;
  const sameRef = (sample: ObservationReference) => sample.observationId === result.observation.observationId &&
    sample.capturedAt === result.observation.capturedAt;
  if (result.delta && (result.delta.adapterId !== scope.adapterId ||
      result.delta.environmentId !== scope.environmentId || !sameRef(result.delta.current))) return undefined;
  if (result.delta && scope.deltaElementIds !== undefined) {
    const ids = new Set(scope.deltaElementIds);
    if (result.delta.changes.some(item => item.subject === "element" && !ids.has(item.id))) return undefined;
    if (ids.size === 0 && result.delta.changes.length > 0) return undefined;
  }
  const matches = (items: readonly { elementId: string }[], ids: readonly string[] = []) =>
    items.length === ids.length && items.every((item, index) => item.elementId === ids[index]);
  if (!matches(result.diagnoses, scope.diagnoseElementIds) ||
      !matches(result.geometry ?? [], scope.geometryElementIds) ||
      result.diagnoses.some(item => !sameRef(item.observation) || item.findings.some(f => !sameRef(f.observation)))) {
    return undefined;
  }
  return result;
}

export interface ContextResetResult {
  readonly reset: true;
  readonly pendingObservation: boolean;
}

export function resetResponse(value: unknown): ContextResetResult | undefined {
  return shape(value, { reset: oneOf(true), pendingObservation: bool })
    ? { reset: true, pendingObservation: value.pendingObservation === true }
    : undefined;
}
