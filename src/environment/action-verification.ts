/**
 * Local structural postcondition checking; no action execution or authorization.
 * Only a trusted runtime may collect observations and choose the action window.
 */
import { createHash } from "node:crypto";
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit, type CoordinateFrame, type Rect } from "./coordinates.js";
import { EvidenceSource, EnvironmentActionStatus, type ElementSnapshot, type EnvironmentObservation, type WorldGeometry3D } from "./models.js";

export type StructuralExpectation =
  | { readonly kind: "visibility"; readonly elementId: string; readonly expected: boolean }
  | { readonly kind: "enabled"; readonly elementId: string; readonly expected: boolean }
  | { readonly kind: "browser_checked"; readonly elementId: string; readonly expected: boolean }
  | { readonly kind: "position_changed"; readonly elementId: string; readonly minDistance: number }
  | { readonly kind: "world_position_changed"; readonly elementId: string; readonly minDistance: number }
  | { readonly kind: "world_position_changed_2d"; readonly elementId: string; readonly minDistance: number }
  | { readonly kind: "application_visibility"; readonly elementId: string; readonly expected: boolean }
  | { readonly kind: "application_enabled"; readonly elementId: string; readonly expected: boolean }
  | { readonly kind: "application_position_changed"; readonly elementId: string; readonly minDistance: number };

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
  | "geometry_unavailable" | "frame_changed" | "world_changed_or_unknown" | "world_bounds_changed" | "local_bounds_changed";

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

/** Structural world geometry is an explicitly reported 3D AABB, not camera coordinates. */
export function validWorldGeometry(value: WorldGeometry3D | null | undefined): value is WorldGeometry3D {
  if (!value || !id(value.frameId) || value.basis !== "right_handed_y_up" || value.unit !== "world" || !value.bounds) return false;
  const {x,y,z,width,height,depth}=value.bounds;
  return [x,y,z,width,height,depth].every(n=>typeof n==="number"&&Number.isFinite(n)&&Math.abs(n)<=1e9) &&
    width>=0 && height>=0 && depth>=0;
}
export function validWorldIdentity(value:unknown): value is string {
  return typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
}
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
function evidenceAt(o: EnvironmentObservation, captured: number, source = EvidenceSource.STRUCTURAL): boolean {
  return Array.isArray(o.evidence) && o.evidence.length <= MAX_ITEMS && o.evidence.some(e =>
    e?.source === source && dateMs(e.capturedAt) === captured
  );
}
/** The explicit host-owned game adapter reports API state, not independent
 * proof. Require its bounded dimensional contract and a fresh tick in paired checks. */
export function worldApiEvidenceAt(o:EnvironmentObservation,captured:number,dimension:"2d"|"3d"="3d"):boolean {
  return o.adapterId==="game-state-"+dimension && o.metadata?.gameDimension===dimension &&
    validWorldIdentity(o.metadata.worldIdentity) && validMs(o.metadata.gameTick) &&
    evidenceAt(o,captured,EvidenceSource.API);
}
/** Explicit host application API reference; not a signature or OS proof. */
export function applicationApiReferenceAt(o: EnvironmentObservation, captured: number): string | null {
  if (!validWorldIdentity(o.metadata?.documentIdentity) || !Array.isArray(o.evidence) || o.evidence.length > MAX_ITEMS) return null;
  const matches = o.evidence.filter(e=>e?.source===EvidenceSource.API && dateMs(e.capturedAt)===captured &&
    typeof e.reference==="string" && /^app-sample:[a-f0-9]{64}$/.test(e.reference));
  return matches.length===1 ? matches[0].reference! : null;
}
export function applicationIdentityMatches(o: EnvironmentObservation, e: ElementSnapshot): boolean {
  return /^app:[a-f0-9]{64}$/.test(e.elementId) &&
    validWorldIdentity(o.metadata?.documentIdentity) && e.worldGeometry3D == null;
}
export function applicationFrameMatches(o: EnvironmentObservation, frame: CoordinateFrame): boolean {
  return frameValid(frame) && frame.space===CoordinateSpace.APPLICATION &&
    frame.frameId==="app-frame:"+o.metadata?.documentIdentity &&
    frame.screenOffsetX===null && frame.screenOffsetY===null;
}
/** Only an explicitly reported Chromium AX checkable state, not a guessed
 * default, arbitrary custom attribute, DOM text or private form value. A
 * host-provided snapshot is a report, not independently authenticated proof. */
