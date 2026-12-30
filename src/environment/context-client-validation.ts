import { CONTEXT_EVENT_KINDS, hasUnreliableEventContinuity } from "./context-events.js";
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "./coordinates.js";
import type { ObservationReference, StructuralContextUpdate } from "./context.js";
import { ELEMENT_CATALOG_ROLES, MAX_ELEMENT_CATALOG_LIMIT, MAX_ELEMENT_CATALOG_OBSERVED_COUNT, validCatalogElementId, validElementCatalogLimit } from "./context-element-catalog.js";
import { targetStateDimension, targetStateOffset, targetStateScale, targetStateId, targetStateTimestamp } from "./context-target-state.js";
import { MAX_CONTROL_STATE_IDS, CONTROL_STATE_ROLES, validControlStateSelection } from "./context-control-states.js";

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
function unique<T>(values: readonly T[]): boolean { return new Set(values).size === values.length; }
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
}) && (value.fields as unknown[]).every(oneOf(...(value.subject === "frame" ? frameFields : elementFields))) &&
  unique(value.fields as unknown[]) && ((value.kind === "changed") === ((value.fields as unknown[]).length > 0));
const delta: Check = value => value === null || shape(value, {
  schemaVersion: oneOf(1), adapterId: contextId, environmentId: contextId, previous: reference, current: reference,
  coverage: oneOf("bounded_or_unknown", "adapter_reports_not_truncated"), pageOriginChanged: bool,
  documentBoundaryChanged: bool, worldBoundaryChanged: bool, changes: list(1_000, change),
  outputTruncated: bool, windowStateChanged: list(2, oneOf("windowActive", "windowVisible")),
});
const eventSummary: Check = value => shape(value, {
  coverage: oneOf("sample_only", "unknown"), truncated: bool,
  sourceRevision: v => v === null || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0),
  sourceContinuity: oneOf("initial", "continuous", "advanced", "gap", "stale", "source_changed", "unknown"),
  eventOrder: oneOf("ordered", "unknown", "reordered"), sequenceGap: oneOf("detected", "none_observed", "unknown"),
  staleEvents: bool, duplicateEvents: bool,
  counts: list(CONTEXT_EVENT_KINDS.length, item => shape(item, {
    kind: oneOf(...CONTEXT_EVENT_KINDS), count: n => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 256,
  })),
}, { gap: oneOf("lookback_exceeded") });

const elementCatalog: Check = value => shape(value, {
  adapterId: contextId, environmentId: contextId, observation: reference,
  observedCount: n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= MAX_ELEMENT_CATALOG_OBSERVED_COUNT,
  coverage: oneOf("bounded_or_unknown", "adapter_reports_not_truncated"), outputTruncated: bool,
  entries: list(MAX_ELEMENT_CATALOG_LIMIT, entry => shape(entry, {
    elementId: validCatalogElementId, role: oneOf(...ELEMENT_CATALOG_ROLES),
    visible: val => val === null || bool(val), enabled: val => val === null || bool(val),
  })),
});

const targetStateFields = {
  environmentId: targetStateId, observation: (value:unknown) => shape(value,{observationId:targetStateId,capturedAt:targetStateTimestamp}), frameId: targetStateId,
  width: targetStateDimension, height: targetStateDimension,
};
const targetState: Check = value => value === null ||
  shape(value, { ...targetStateFields, kind:oneOf("browser_visual_viewport"), adapterId:oneOf("chromium-cdp-browser"),
    unit:oneOf("css_pixel"),visualScale:targetStateScale }) ||
  shape(value, { ...targetStateFields, kind:oneOf("desktop_window"), adapterId:oneOf("touchpoint-native-desktop"),
    unit:oneOf("backend_window_unit"),screenOffsetX:targetStateOffset,screenOffsetY:targetStateOffset,
    windowActive:bool,windowVisible:oneOf(true) });

const controlEntry: Check = value => shape(value, {
  elementId:validCatalogElementId,presence:oneOf("observed","not_observed"),
  role:oneOf(null,...CONTROL_STATE_ROLES),checked:oneOf(null,true,false,"mixed"),
}) && (value.presence === "observed" || (value.role === null && value.checked === null)) &&
  (value.role !== null || value.checked === null) &&
  (value.checked !== "mixed" || value.role === "checkbox");
const controlStates:Check = value=>shape(value,{
  adapterId:validCatalogElementId,environmentId:validCatalogElementId,
  observation:item=>shape(item,{observationId:validCatalogElementId,capturedAt:timestamp}),
  entries:list(MAX_CONTROL_STATE_IDS,controlEntry),
});

