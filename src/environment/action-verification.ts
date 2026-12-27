/**
 * Local structural postcondition checking; no action execution or authorization.
 * Only a trusted runtime may collect observations and choose the action window.
 */
import { createHash } from "node:crypto";
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit, type CoordinateFrame, type Rect } from "./coordinates.js";
import { EvidenceSource, EnvironmentActionStatus, type ElementSnapshot, type EnvironmentObservation } from "./models.js";

export type StructuralExpectation =
  | { readonly kind: "visibility"; readonly elementId: string; readonly expected: boolean }
  | { readonly kind: "enabled"; readonly elementId: string; readonly expected: boolean }
  | { readonly kind: "position_changed"; readonly elementId: string; readonly minDistance: number };

export interface ActionVerificationWindow {
  readonly actionId: string;
  readonly startedAtMs: number;
  readonly completedAtMs: number;
  readonly verifiedAtMs: number;
}

export type VerificationReason =
  | "transition_observed" | "postcondition_not_met" | "already_satisfied"
  | "invalid_input" | "invalid_time_window" | "stale_or_unordered_observation"
  | "scope_mismatch" | "origin_changed_or_unknown" | "document_changed_or_unknown" | "structural_evidence_missing"
  | "target_missing_or_ambiguous" | "identity_mismatch" | "state_unreported"
  | "geometry_unavailable" | "frame_changed";

export interface StructuralVerificationResult {
  readonly status: EnvironmentActionStatus.SUCCEEDED | EnvironmentActionStatus.FAILED | EnvironmentActionStatus.UNVERIFIED;
  readonly reason: VerificationReason;
  /** Deterministic digest of the relevant bounded projection, not persisted evidence or an authentication signature. */
  readonly evidenceRef: string | null;
}

const MAX_WINDOW_MS = 60_000;
const MAX_ITEMS = 5_000;
const MAX_ID = 512;
const UNKNOWN = EnvironmentActionStatus.UNVERIFIED;
const FAILED = EnvironmentActionStatus.FAILED;
const SUCCESS = EnvironmentActionStatus.SUCCEEDED;

function unsure(reason: VerificationReason): StructuralVerificationResult {
  return { status: UNKNOWN, reason, evidenceRef: null };
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID && value.trim() === value;
}
function validMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function dateMs(value: unknown): number {
  return typeof value === "string" && value.length <= 64 ? Date.parse(value) : NaN;
}
function rectValid(rect: Rect | null | undefined): rect is Rect {
  return !!rect && [rect.x, rect.y, rect.width, rect.height, rect.x + rect.width, rect.y + rect.height].every(Number.isFinite) &&
    rect.width > 0 && rect.height > 0;
}
function finitePositive(value: number): boolean { return Number.isFinite(value) && value > 0; }

function frameValid(frame: CoordinateFrame): boolean {
  return id(frame.frameId) &&
    Object.values(CoordinateSpace).includes(frame.space) &&
    frame.space !== CoordinateSpace.GAME_WORLD && frame.space !== CoordinateSpace.CUSTOM &&
    (frame.unit === CoordinateUnit.PIXEL || frame.unit === CoordinateUnit.DIP) &&
    (frame.origin === CoordinateOrigin.CENTER || frame.origin === CoordinateOrigin.TOP_LEFT) &&
    (frame.xAxis === AxisDirection.POSITIVE_LEFT || frame.xAxis === AxisDirection.POSITIVE_RIGHT) &&
    (frame.yAxis === AxisDirection.POSITIVE_UP || frame.yAxis === AxisDirection.POSITIVE_DOWN) &&
    [frame.width, frame.height, frame.scaleFactor].every(finitePositive) &&
    ((frame.screenOffsetX === null && frame.screenOffsetY === null) ||
      (Number.isFinite(frame.screenOffsetX) && Number.isFinite(frame.screenOffsetY)));
}
function frameProjection(frame: CoordinateFrame) {
  return [frame.frameId, frame.space, frame.width, frame.height, frame.unit, frame.origin,
    frame.xAxis, frame.yAxis, frame.scaleFactor, frame.screenOffsetX, frame.screenOffsetY];
}
function evidenceAt(o: EnvironmentObservation, captured: number): boolean {
  return Array.isArray(o.evidence) && o.evidence.length <= MAX_ITEMS && o.evidence.some(e =>
    e?.source === EvidenceSource.STRUCTURAL && dateMs(e.capturedAt) === captured
  );
}
function target(o: EnvironmentObservation, elementId: string): ElementSnapshot | undefined {
  if (!Array.isArray(o.elements) || o.elements.length > MAX_ITEMS) return undefined;
  const elements = o.elements.filter(e => e?.elementId === elementId);
  return elements.length === 1 ? elements[0] : undefined;
}
function findFrame(o: EnvironmentObservation, frameId: string): CoordinateFrame | undefined {
  if (!Array.isArray(o.frames) || o.frames.length > MAX_ITEMS) return undefined;
  const frames = o.frames.filter(f => f?.frameId === frameId);
  return frames.length === 1 && frameValid(frames[0]) ? frames[0] : undefined;
}