export function browserCheckedState(o: EnvironmentObservation, e: ElementSnapshot): boolean | "mixed" | null {
  if (o.adapterId !== "chromium-cdp-browser" || o.metadata?.source !== "chrome-devtools-protocol" ||
      !validWorldIdentity(o.metadata.documentIdentity) || !/^cdp:[a-f0-9]{64}$/.test(e.elementId) ||
      e.worldGeometry3D != null || !["checkbox", "switch", "radio", "menuitemcheckbox", "menuitemradio"].includes(e.role)) return null;
  const origin = o.metadata.pageOrigin;
  if (typeof origin !== "string" || origin.length > 2048) return null;
  try {
    const parsed = new URL(origin);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin) return null;
  } catch { return null; }
  const captured = dateMs(o.capturedAt);
  if (!validMs(captured) || !Array.isArray(o.evidence) || o.evidence.length > MAX_ITEMS ||
      !o.evidence.some(item => item?.source === EvidenceSource.STRUCTURAL &&
        item.reference === o.environmentId && dateMs(item.capturedAt) === captured)) return null;
  if (!e.attributes || typeof e.attributes !== "object" || Array.isArray(e.attributes) ||
      !Object.hasOwn(e.attributes, "checked")) return null;
  const value = e.attributes.checked;
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "mixed" && (e.role === "checkbox" || e.role === "menuitemcheckbox")) return "mixed";
  return null;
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

