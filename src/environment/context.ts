/**
 * Local, read-only structural context derivation.
 * No I/O, label matching, action authorization, text capture, or raw metadata relay.
 * Callers must enforce their own existing environment observation permissions.
 */
import { AxisDirection, CoordinateFrame, CoordinateOrigin, CoordinateSpace, CoordinateUnit, type Rect } from "./coordinates.js";
import type { ElementSnapshot, EnvironmentObservation, WorldGeometry3D } from "./models.js";
import { ValidationError } from "../platform/models.js";
import { summarizeContextEvents, type ContextEventSummary } from "./context-events.js";
import { projectStructuralElementCatalog, validElementCatalogLimit, type StructuralElementCatalog } from "./context-element-catalog.js";
import { projectStructuralTargetState, type StructuralTargetState } from "./context-target-state.js";
import { projectStructuralControlStates, validControlStateSelection, type StructuralControlStates } from "./context-control-states.js";
import { projectStructuralGameState, type StructuralGameState } from "./context-game-state.js";
export type { StructuralGameState } from "./context-game-state.js";
export type { StructuralControlStates, StructuralControlStateEntry, StructuralControlRole } from "./context-control-states.js";
export type { StructuralTargetState } from "./context-target-state.js";
export type { StructuralElementCatalog, StructuralElementCatalogEntry, ElementCatalogRole } from "./context-element-catalog.js";

const MAX_ITEMS = 5_000;
const MAX_CHANGES = 1_000;
const MAX_ID_LENGTH = 512;

type FrameField = "space" | "width" | "height" | "unit" | "origin" | "xAxis" | "yAxis" | "scaleFactor" | "screenOffsetX" | "screenOffsetY";
type ElementField = "role" | "frameId" | "bounds" | "visible" | "enabled" | "worldGeometry3D";
type ChangeKind = "first_observed" | "no_longer_observed" | "changed";

export interface StructuralChange {
  readonly subject: "frame" | "element";
  readonly id: string;
  readonly kind: ChangeKind;
  /** Names only: never includes captured labels, attribute values or raw payloads. */
  readonly fields: readonly (FrameField | ElementField)[];
}
export interface ObservationReference {
  readonly observationId: string;
  readonly capturedAt: string;
}
export interface StructuralDelta {
  readonly schemaVersion: 1;
  readonly adapterId: string;
  readonly environmentId: string;
  readonly previous: ObservationReference;
  readonly current: ObservationReference;
  readonly coverage: "bounded_or_unknown" | "adapter_reports_not_truncated";
  /** A known page-origin boundary prevents element identity matching. */
  readonly pageOriginChanged: boolean;
  /** Same-origin reloads/navigation may replace element IDs as well. */
  readonly documentBoundaryChanged: boolean;
  /** Changed or unknown game instance identity prevents entity matching. */
  readonly worldBoundaryChanged: boolean;
  readonly changes: readonly StructuralChange[];
  /** True means additional change entries were omitted by this function. */
  readonly outputTruncated: boolean;
  readonly windowStateChanged: readonly ("windowActive" | "windowVisible")[];
}

const FRAME_FIELDS: readonly FrameField[] = [
  "space", "width", "height", "unit", "origin", "xAxis", "yAxis",
  "scaleFactor", "screenOffsetX", "screenOffsetY",
];
function ref(observation: EnvironmentObservation): ObservationReference {
  return { observationId: observation.observationId, capturedAt: observation.capturedAt };
}
function requireId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !id.trim() || id.length > MAX_ID_LENGTH) {
    throw new ValidationError("Structural observation identity is missing or too long");
  }
}
function validateDeltaSelection(ids: readonly string[] | undefined): void {
  if (ids === undefined) return;
  if (!Array.isArray(ids) || ids.length > 64 || new Set(ids).size !== ids.length) {
    throw new ValidationError("At most 64 unique element delta targets per update");
  }
  for (const id of ids) requireId(id);
}
function boundedMap<T>(items: T[], getId: (item: T) => string): Map<string, T> {
  if (!Array.isArray(items) || items.length > MAX_ITEMS) {
    throw new ValidationError("Structural context item limit exceeded");
  }
  const result = new Map<string, T>();
  for (const item of items) {
    const id = getId(item);
    requireId(id);
    if (result.has(id)) throw new ValidationError("Duplicate structural observation identity");
    result.set(id, item);
  }
  return result;
}
interface StructuralObservationIndex {
  readonly elements: ReadonlyMap<string, ElementSnapshot>;
  readonly frames: ReadonlyMap<string, CoordinateFrame>;
}

