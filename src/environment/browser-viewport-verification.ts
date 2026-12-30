/** Pure trusted-host Chromium viewport readback, without an action executor.
 * A CSS viewport change is not proof of physical screen/window resizing. */
import { createHash } from "node:crypto";
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "./coordinates.js";
import { EnvironmentActionStatus, EvidenceSource, type EnvironmentObservation } from "./models.js";
import type { ActionVerificationWindow, StructuralVerificationResult, VerificationReason } from "./action-verification.js";

const MAX_WINDOW_MS = 60_000;
const MAX_DIMENSION = 100_000;
const MAX_EVIDENCE = 5_000;
const MAX_SCALE = 100;
export interface BrowserViewportSizeExpectation {
  /** Exact expected visual viewport dimensions in CSS pixels, not physical pixels. */
  readonly width: number;
  readonly height: number;
}
export interface BrowserViewportSize extends BrowserViewportSizeExpectation {
  readonly frameId: string;
  readonly unit: "css_pixel";
  readonly sampleKind: "visual";
  /** CDP visual viewport scale, not device pixel ratio or browser zoom factor. */
  readonly visualScale: number;
  readonly observationId: string;
  readonly capturedAt: string;
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 512 &&
    value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value);
}
function positive(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
}
function integerTime(value:unknown):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
}
function sampleTime(value: unknown): number {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const t = Date.parse(value);
  return integerTime(t) && new Date(t).toISOString() === value ? t : NaN;
}
function origin(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === value;
  } catch { return false; }
}
function document(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
function trustedSample(o: EnvironmentObservation): boolean {
  if (o.adapterId !== "chromium-cdp-browser" || o.metadata?.source !== "chrome-devtools-protocol" ||
      o.metadata.viewportUnits !== "css_pixels" || !id(o.environmentId) || !id(o.observationId) ||
      !Number.isFinite(sampleTime(o.capturedAt)) || !Array.isArray(o.evidence) || o.evidence.length > MAX_EVIDENCE) return false;
  return o.evidence.filter(e => e?.source === EvidenceSource.STRUCTURAL &&
    e.reference === o.environmentId && sampleTime(e.capturedAt) === sampleTime(o.capturedAt)).length === 1;
}

/** No I/O and no raw metadata relay. The fallback CSS layout viewport is
 * intentionally not treated as the visual viewport (scale is unreported). */
export function projectBrowserViewportSize(o: EnvironmentObservation): BrowserViewportSize | null {
  if (!o || !trustedSample(o) || !origin(o.metadata.pageOrigin) || !document(o.metadata.documentIdentity) ||
      o.metadata.viewportSampleKind !== "cssVisualViewport" || !positive(o.metadata.viewportScale, MAX_SCALE) ||
      !Array.isArray(o.frames) || o.frames.length !== 1) return null;
  const frame=o.frames[0];
  if (!frame || frame.frameId !== "viewport:"+o.environmentId || frame.space !== CoordinateSpace.VIEWPORT ||
      frame.unit !== CoordinateUnit.PIXEL || frame.origin !== CoordinateOrigin.TOP_LEFT ||
      frame.xAxis !== AxisDirection.POSITIVE_RIGHT || frame.yAxis !== AxisDirection.POSITIVE_DOWN ||
      frame.scaleFactor !== 1 || frame.screenOffsetX !== null || frame.screenOffsetY !== null ||
      !positive(frame.width, MAX_DIMENSION) || !positive(frame.height, MAX_DIMENSION)) return null;
  return {frameId:frame.frameId,width:frame.width,height:frame.height,unit:"css_pixel",sampleKind:"visual",
    visualScale:o.metadata.viewportScale,observationId:o.observationId,capturedAt:o.capturedAt};
}
function unsure(reason: VerificationReason): StructuralVerificationResult {
  return {status:EnvironmentActionStatus.UNVERIFIED, reason, evidenceRef:null};
}

/** The trusted caller supplies its own bounded action window and fresh before
 * and after observations. Does not reserve, dispatch, persist, or authorize an
 * action, and cannot attest whether a physical resize or causation occurred. */
export function verifyBrowserViewportSize(before: EnvironmentObservation, after: EnvironmentObservation,
  expectation: BrowserViewportSizeExpectation, window: ActionVerificationWindow): StructuralVerificationResult {
  if (!before || !after || !expectation || !window || !id(window.actionId) ||
      !positive(expectation.width,MAX_DIMENSION) || !positive(expectation.height,MAX_DIMENSION) ||
      !id(before.observationId) || !id(after.observationId) || !id(before.environmentId) || !id(after.environmentId)) return unsure("invalid_input");
  const {startedAtMs:start,completedAtMs:end,verifiedAtMs:now}=window;
  if (!integerTime(start)||!integerTime(end)||!integerTime(now)||start>end||end>now||
      end-start>MAX_WINDOW_MS||now-end>MAX_WINDOW_MS) return unsure("invalid_time_window");
  if (before.adapterId!==after.adapterId || before.environmentId!==after.environmentId) return unsure("scope_mismatch");
  const bTime=sampleTime(before.capturedAt),aTime=sampleTime(after.capturedAt);
  if (!integerTime(bTime)||!integerTime(aTime)||bTime>=start||aTime<=end||aTime>now||
      start-bTime>MAX_WINDOW_MS||now-aTime>MAX_WINDOW_MS||before.observationId===after.observationId) {
    return unsure("stale_or_unordered_observation");
  }
  if (!trustedSample(before)||!trustedSample(after)) return unsure("structural_evidence_missing");
  const bOrigin=before.metadata.pageOrigin, aOrigin=after.metadata.pageOrigin;
  if (!origin(bOrigin)||bOrigin!==aOrigin) return unsure("origin_changed_or_unknown");
  const bDoc=before.metadata.documentIdentity,aDoc=after.metadata.documentIdentity;
  if (!document(bDoc)||bDoc!==aDoc) return unsure("document_changed_or_unknown");
  const b=projectBrowserViewportSize(before),a=projectBrowserViewportSize(after);
  if (!b||!a) return unsure("geometry_unavailable");
  if (b.visualScale!==a.visualScale || b.frameId!==a.frameId) return unsure("frame_changed");
  const meets=(v:BrowserViewportSize)=>v.width===expectation.width&&v.height===expectation.height;
  if (meets(a)&&meets(b)) return unsure("already_satisfied");
  const status=meets(a)?EnvironmentActionStatus.SUCCEEDED:EnvironmentActionStatus.FAILED;
  const reason=meets(a)?"transition_observed":"postcondition_not_met";
  const digest=createHash("sha256").update(JSON.stringify([
    "uap-browser-visual-viewport-size-v1",window.actionId,start,end,now,
    before.adapterId,before.environmentId,bOrigin,bDoc,b.frameId,b.visualScale,
    b.observationId,bTime,b.width,b.height,a.observationId,aTime,a.width,a.height,
    expectation.width,expectation.height,status,reason
  ])).digest("hex");
  return {status,reason,evidenceRef:"structural:v1:sha256:"+digest};
}