/**
 * Verify an explicitly observed transition bracketing an action. A matching
 * postcondition that already held is unverified, not success. A reported
 * contrary state in the fresh post-action snapshot means this check failed;
 * it does not assert that the underlying action never occurred.
 * No assessment of causation, inferred absence, arbitrary confidence or
 * labels/attributes/event payloads is made.
 */
export function verifyStructuralAction(
  before: EnvironmentObservation,
  after: EnvironmentObservation,
  expectation: StructuralExpectation,
  window: ActionVerificationWindow,
): StructuralVerificationResult {
  if (!before || !after || !window || !expectation ||
    !id(window.actionId) || !id(expectation.elementId) ||
    (expectation.kind !== "visibility" && expectation.kind !== "enabled" && expectation.kind !== "position_changed") ||
    (expectation.kind === "position_changed" ? !finitePositive(expectation.minDistance) : typeof expectation.expected !== "boolean")) {
    return unsure("invalid_input");
  }
  const { startedAtMs: start, completedAtMs: end, verifiedAtMs: now } = window;
  if (!validMs(start) || !validMs(end) || !validMs(now) || start > end || end > now ||
    end - start > MAX_WINDOW_MS || now - end > MAX_WINDOW_MS) return unsure("invalid_time_window");
  if (![before.observationId, after.observationId, before.adapterId, after.adapterId,
    before.environmentId, after.environmentId].every(id)) return unsure("invalid_input");
  if (before.adapterId !== after.adapterId || before.environmentId !== after.environmentId) return unsure("scope_mismatch");
  const bTime = dateMs(before.capturedAt), aTime = dateMs(after.capturedAt);
  if (!validMs(bTime) || !validMs(aTime) || bTime >= start || aTime <= end || aTime > now ||
    start - bTime > MAX_WINDOW_MS || now - aTime > MAX_WINDOW_MS || before.observationId === after.observationId) {
    return unsure("stale_or_unordered_observation");
  }
  if (!evidenceAt(before, bTime) || !evidenceAt(after, aTime)) return unsure("structural_evidence_missing");
  // A known origin boundary is incompatible with stable target identity; no actual origin string is returned.
  const bOrigin = before.metadata?.pageOrigin, aOrigin = after.metadata?.pageOrigin;
  if ((bOrigin !== undefined || aOrigin !== undefined) &&
    (typeof bOrigin !== "string" || typeof aOrigin !== "string" || !bOrigin || bOrigin !== aOrigin)) {
    return unsure("origin_changed_or_unknown");
  }
  const bDocument = before.metadata?.documentIdentity, aDocument = after.metadata?.documentIdentity;
  if ((bDocument !== undefined || aDocument !== undefined) &&
    (typeof bDocument !== "string" || !/^[a-f0-9]{64}$/.test(bDocument) || bDocument !== aDocument)) {
    return unsure("document_changed_or_unknown");
  }
  const b = target(before, expectation.elementId), a = target(after, expectation.elementId);
  if (!b || !a) return unsure("target_missing_or_ambiguous");
  if (!id(b.role) || b.role !== a.role) return unsure("identity_mismatch");
  // Digest binds the outcome to an action, matched scope and specific observations, without raw private labels.
  function result(status: typeof SUCCESS | typeof FAILED, reason: VerificationReason, facts: unknown[]): StructuralVerificationResult {
    const digest = createHash("sha256").update(JSON.stringify([
      "uap-structural-verification-v1", window.actionId, start, end, now,
      before.adapterId, before.environmentId, before.observationId, bTime, after.observationId, aTime,
      expectation.elementId, b!.role, status, reason, facts,
    ])).digest("hex");
    return { status, reason, evidenceRef: "structural:v1:sha256:" + digest };
  }
  if (expectation.kind === "visibility" || expectation.kind === "enabled") {
    const prop = expectation.kind === "visibility" ? "visible" : "enabled";
    const bv = b[prop], av = a[prop];
    if (typeof bv !== "boolean" || typeof av !== "boolean") return unsure("state_unreported");
    if (av !== expectation.expected) return result(FAILED, "postcondition_not_met", [prop, bv, av, expectation.expected]);
    if (bv === expectation.expected) return unsure("already_satisfied");
    return result(SUCCESS, "transition_observed", [prop, bv, av, expectation.expected]);
  }
  if (!rectValid(b.bounds) || !rectValid(a.bounds) || !id(b.frameId) || !id(a.frameId)) return unsure("geometry_unavailable");
  if (b.frameId !== a.frameId) return unsure("frame_changed");
  const bf = findFrame(before, b.frameId), af = findFrame(after, a.frameId);
  if (!bf || !af) return unsure("geometry_unavailable");
  if (JSON.stringify(frameProjection(bf)) !== JSON.stringify(frameProjection(af))) return unsure("frame_changed");
  const distance = Math.hypot(a.bounds.x - b.bounds.x, a.bounds.y - b.bounds.y);
  if (!Number.isFinite(distance)) return unsure("geometry_unavailable");
  const facts = ["position_changed", frameProjection(bf),
    [b.bounds.x, b.bounds.y, b.bounds.width, b.bounds.height],
    [a.bounds.x, a.bounds.y, a.bounds.width, a.bounds.height], expectation.minDistance];
  return distance >= expectation.minDistance ? result(SUCCESS, "transition_observed", facts)
    : result(FAILED, "postcondition_not_met", facts);
}
