/** Explicit, bounded target-level structural projection. No I/O, inference,
 * new observation, private metadata relay, or cross-observation identity claim. */
import { AxisDirection, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "./coordinates.js";
import { EvidenceSource, type EnvironmentObservation } from "./models.js";
import { projectBrowserViewportSize } from "./browser-viewport-verification.js";
import type { ObservationReference } from "./context.js";

export const TARGET_STATE_MAX_DIMENSION = 100_000;
export const TARGET_STATE_MAX_OFFSET = 1e9;
export const TARGET_STATE_MAX_SCALE = 100;
type TargetStateBase = {
  readonly environmentId: string;
  readonly observation: ObservationReference;
  readonly frameId: string;
  readonly width: number;
  readonly height: number;
};
export type StructuralTargetState = TargetStateBase & (
  | { readonly kind: "browser_visual_viewport"; readonly adapterId: "chromium-cdp-browser";
      readonly unit: "css_pixel"; readonly visualScale: number }
  | { readonly kind: "desktop_window"; readonly adapterId: "touchpoint-native-desktop";
      /** Reported backend window units, not independently calibrated physical pixels. */
      readonly unit: "backend_window_unit"; readonly screenOffsetX: number; readonly screenOffsetY: number;
      readonly windowActive: boolean; readonly windowVisible: true }
);

export function targetStateId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 512 &&
    value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value);
}
export const targetStateDimension = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && value <= TARGET_STATE_MAX_DIMENSION;
export const targetStateOffset = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= TARGET_STATE_MAX_OFFSET;
export const targetStateScale = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && value <= TARGET_STATE_MAX_SCALE;

export function targetStateTimestamp(value: unknown): boolean {
  return typeof value === "string" && value.length === 24 && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}
/** Unknown or unsupported target state returns null, never a guessed state.
 * The observation came from the already-authorized owning adapter, not an
 * independently authenticated OS/browser attestation. */
export function projectStructuralTargetState(o: EnvironmentObservation): StructuralTargetState | null {
  if (!o || !targetStateId(o.environmentId) || !targetStateId(o.observationId) || !targetStateTimestamp(o.capturedAt)) return null;
  const common = { environmentId: o.environmentId, observation: {observationId:o.observationId,capturedAt:o.capturedAt} };
  if (o.adapterId === "chromium-cdp-browser") {
    const view = projectBrowserViewportSize(o);
    if (!view || !targetStateId(view.frameId) || !targetStateDimension(view.width) || !targetStateDimension(view.height) ||
        !targetStateScale(view.visualScale)) return null;
    return { ...common, kind:"browser_visual_viewport", adapterId:o.adapterId,
      frameId:view.frameId, width:view.width, height:view.height, unit:view.unit, visualScale:view.visualScale };
  }
  if (o.adapterId !== "touchpoint-native-desktop" || o.metadata?.platform !== "native_desktop" ||
      typeof o.metadata.windowActive !== "boolean" || o.metadata.windowVisible !== true ||
      !Array.isArray(o.evidence) || o.evidence.length > 5_000 ||
      o.evidence.filter(e=>e?.source===EvidenceSource.STRUCTURAL&&e.reference===o.environmentId&&e.capturedAt===o.capturedAt).length!==1 ||
      !Array.isArray(o.frames) || o.frames.length!==1) return null;
  const frame=o.frames[0];
  if (!frame || !targetStateId(frame.frameId) || frame.frameId!=="window:"+o.environmentId || frame.space!==CoordinateSpace.WINDOW ||
      frame.unit!==CoordinateUnit.PIXEL || frame.origin!==CoordinateOrigin.TOP_LEFT ||
      frame.xAxis!==AxisDirection.POSITIVE_RIGHT || frame.yAxis!==AxisDirection.POSITIVE_DOWN || frame.scaleFactor!==1 ||
      !targetStateDimension(frame.width) || !targetStateDimension(frame.height) ||
      !targetStateOffset(frame.screenOffsetX) || !targetStateOffset(frame.screenOffsetY)) return null;
  return { ...common, kind:"desktop_window", adapterId:o.adapterId,
    frameId:frame.frameId, width:frame.width, height:frame.height, unit:"backend_window_unit",
    screenOffsetX:frame.screenOffsetX,screenOffsetY:frame.screenOffsetY,windowActive:o.metadata.windowActive,windowVisible:true };
}