/** Local to one validated observation. Never cache adapter-owned objects. */
function structuralIndex(observation: EnvironmentObservation): StructuralObservationIndex {
  return {
    elements: boundedMap(observation.elements, e => e.elementId),
    frames: boundedMap(observation.frames, f => f.frameId),
  };
}

function validateObservation(o: EnvironmentObservation): void {
  requireId(o.observationId);
  requireId(o.adapterId);
  requireId(o.environmentId);
  if (typeof o.capturedAt !== "string" || !Number.isFinite(Date.parse(o.capturedAt))) {
    throw new ValidationError("Structural observation timestamp must be valid");
  }
}
function notTruncated(o: EnvironmentObservation): boolean {
  // A false elementsTruncated flag is only an adapter claim; unknown coverage
  // in other adapters remains unknown, and even complete AX data isn't all DOM.
  return o.metadata.elementsTruncated === false &&
    o.metadata.accessibilityTreeTruncated !== true;
}
function rectValid(r: Rect): boolean {
  return [r.x, r.y, r.width, r.height, r.x + r.width, r.y + r.height]
    .every(Number.isFinite) && r.width >= 0 && r.height >= 0;
}
function sameRect(a?: Rect | null, b?: Rect | null): boolean {
  if (!a || !b) return !a && !b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
/** Retain only the typed, bounded world data; never raw host metadata. */
function cloneWorldGeometry(value?: WorldGeometry3D | null): WorldGeometry3D | null {
  if (value == null) return null;
  requireId(value.frameId);
  if (value.basis !== "right_handed_y_up" || value.unit !== "world" || !value.bounds) {
    throw new ValidationError("Invalid 3D world geometry");
  }
  const {x,y,z,width,height,depth}=value.bounds;
  if (![x,y,z,width,height,depth].every(n=>typeof n==="number"&&Number.isFinite(n)&&Math.abs(n)<=1e9) ||
      width<0 || height<0 || depth<0) throw new ValidationError("Invalid 3D world bounds");
  return {frameId:value.frameId,basis:value.basis,unit:value.unit,bounds:{x,y,z,width,height,depth}};
}
function sameWorldGeometry(a?:WorldGeometry3D|null,b?:WorldGeometry3D|null):boolean {
  const first=cloneWorldGeometry(a),second=cloneWorldGeometry(b);
  return JSON.stringify(first)===JSON.stringify(second);
}
function changesForElement(a: ElementSnapshot, b: ElementSnapshot): ElementField[] {
  const changed: ElementField[] = [];
  if (a.role !== b.role) changed.push("role");
  if ((a.frameId ?? null) !== (b.frameId ?? null)) changed.push("frameId");
  if (!sameRect(a.bounds, b.bounds)) changed.push("bounds");
  if (!sameWorldGeometry(a.worldGeometry3D,b.worldGeometry3D)) changed.push("worldGeometry3D");
  if ((a.visible ?? null) !== (b.visible ?? null)) changed.push("visible");
  if ((a.enabled ?? null) !== (b.enabled ?? null)) changed.push("enabled");
  return changed;
}

/**
 * Compare two same-scope snapshots; identities are only as stable as the adapter.
 * Disappearance is NOT proof of deletion. A bounded accessibility snapshot
 * cannot prove an element no longer exists in the application.
 */
export function compareStructuralObservations(
  previous: EnvironmentObservation,
  current: EnvironmentObservation,
  /** Omit for the full delta, or pass IDs to include only those element changes and their frames. */
  deltaElementIds?: readonly string[],
): StructuralDelta {
  validateDeltaSelection(deltaElementIds);
  validateComparableObservations(previous, current);
  const previousElements = boundedMap(previous.elements, e => e.elementId);
  const currentElements = boundedMap(current.elements, e => e.elementId);
  return compareIndexedObservations(previous, current,
    { elements: previousElements, frames: boundedMap(previous.frames, f => f.frameId) },
    { elements: currentElements, frames: boundedMap(current.frames, f => f.frameId) }, deltaElementIds);
}

function validateComparableObservations(previous: EnvironmentObservation, current: EnvironmentObservation): void {
  validateObservation(previous);
  validateObservation(current);
  if (previous.environmentId !== current.environmentId ||
      previous.adapterId !== current.adapterId) {
    throw new ValidationError("Cannot compare observations from different scopes");
  }
  if (Date.parse(previous.capturedAt) > Date.parse(current.capturedAt)) {
    throw new ValidationError("Cannot compare observations out of timestamp order");
  }
}

/** Both observations and their local indexes are already validated. No index
 * or adapter-owned object survives the owning accept() call. */
function compareIndexedObservations(
  previous: EnvironmentObservation, current: EnvironmentObservation,
  previousIndex: StructuralObservationIndex, currentIndex: StructuralObservationIndex,
  deltaElementIds?: readonly string[],
): StructuralDelta {
  const changes: StructuralChange[] = [];
  let outputTruncated = false;
  function add(change: StructuralChange): void {
    if (changes.length < MAX_CHANGES) changes.push(change);
    else outputTruncated = true;
  }
  function diff<T>(
    subject: StructuralChange["subject"],
    a: ReadonlyMap<string, T>,
    b: ReadonlyMap<string, T>,
    fieldDiff: (previous: T, current: T) => readonly (FrameField | ElementField)[],
    selection?: ReadonlySet<string>,
  ): void {
    for (const id of [...(selection ?? new Set([...a.keys(), ...b.keys()]))].sort()) {
      if (!a.has(id) && !b.has(id)) continue;
      const before = a.get(id), after = b.get(id);
      if (before === undefined) add({ subject, id, kind: "first_observed", fields: [] });
      else if (after === undefined) add({ subject, id, kind: "no_longer_observed", fields: [] });
      else {
        const fields = fieldDiff(before, after);
        if (fields.length) add({ subject, id, kind: "changed", fields });
      }
    }
  }
  const previousElements = previousIndex.elements;
  const currentElements = currentIndex.elements;
  const elementSelection = deltaElementIds === undefined ? undefined : new Set(deltaElementIds);
  const frameSelection = elementSelection === undefined ? undefined : new Set<string>();
  if (elementSelection && frameSelection) {
    for (const id of elementSelection) {
      const previousFrame = previousElements.get(id)?.frameId;
      const currentFrame = currentElements.get(id)?.frameId;
      if (previousFrame) frameSelection.add(previousFrame);
      if (currentFrame) frameSelection.add(currentFrame);
    }
  }
  diff("frame", previousIndex.frames, currentIndex.frames,
    (a, b) => FRAME_FIELDS.filter(field => a[field] !== b[field]), frameSelection);
  const pageOriginChanged = typeof previous.metadata.pageOrigin === "string" &&
    typeof current.metadata.pageOrigin === "string" && previous.metadata.pageOrigin !== current.metadata.pageOrigin;
  const pDocument = previous.metadata.documentIdentity, cDocument = current.metadata.documentIdentity;
  const documentBoundaryChanged = (pDocument !== undefined || cDocument !== undefined) &&
    (typeof pDocument !== "string" || !/^[a-f0-9]{64}$/.test(pDocument) || pDocument !== cDocument);
  const pWorld = previous.metadata.worldIdentity, cWorld = current.metadata.worldIdentity;
  const worldBoundaryChanged = (pWorld !== undefined || cWorld !== undefined) &&
    (typeof pWorld !== "string" || !/^[a-f0-9]{64}$/.test(pWorld) || pWorld !== cWorld);
  if (!pageOriginChanged && !documentBoundaryChanged && !worldBoundaryChanged) diff("element", previousElements, currentElements, changesForElement, elementSelection);
  const windowStateChanged = (["windowActive", "windowVisible"] as const).filter(key =>
    typeof previous.metadata[key] === "boolean" && typeof current.metadata[key] === "boolean" &&
    previous.metadata[key] !== current.metadata[key]);
  return {
    schemaVersion: 1, adapterId: current.adapterId, environmentId: current.environmentId,
    previous: ref(previous), current: ref(current),
    coverage: notTruncated(previous) && notTruncated(current) ? "adapter_reports_not_truncated" : "bounded_or_unknown",
    pageOriginChanged, documentBoundaryChanged, worldBoundaryChanged, changes, outputTruncated, windowStateChanged,
  };
}

export type DiagnosticFinding =
  | "not_observed" | "observation_bounded_or_unknown" | "visibility_reported_hidden"
  | "enabled_reported_false" | "outside_frame" | "partly_outside_frame" | "inside_frame"
  | "zero_area" | "geometry_unavailable" | "visibility_unreported"
  | "window_reported_hidden" | "window_reported_inactive";
export type LocalGeometryIssue =
  | "bounds_unreported" | "bounds_invalid" | "frame_unavailable" | "frame_unsupported"
  | "world_geometry_only" | "coordinate_overflow";

export interface StructuralDiagnostic {
  readonly code: DiagnosticFinding;
  readonly basis: "reported" | "derived" | "unknown";
  readonly observation: ObservationReference;
  readonly evidence: readonly string[];
  readonly geometryIssue?: LocalGeometryIssue;
}
export interface ElementDiagnosis {
  readonly schemaVersion: 1;
  readonly elementId: string;
  readonly observation: ObservationReference;
  /** Independent findings, not a synthesized probability or clickability verdict. */
  readonly findings: readonly StructuralDiagnostic[];
  /** Available in session diagnoses when a scope boundary or observed disappearance is detected. */
  readonly continuity?: "document_boundary" | "world_boundary" | "no_longer_observed";
}

function validLocalFrame(f: CoordinateFrame): boolean {
  return (f.space === CoordinateSpace.VIEWPORT || f.space === CoordinateSpace.WINDOW ||
    f.space === CoordinateSpace.SCREEN || f.space === CoordinateSpace.APPLICATION) &&
    (f.unit === CoordinateUnit.PIXEL || f.unit === CoordinateUnit.DIP) &&
    (f.origin === CoordinateOrigin.CENTER || f.origin === CoordinateOrigin.TOP_LEFT) &&
    (f.xAxis === AxisDirection.POSITIVE_RIGHT || f.xAxis === AxisDirection.POSITIVE_LEFT) &&
    (f.yAxis === AxisDirection.POSITIVE_DOWN || f.yAxis === AxisDirection.POSITIVE_UP) &&
    Number.isFinite(f.width) && Number.isFinite(f.height) && f.width > 0 && f.height > 0 &&
    Number.isFinite(f.scaleFactor) && f.scaleFactor > 0;
}

/**
 * Diagnose only a caller-supplied, opaque element ID. Geometry is interpreted
 * in its declared frame; screen offsets are not needed for same-frame clipping.
 * No hidden CSS, focus, page loading, occlusion, connectivity or action success
 * is inferred from absent data.
 */
export function diagnoseStructuralElement(observation: EnvironmentObservation, elementId: string): ElementDiagnosis {
  validateObservation(observation);
  requireId(elementId);
  return diagnoseIndexedElement(observation, elementId, structuralIndex(observation));
}

/** Internal only; caller validates the observation, selected ID and index. */
function diagnoseIndexedElement(observation: EnvironmentObservation, elementId: string,
  { elements, frames }: StructuralObservationIndex): ElementDiagnosis {
  const findings: StructuralDiagnostic[] = [];
  const add = (code: DiagnosticFinding, basis: StructuralDiagnostic["basis"], ...evidence: string[]) => {
    findings.push({ code, basis, observation: ref(observation), evidence });
  };
  if (observation.metadata.windowVisible === false) add("window_reported_hidden", "reported", "metadata.windowVisible=false");
  if (observation.metadata.windowActive === false) add("window_reported_inactive", "reported", "metadata.windowActive=false");
  const element = elements.get(elementId);
  if (!element) {
    add("not_observed", "reported", "No matching ID in this observation; absence is not deletion.");
    if (!notTruncated(observation)) add("observation_bounded_or_unknown", "unknown",
      "The adapter reports truncation or does not attest to non-truncation.");
    return { schemaVersion: 1, elementId, observation: ref(observation), findings };
  }
  if (element.visible === false) add("visibility_reported_hidden", "reported", "element.visible=false (adapter report)");
  else if (element.visible !== true) add("visibility_unreported", "unknown", "No explicit visibility report");
  if (element.enabled === false) add("enabled_reported_false", "reported", "element.enabled=false");
  const frame = typeof element.frameId === "string" ? frames.get(element.frameId) : undefined;
  const bounds = element.bounds;
  function unavailable(geometryIssue: LocalGeometryIssue, evidence: string): void {
    findings.push({ code: "geometry_unavailable", basis: "unknown", observation: ref(observation),
      evidence: [evidence], geometryIssue });
  }
  if (!bounds || !rectValid(bounds) || !frame || !validLocalFrame(frame)) {
    if (element.worldGeometry3D || (frame?.space === CoordinateSpace.GAME_WORLD && frame.unit === CoordinateUnit.WORLD)) {
      unavailable("world_geometry_only", "The element is represented in a world frame; there is no verified local projection.");
    } else if (!bounds) {
      unavailable("bounds_unreported", "The adapter supplied no local rectangle for this element.");
    } else if (!rectValid(bounds)) {
      unavailable("bounds_invalid", "The reported rectangle has invalid dimensions or non-finite coordinates.");
    } else if (!frame) {
      unavailable("frame_unavailable", "The local rectangle has no matching coordinate frame in this observation.");
    } else {
      unavailable("frame_unsupported", "The reported frame does not support local clipping diagnostics.");
    }
  } else if (bounds.width === 0 || bounds.height === 0) {
    add("zero_area", "derived", "Reported rectangle has zero width or height.");
  } else {
    // Same-frame comparison only; dimensions and rectangle are in the same
    // logical units, so applying physical scale/offset to one side is incorrect.
    const convertX = (x: number) => (frame.xAxis === AxisDirection.POSITIVE_RIGHT ? x : -x) +
      (frame.origin === CoordinateOrigin.CENTER ? frame.width / 2 : 0);
    const convertY = (y: number) => (frame.yAxis === AxisDirection.POSITIVE_DOWN ? y : -y) +
      (frame.origin === CoordinateOrigin.CENTER ? frame.height / 2 : 0);
    const xs = [convertX(bounds.x), convertX(bounds.x + bounds.width)];
    const ys = [convertY(bounds.y), convertY(bounds.y + bounds.height)];
    const left = Math.min(...xs), right = Math.max(...xs);
    const top = Math.min(...ys), bottom = Math.max(...ys);
    const evidence = "Rectangle intersects declared " + frame.space + " extent in local units";
    if (![left, right, top, bottom].every(Number.isFinite)) unavailable("coordinate_overflow", "Frame-local coordinate conversion overflowed.");
    else if (right <= 0 || bottom <= 0 || left >= frame.width || top >= frame.height) add("outside_frame", "derived", evidence + ": no positive-area intersection.");
    else if (left < 0 || top < 0 || right > frame.width || bottom > frame.height) add("partly_outside_frame", "derived", evidence + ": partially intersecting; occlusion unknown.");
    else add("inside_frame", "derived", evidence + ": fully inside; actual visibility/clickability unknown.");
  }
  return { schemaVersion: 1, elementId, observation: ref(observation), findings };
}

/** Explicitly requested numeric geometry only, scoped to this observation.
 * 2D and world 3D are distinct; a missing frame or invalid rectangle is unknown.
 * No label, attributes, text, actions, or automatic screen projection. */
export interface StructuralElementGeometry {
  readonly elementId: string;
  readonly presence: "observed" | "not_observed";
  readonly local2D: { readonly frame: Pick<CoordinateFrame, "frameId" | FrameField>; readonly bounds: Rect } | null;
  readonly world3D: WorldGeometry3D | null;
}
function projectGeometry({ elements, frames }: StructuralObservationIndex, ids: readonly string[]): StructuralElementGeometry[] {
  return ids.map(elementId => {
    requireId(elementId);
    const e = elements.get(elementId);
    if (!e) return { elementId, presence: "not_observed", local2D: null, world3D: null };
    const f = typeof e.frameId === "string" ? frames.get(e.frameId) : undefined;
    const r = e.bounds;
    return {
      elementId, presence: "observed",
      local2D: f && r && rectValid(r) ? {
        frame: {
          frameId: f.frameId, space: f.space, width: f.width, height: f.height,
          unit: f.unit, origin: f.origin, xAxis: f.xAxis, yAxis: f.yAxis,
          scaleFactor: f.scaleFactor, screenOffsetX: f.screenOffsetX, screenOffsetY: f.screenOffsetY,
        },
        bounds: { x: r.x, y: r.y, width: r.width, height: r.height },
      } : null,
      world3D: cloneWorldGeometry(e.worldGeometry3D),
    };
  });
}
export interface StructuralContextUpdate {
  readonly schemaVersion: 1;
  readonly observation: ObservationReference;
  /** Null on the first sample after construction or reset. */
  readonly delta: StructuralDelta | null;
  readonly diagnoses: readonly ElementDiagnosis[];
  /** Absent unless a caller explicitly selects geometry targets. */
  readonly geometry?: readonly StructuralElementGeometry[];
  /** Absent unless the caller explicitly asks for bounded observed IDs. */
  readonly elementCatalog?: StructuralElementCatalog;
  /** Omitted by default; null means target-level state is not safely available. */
  readonly targetState?: StructuralTargetState | null;
  /** Absent unless explicit opaque control IDs were selected. */
  readonly controlStates?: StructuralControlStates;
  /** Trusted host SDK only, never requested or returned by local Context HTTP. */
  readonly gameState?: StructuralGameState | null;
  /** Monotonic within this sampling session; reset starts a new sequence. */
  readonly sampleSequence: number;
  readonly eventSummary: ContextEventSummary;
}

export interface HostStructuralContextOptions {
  /** Explicit local host opt-in for the already authorized game API sample. */
  readonly includeGameState?: boolean;
}

/**
 * One caller-owned context sampler. It has no timer, adapter, global cache,
 * network, or implicit permissions. The owning authorized session supplies
 * its own snapshots and MUST discard/reset this on access revocation or close.
 * Only its latest minimal structural projection is retained.
 */
export class StructuralContextSession {
  readonly #adapterId: string;
  readonly #environmentId: string;
  #last: EnvironmentObservation | null = null;
  #recentEvents: string[] = [];
  #sequence = 0;

  constructor(scope: { adapterId: string; environmentId: string }) {
    requireId(scope.adapterId);
    requireId(scope.environmentId);
    this.#adapterId = scope.adapterId;
    this.#environmentId = scope.environmentId;
  }

  reset(): void { this.#last = null; this.#recentEvents = []; this.#sequence = 0; }

  accept(
    observation: EnvironmentObservation,
    diagnoseIds: readonly string[] = [],
    geometryIds: readonly string[] = [],
    deltaElementIds?: readonly string[],
    elementCatalogLimit?: number,
    includeTargetState?: boolean,
    controlStateIds?: readonly string[],
    hostOptions?: HostStructuralContextOptions,
  ): StructuralContextUpdate {
    if (hostOptions !== undefined && (!hostOptions || typeof hostOptions !== "object" || Array.isArray(hostOptions) ||
      Object.keys(hostOptions).some(key=>key!=="includeGameState") ||
      (hostOptions.includeGameState!==undefined &&
        (!Object.hasOwn(hostOptions,"includeGameState") || typeof hostOptions.includeGameState!=="boolean")))) {
      throw new ValidationError("Invalid host structural context options");
    }
    if (controlStateIds !== undefined && !validControlStateSelection(controlStateIds)) {
      throw new ValidationError("Invalid structural control state selection");
    }
    if (includeTargetState !== undefined && typeof includeTargetState !== "boolean") {
      throw new ValidationError("Invalid structural target state opt-in");
    }
    if (elementCatalogLimit !== undefined && !validElementCatalogLimit(elementCatalogLimit)) {
      throw new ValidationError("Invalid structural element catalog limit");
    }
    validateDeltaSelection(deltaElementIds);
    validateObservation(observation);
    if (observation.adapterId !== this.#adapterId || observation.environmentId !== this.#environmentId) {
      throw new ValidationError("Observation is outside this context session's scope");
    }
    if (!Array.isArray(diagnoseIds) || diagnoseIds.length > 64) {
      throw new ValidationError("At most 64 element diagnoses can be requested per context update");
    }
    if (new Set(diagnoseIds).size !== diagnoseIds.length) {
      throw new ValidationError("Duplicate element diagnosis request");
    }
    if (!Array.isArray(geometryIds) || geometryIds.length > 64 || new Set(geometryIds).size !== geometryIds.length) {
      throw new ValidationError("At most 64 unique element geometry targets per update");
    }
    for (const id of geometryIds) requireId(id);
    // Validate limits before cloning, and keep inputs detached from later mutations.
    boundedMap(observation.frames, f => f.frameId);
    const currentElements = boundedMap(observation.elements, e => e.elementId);
    const metadata: Record<string, unknown> = {};
    for (const key of ["elementsTruncated", "accessibilityTreeTruncated", "windowActive", "windowVisible"] as const) {
      if (typeof observation.metadata[key] === "boolean") metadata[key] = observation.metadata[key];
    }
    // A private bounded origin value is used only to detect a known scope
    // boundary. It is discarded on reset and never appears in context output.
    if (typeof observation.metadata.pageOrigin === "string" && observation.metadata.pageOrigin.length <= 2048) {
      metadata.pageOrigin = observation.metadata.pageOrigin;
    }
    if (observation.metadata.documentIdentity !== undefined) {
      // Unknown/malformed identity is retained as null so continuity is never guessed.
      const identity = observation.metadata.documentIdentity;
      metadata.documentIdentity = typeof identity === "string" && /^[a-f0-9]{64}$/.test(identity) ? identity : null;
    }
    if (observation.metadata.worldIdentity !== undefined) {
      const identity = observation.metadata.worldIdentity;
      metadata.worldIdentity = typeof identity === "string" && /^[a-f0-9]{64}$/.test(identity) ? identity : null;
    }
    if (typeof observation.metadata.sourceIdentity === "string" && /^[a-f0-9]{64}$/.test(observation.metadata.sourceIdentity)) {
      metadata.sourceIdentity = observation.metadata.sourceIdentity;
    }
    if (Number.isSafeInteger(observation.metadata.sourceRevision) && Number(observation.metadata.sourceRevision) >= 0) {
      metadata.sourceRevision = Number(observation.metadata.sourceRevision);
    }
    if (typeof observation.metadata.sourceRevisionSemantics === "string") {
      metadata.sourceRevisionSemantics = observation.metadata.sourceRevisionSemantics;
    }
    const snapshot: EnvironmentObservation = {
      observationId: observation.observationId, capturedAt: observation.capturedAt,
      adapterId: observation.adapterId, environmentId: observation.environmentId,
      frames: observation.frames.map(f => new CoordinateFrame({
        frameId: f.frameId, space: f.space, width: f.width, height: f.height,
        unit: f.unit, origin: f.origin, xAxis: f.xAxis, yAxis: f.yAxis,
        scaleFactor: f.scaleFactor, screenOffsetX: f.screenOffsetX, screenOffsetY: f.screenOffsetY,
      })),
      elements: observation.elements.map(e => ({
        elementId: e.elementId, role: e.role, frameId: e.frameId,
        bounds: e.bounds ? { x: e.bounds.x, y: e.bounds.y, width: e.bounds.width, height: e.bounds.height } : null,
        worldGeometry3D: cloneWorldGeometry(e.worldGeometry3D),
        visible: e.visible, enabled: e.enabled,
      })),
      metadata, events: [], evidence: [],
    };
    if (this.#last?.observationId === snapshot.observationId) throw new ValidationError("Repeated observation identity");
    // The same detached, validated maps support delta, diagnoses and geometry.
    // No adapter-owned objects or index are retained beyond this accept call.
    // The old baseline is indexed once; no additional prior-id set is needed.
    let currentIndex: StructuralObservationIndex | undefined;
    function indexForSelection(): StructuralObservationIndex {
      if (!currentIndex) {
        validateObservation(snapshot);
        currentIndex = structuralIndex(snapshot);
      }
      return currentIndex;
    }
    if (this.#last) {
      validateDeltaSelection(deltaElementIds);
      validateComparableObservations(this.#last, snapshot);
    }
    const previousIndex = this.#last ? structuralIndex(this.#last) : undefined;
    const delta = this.#last && previousIndex ?
      compareIndexedObservations(this.#last, snapshot, previousIndex, indexForSelection(), deltaElementIds) : null;
    const boundary = delta?.pageOriginChanged || delta?.documentBoundaryChanged || delta?.worldBoundaryChanged;
    const previousSource = this.#last ? {
      identity: typeof this.#last.metadata.sourceIdentity === "string" ? this.#last.metadata.sourceIdentity : null,
      revision: Number.isSafeInteger(this.#last.metadata.sourceRevision) ? Number(this.#last.metadata.sourceRevision) : null,
      semantics: typeof this.#last.metadata.sourceRevisionSemantics === "string" ? this.#last.metadata.sourceRevisionSemantics : null,
    } : undefined;
    const eventUpdate = summarizeContextEvents(observation, this.#last?.capturedAt ?? null,
      boundary ? [] : this.#recentEvents, previousSource);
    const diagnoses = diagnoseIds.map(id => {
      requireId(id);
      const diagnosis = diagnoseIndexedElement(snapshot, id, indexForSelection());
      if (delta?.pageOriginChanged || delta?.documentBoundaryChanged) {
        return { ...diagnosis, continuity: "document_boundary" as const };
      }
      if (delta?.worldBoundaryChanged) return { ...diagnosis, continuity: "world_boundary" as const };
      if (previousIndex?.elements.has(id) && diagnosis.findings.some(finding => finding.code === "not_observed")) {
        return { ...diagnosis, continuity: "no_longer_observed" as const };
      }
      return diagnosis;
    });
    const geometry = geometryIds.length ? projectGeometry(indexForSelection(), geometryIds) : undefined;
    const elementCatalog = elementCatalogLimit === undefined ? undefined :
      projectStructuralElementCatalog(snapshot, indexForSelection().elements, elementCatalogLimit);
    // Project the trusted current sample, not the minimal baseline from
    // which raw evidence, private origin and source metadata were stripped.
    const targetState = includeTargetState === true ? projectStructuralTargetState(observation) : undefined;
    const controlStates = controlStateIds === undefined ? undefined :
      projectStructuralControlStates(observation, currentElements, controlStateIds);
    const gameState = hostOptions?.includeGameState === true ? projectStructuralGameState(observation) : undefined;
    this.#last = snapshot;
    this.#recentEvents = eventUpdate.recent;
    this.#sequence++;
    return { schemaVersion: 1, observation: ref(snapshot), delta, diagnoses, ...(geometry ? { geometry } : {}),
      ...(elementCatalog ? { elementCatalog } : {}), ...(targetState !== undefined ? { targetState } : {}),
      ...(controlStates !== undefined ? { controlStates } : {}), ...(gameState !== undefined ? { gameState } : {}), sampleSequence: this.#sequence, eventSummary: eventUpdate.summary };
  }
}