interface RequestScope {
  readonly adapterId: string;
  readonly environmentId: string;
  readonly diagnoseElementIds?: readonly string[];
  readonly geometryElementIds?: readonly string[];
  readonly deltaElementIds?: readonly string[];
  readonly elementCatalogLimit?: number;
  readonly includeTargetState?: boolean;
  readonly controlStateElementIds?: readonly string[];
}

export function contextResponse(value: unknown, scope: RequestScope): StructuralContextUpdate | undefined {
  if (!shape(value, { context: item => shape(item, {
    schemaVersion: oneOf(1), observation: reference, delta, diagnoses: list(64, diagnosis),
    sampleSequence: n => typeof n === "number" && Number.isSafeInteger(n) && n > 0, eventSummary,
  }, { geometry: list(64, geometry), elementCatalog, targetState, controlStates }) })) return undefined;
  const result = value.context as StructuralContextUpdate;
  const sameRef = (sample: ObservationReference) => sample.observationId === result.observation.observationId &&
    sample.capturedAt === result.observation.capturedAt;
  // A response is one bounded sample, not a server assertion of an unlimited
  // history. Reject contradictory/replayed deltas and impossible event totals
  // before presenting them as evidence to the user's AI.
  const events = result.eventSummary;
  if (hasUnreliableEventContinuity(events) && events.coverage === "sample_only" && events.counts.length > 0) return undefined;
  if (!unique(events.counts.map(item => item.kind)) ||
      events.counts.reduce((sum, item) => sum + item.count, 0) > 256 ||
      (result.delta === null) !== (result.sampleSequence === 1)) return undefined;
  const catalog = result.elementCatalog;
  const requestedLimit = scope.elementCatalogLimit;
  if (requestedLimit === undefined) {
    if (catalog !== undefined) return undefined;
  } else {
    if (!validElementCatalogLimit(requestedLimit) || !catalog ||
        catalog.adapterId !== scope.adapterId || catalog.environmentId !== scope.environmentId ||
        !sameRef(catalog.observation) ||
        catalog.entries.length !== Math.min(catalog.observedCount, requestedLimit) ||
        catalog.outputTruncated !== (catalog.observedCount > requestedLimit) ||
        !catalog.entries.every((item, index) => index === 0 || catalog.entries[index-1].elementId < item.elementId)) {
      return undefined;
    }
    // A non-truncated catalog enumerates the entire *sample*, not the whole
    // environment. Reject internally contradictory evidence before returning
    // it. Presence in even a truncated projection is positive evidence.
    const catalogIds = new Set(catalog.entries.map(item => item.elementId));
    const conflicts = (elementId: string, observed: boolean) =>
      observed ? !catalog.outputTruncated && !catalogIds.has(elementId) : catalogIds.has(elementId);
    if (result.controlStates?.entries.some(item=>conflicts(item.elementId,item.presence==="observed") ||
          (item.role!==null && catalog.entries.some(row=>row.elementId===item.elementId && row.role!==item.role))) ||
        result.geometry?.some(item => conflicts(item.elementId, item.presence === "observed")) ||
        result.diagnoses.some(item => conflicts(item.elementId, !item.findings.some(f => f.code === "not_observed"))) ||
        result.delta?.changes.some(item => item.subject === "element" &&
          conflicts(item.id, item.kind !== "no_longer_observed"))) return undefined;
  }
  const controls=result.controlStates;
  if (scope.controlStateElementIds===undefined) {
    if (controls!==undefined) return undefined;
  } else {
    const ids=scope.controlStateElementIds;
    if (!validControlStateSelection(ids) || !controls || controls.adapterId!==scope.adapterId ||
        controls.environmentId!==scope.environmentId || !sameRef(controls.observation) ||
        controls.entries.length!==ids.length || controls.entries.some((item,index)=>item.elementId!==ids[index])) return undefined;
    for (const item of controls.entries) {
      const observed=item.presence==="observed";
      if (item.role!==null && (scope.adapterId!=="chromium-cdp-browser" || !/^cdp:[a-f0-9]{64}$/.test(item.elementId))) return undefined;
      if (result.geometry?.some(g=>g.elementId===item.elementId&&(g.presence==="observed")!==observed) ||
          result.diagnoses.some(d=>d.elementId===item.elementId&&(!d.findings.some(f=>f.code==="not_observed"))!==observed) ||
          result.delta?.changes.some(change=>change.subject==="element"&&change.id===item.elementId&&
            (change.kind!=="no_longer_observed")!==observed)) return undefined;
    }
  }
  const target = result.targetState;
  if (scope.includeTargetState === true) {
    if (target === undefined) return undefined;
    if (target !== null) {
      if (target.adapterId !== scope.adapterId || target.environmentId !== scope.environmentId ||
          !sameRef(target.observation) ||
          target.frameId !== (target.kind === "browser_visual_viewport" ? "viewport:" : "window:") + scope.environmentId) return undefined;
      // Known browser/desktop projections describe their one structural frame.
      // Selected element geometry from the same sample must not contradict it.
      for (const item of result.geometry ?? []) {
        if (item.world3D !== null) return undefined;
        const f = item.local2D?.frame;
        if (f && (f.frameId !== target.frameId || f.width !== target.width || f.height !== target.height ||
            f.space !== (target.kind === "browser_visual_viewport" ? CoordinateSpace.VIEWPORT : CoordinateSpace.WINDOW) ||
            f.unit !== CoordinateUnit.PIXEL || f.origin !== CoordinateOrigin.TOP_LEFT ||
            f.xAxis !== AxisDirection.POSITIVE_RIGHT || f.yAxis !== AxisDirection.POSITIVE_DOWN || f.scaleFactor !== 1 ||
            f.screenOffsetX !== (target.kind === "desktop_window" ? target.screenOffsetX : null) ||
            f.screenOffsetY !== (target.kind === "desktop_window" ? target.screenOffsetY : null))) return undefined;
      }
      if (result.diagnoses.some(d => d.findings.some(f => f.code === "window_reported_hidden" ||
          (f.code === "window_reported_inactive" && (target.kind !== "desktop_window" || target.windowActive)))) ||
          result.delta?.changes.some(item => item.subject === "frame" && item.id === target.frameId && item.kind === "no_longer_observed")) return undefined;
    }
  } else if (target !== undefined) return undefined;
  const currentDelta = result.delta;
  if (currentDelta) {
    const elapsed = Date.parse(currentDelta.current.capturedAt) - Date.parse(currentDelta.previous.capturedAt);
    const boundary = currentDelta.pageOriginChanged || currentDelta.documentBoundaryChanged || currentDelta.worldBoundaryChanged;
    if (currentDelta.adapterId !== scope.adapterId ||
        currentDelta.environmentId !== scope.environmentId || !sameRef(currentDelta.current) ||
        currentDelta.previous.observationId === currentDelta.current.observationId || elapsed < 0 ||
        (events.gap === "lookback_exceeded") !== (elapsed > 120_000) ||
        !unique(currentDelta.windowStateChanged) ||
        !unique(currentDelta.changes.map(item => JSON.stringify([item.subject, item.id]))) ||
        (boundary && currentDelta.changes.some(item => item.subject === "element")) ||
        (currentDelta.outputTruncated && currentDelta.changes.length !== 1_000)) return undefined;
  } else if (events.gap) return undefined;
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

/** Explicit owner-local target list. An origin is metadata, not a URL to visit. */
export type LocalStructuralAdapterId = "chromium-cdp-browser" | "touchpoint-native-desktop";
export type LocalStructuralTarget =
  | { readonly adapterId: "chromium-cdp-browser"; readonly environmentId: string; readonly pageOrigin: string }
  | { readonly adapterId: "touchpoint-native-desktop"; readonly environmentId: string };

export function localTargetResponse(value: unknown, adapterId: LocalStructuralAdapterId): readonly LocalStructuralTarget[] | undefined {
  if (!shape(value, { targets: item => Array.isArray(item) && item.length <= 512 })) return undefined;
  const results: LocalStructuralTarget[] = [];
  const seen = new Set<string>();
  for (const entry of value.targets as unknown[]) {
    if (adapterId === "chromium-cdp-browser") {
      if (!shape(entry, { environmentId: item => contextId(item) && /^[A-Za-z0-9_-]{1,128}$/.test(item),
        pageOrigin: item => typeof item === "string" && item.length <= 512 })) return undefined;
      const environmentId = entry.environmentId as string, pageOrigin = entry.pageOrigin as string;
      let url: URL;
      try { url = new URL(pageOrigin); } catch { return undefined; }
      if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== pageOrigin || seen.has(environmentId)) return undefined;
      seen.add(environmentId);
      results.push({ adapterId, environmentId, pageOrigin });
    } else if (adapterId === "touchpoint-native-desktop") {
      if (!shape(entry, { environmentId: item => contextId(item) && !/[\p{Cc}\p{Cf}]/u.test(item) })) return undefined;
      const environmentId = entry.environmentId as string;
      if (seen.has(environmentId)) return undefined;
      seen.add(environmentId);
      results.push({ adapterId, environmentId });
    } else return undefined;
  }
  return results;
}