/** Only the explicit 2D game SDK's world frame, never a viewport or screen. */
export function worldGeometry2D(o:EnvironmentObservation, e:ElementSnapshot): {frame:CoordinateFrame;bounds:Rect}|undefined {
  const bounds=e.bounds;
  if (!bounds || !id(e.frameId) || e.worldGeometry3D != null ||
      ![bounds.x,bounds.y,bounds.width,bounds.height].every(n=>typeof n==="number"&&Number.isFinite(n)&&Math.abs(n)<=1e9) ||
      bounds.width<0 || bounds.height<0 || !Array.isArray(o.frames) || o.frames.length>MAX_ITEMS) return undefined;
  const frames=o.frames.filter(f=>f?.frameId===e.frameId);
  if(frames.length!==1)return undefined;
  const frame=frames[0];
  if(frame.space!==CoordinateSpace.GAME_WORLD || frame.unit!==CoordinateUnit.WORLD ||
      frame.origin!==CoordinateOrigin.TOP_LEFT || frame.xAxis!==AxisDirection.POSITIVE_RIGHT ||
      frame.yAxis!==AxisDirection.POSITIVE_DOWN || frame.scaleFactor!==1 ||
      frame.screenOffsetX!==null || frame.screenOffsetY!==null ||
      ![frame.width,frame.height].every(n=>typeof n==="number"&&finitePositive(n)&&n<=1e9))return undefined;
  return {frame,bounds};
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
    (expectation.kind !== "visibility" && expectation.kind !== "enabled" && expectation.kind !== "browser_checked" && expectation.kind !== "position_changed" && expectation.kind !== "world_position_changed" && expectation.kind !== "world_position_changed_2d" && expectation.kind !== "application_visibility" && expectation.kind !== "application_enabled" && expectation.kind !== "application_position_changed") ||
    ((expectation.kind === "position_changed" || expectation.kind === "world_position_changed" || expectation.kind === "world_position_changed_2d" || expectation.kind === "application_position_changed") ? !finitePositive(expectation.minDistance) : typeof expectation.expected !== "boolean")) {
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
  const structuralPair=evidenceAt(before,bTime)&&evidenceAt(after,aTime);
  const world2D=expectation.kind==="world_position_changed_2d";
  const dimension=world2D?"2d":"3d";
  const worldApiPair=(world2D||expectation.kind==="world_position_changed")&&worldApiEvidenceAt(before,bTime,dimension)&&worldApiEvidenceAt(after,aTime,dimension);
  const appCondition=expectation.kind==="application_visibility"||expectation.kind==="application_enabled"||expectation.kind==="application_position_changed";
  const beforeApp=appCondition?applicationApiReferenceAt(before,bTime):null;
  const afterApp=appCondition?applicationApiReferenceAt(after,aTime):null;
  if (appCondition ? (!beforeApp||!afterApp) : ((world2D&&!worldApiPair)||(!structuralPair&&!worldApiPair))) return unsure("structural_evidence_missing");
  if (appCondition && beforeApp===afterApp) return unsure("stale_or_unordered_observation");
  if (worldApiPair && (after.metadata.gameTick as number)<=(before.metadata.gameTick as number)) return unsure("stale_or_unordered_observation");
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
  const bWorld=before.metadata?.worldIdentity, aWorld=after.metadata?.worldIdentity;
  if ((world2D || expectation.kind==="world_position_changed" || bWorld!==undefined || aWorld!==undefined) &&
      (!validWorldIdentity(bWorld) || bWorld!==aWorld)) return unsure("world_changed_or_unknown");
  const b = target(before, expectation.elementId), a = target(after, expectation.elementId);
  if (!b || !a) return unsure("target_missing_or_ambiguous");
  if (!id(b.role) || b.role !== a.role ||
      (appCondition&&(!applicationIdentityMatches(before,b)||!applicationIdentityMatches(after,a)))) return unsure("identity_mismatch");
  // Digest binds the outcome to an action, matched scope and specific observations, without raw private labels.
  function result(status: typeof SUCCESS | typeof FAILED, reason: VerificationReason, facts: unknown[]): StructuralVerificationResult {
    const digest = createHash("sha256").update(JSON.stringify([
      "uap-structural-verification-v1", window.actionId, start, end, now,
      before.adapterId, before.environmentId, before.observationId, bTime, after.observationId, aTime,
      expectation.elementId, b!.role, status, reason, facts,
    ])).digest("hex");
    return { status, reason, evidenceRef: "structural:v1:sha256:" + digest };
  }
  if (expectation.kind === "browser_checked") {
    const bv = browserCheckedState(before, b), av = browserCheckedState(after, a);
    if (bv === null || av === null) return unsure("state_unreported");
    const facts = [expectation.kind, bDocument, bv, av, expectation.expected];
    if (av !== expectation.expected) return result(FAILED, "postcondition_not_met", facts);
    if (bv === expectation.expected) return unsure("already_satisfied");
    return result(SUCCESS, "transition_observed", facts);
  }
  if (expectation.kind === "visibility" || expectation.kind === "enabled" ||
      expectation.kind === "application_visibility" || expectation.kind === "application_enabled") {
    const prop = expectation.kind === "visibility" || expectation.kind === "application_visibility" ? "visible" : "enabled";
    const bv = b[prop], av = a[prop];
    if (typeof bv !== "boolean" || typeof av !== "boolean") return unsure("state_unreported");
    if (av !== expectation.expected) return result(FAILED, "postcondition_not_met", appCondition?[expectation.kind,prop,bv,av,expectation.expected,beforeApp,afterApp]:[prop,bv,av,expectation.expected]);
    if (bv === expectation.expected) return unsure("already_satisfied");
    return result(SUCCESS, "transition_observed", appCondition?[expectation.kind,prop,bv,av,expectation.expected,beforeApp,afterApp]:[prop,bv,av,expectation.expected]);
  }
  if (expectation.kind === "world_position_changed_2d") {
    const bg=worldGeometry2D(before,b),ag=worldGeometry2D(after,a);
    if(!bg||!ag)return unsure("geometry_unavailable");
    if(JSON.stringify(frameProjection(bg.frame))!==JSON.stringify(frameProjection(ag.frame)))return unsure("frame_changed");
    const bb=bg.bounds,ab=ag.bounds;
    if(bb.width!==ab.width||bb.height!==ab.height)return unsure("world_bounds_changed");
    const distance=Math.hypot(ab.x-bb.x,ab.y-bb.y);
    if(!Number.isFinite(distance))return unsure("geometry_unavailable");
    const facts=["world_position_changed_2d",bWorld,frameProjection(bg.frame),
      ["host_game_api",before.metadata.gameTick,after.metadata.gameTick],
      [bb.x,bb.y,bb.width,bb.height],[ab.x,ab.y,ab.width,ab.height],expectation.minDistance];
    return distance>=expectation.minDistance ? result(SUCCESS,"transition_observed",facts) : result(FAILED,"postcondition_not_met",facts);
  }
  if (expectation.kind === "world_position_changed") {
    const bg=b.worldGeometry3D, ag=a.worldGeometry3D;
    if (!validWorldGeometry(bg)||!validWorldGeometry(ag)) return unsure("geometry_unavailable");
    if (bg.frameId!==ag.frameId) return unsure("frame_changed");
    const bb=bg.bounds,ab=ag.bounds;
    if(bb.width!==ab.width||bb.height!==ab.height||bb.depth!==ab.depth) return unsure("world_bounds_changed");
    const distance=Math.hypot(ab.x-bb.x,ab.y-bb.y,ab.z-bb.z);
    if(!Number.isFinite(distance))return unsure("geometry_unavailable");
    const facts=["world_position_changed",bWorld,bg.frameId,bg.basis,bg.unit, worldApiPair ? ["host_game_api",before.metadata.gameTick,after.metadata.gameTick] : ["structural"],
      [bb.x,bb.y,bb.z,bb.width,bb.height,bb.depth],[ab.x,ab.y,ab.z,ab.width,ab.height,ab.depth],expectation.minDistance];
    return distance>=expectation.minDistance ? result(SUCCESS,"transition_observed",facts) : result(FAILED,"postcondition_not_met",facts);
  }
  if (b.worldGeometry3D != null || a.worldGeometry3D != null ||
      !rectValid(b.bounds) || !rectValid(a.bounds) || !id(b.frameId) || !id(a.frameId)) {
    return unsure("geometry_unavailable");
  }
  if (b.frameId !== a.frameId) return unsure("frame_changed");
  const bf = findFrame(before, b.frameId), af = findFrame(after, a.frameId);
  if (!bf || !af || (appCondition&&(!applicationFrameMatches(before,bf)||!applicationFrameMatches(after,af)))) return unsure("geometry_unavailable");
  if (JSON.stringify(frameProjection(bf)) !== JSON.stringify(frameProjection(af))) return unsure("frame_changed");
  if (b.bounds.width !== a.bounds.width || b.bounds.height !== a.bounds.height) {
    return unsure("local_bounds_changed");
  }
  const distance = Math.hypot(a.bounds.x - b.bounds.x, a.bounds.y - b.bounds.y);
  if (!Number.isFinite(distance)) return unsure("geometry_unavailable");
  const facts = [expectation.kind, ...(appCondition?[beforeApp,afterApp]:[]), frameProjection(bf),
    [b.bounds.x, b.bounds.y, b.bounds.width, b.bounds.height],
    [a.bounds.x, a.bounds.y, a.bounds.width, a.bounds.height], expectation.minDistance];
  return distance >= expectation.minDistance ? result(SUCCESS, "transition_observed", facts)
    : result(FAILED, "postcondition_not_met", facts);
}
