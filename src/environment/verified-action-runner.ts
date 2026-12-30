/** Host-only orchestration. No browser/native executor or HTTP routes. */
import { createHash } from "node:crypto";
import { ActionStatus, type ActionPolicy, type ActionRecord, type BeginActionInput } from "../platform/security.js";
import { PlatformError, ValidationError } from "../platform/models.js";
import { EnvironmentActionStatus, EvidenceSource, type EnvironmentObservation, type ObservationRequest } from "./models.js";
import { verifyStructuralAction, validWorldGeometry, validWorldIdentity, worldApiEvidenceAt, worldGeometry2D, applicationApiReferenceAt, applicationIdentityMatches, applicationFrameMatches, browserCheckedState, type StructuralExpectation } from "./action-verification.js";

import { gameDestinationPrecondition, validGameWorldDestinationExpectation, verifyGameWorldDestination, type GameWorldDestinationExpectation } from "./game-destination-verification.js";
import { projectStructuralGameState } from "./context-game-state.js";

export type HostStructuralExpectation = StructuralExpectation | ({readonly kind:"game_world_destination"} & GameWorldDestinationExpectation);

export const STRUCTURAL_ACTION_RESOURCE_TYPE = "structural_action";
const MAX_TIMEOUT_MS = 30_000;

/** Trusted host selects the executor; these are deliberately not network DTOs. */
export interface HostStructuralTarget {
  readonly adapterId: string;
  readonly environmentId: string;
  readonly expectation: HostStructuralExpectation;
  /** A host-defined, specifically permissioned operation identifier. */
  readonly operation: string;
}
export interface HostStructuralAdapter {
  readonly adapterId: string;
  observe(request: ObservationRequest, signal: AbortSignal): Promise<EnvironmentObservation>;
  dispatch(target: HostStructuralTarget, signal: AbortSignal): Promise<void>;
}
export type HostStructuralActionInput = Omit<BeginActionInput, "resourceType" | "resourceId" | "operation"> &
  HostStructuralTarget & { readonly signal?: AbortSignal; readonly timeoutMs?: number };

export interface HostStructuralActionResult {
  readonly action: ActionRecord;
  readonly replayed: boolean;
  /** Dispatch was attempted, not a claim that the side effect occurred. */
  readonly dispatchAttempted: boolean;
}

function validId(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value;
}
function normalizeTarget(target: HostStructuralTarget): Readonly<HostStructuralTarget> {
  const e = target.expectation;
  if (!validId(target.adapterId, 512) || !validId(target.environmentId, 512) ||
    !validId(target.operation, 128) || !/^[a-z][a-z0-9_.:-]*$/.test(target.operation) ||
    !e || !validId(e.elementId, 512)) throw new ValidationError("Invalid structural action target.");
  let expectation: HostStructuralExpectation;
  if(e.kind==="game_world_destination"){
    const {kind,...destination}=e;
    if(!validGameWorldDestinationExpectation(destination)||
       target.adapterId!==(destination.dimension==="2d"?"game-state-2d":"game-state-3d"))
      throw new ValidationError("Invalid game destination expectation.");
    expectation={kind,...destination};
  } else if ((e.kind === "visibility" || e.kind === "enabled" || e.kind === "browser_checked" || e.kind === "application_visibility" || e.kind === "application_enabled") && typeof e.expected === "boolean") {
    if (e.kind === "browser_checked" && target.adapterId !== "chromium-cdp-browser") throw new ValidationError("Browser checked state requires Chromium observation.");
    expectation = { kind: e.kind, elementId: e.elementId, expected: e.expected };
  } else if ((e.kind === "position_changed" || e.kind === "world_position_changed" || e.kind === "world_position_changed_2d" || e.kind === "application_position_changed") && Number.isFinite(e.minDistance) && e.minDistance > 0) {
    expectation = { kind: e.kind, elementId: e.elementId, minDistance: e.minDistance };
  } else throw new ValidationError("Invalid structural expectation.");
  return Object.freeze({ adapterId: target.adapterId, environmentId: target.environmentId,
    operation: target.operation, expectation: Object.freeze(expectation) });
}

/** Stable exact grant resource, bound to adapter/environment/element and expected transition. */
export function structuralActionResourceId(target: HostStructuralTarget): string {
  const t = normalizeTarget(target);
  const e = t.expectation;
  if(e.kind==="game_world_destination"){
    return "structural:v1:"+createHash("sha256").update(JSON.stringify([
      t.adapterId,t.environmentId,e.elementId,e.kind,e.dimension,e.anchor,e.x,e.y,
      e.dimension==="3d"?e.z:null,e.tolerance,
    ])).digest("hex");
  }
  return "structural:v1:" + createHash("sha256").update(JSON.stringify([
    t.adapterId, t.environmentId, e.elementId, e.kind,
    "minDistance" in e ? e.minDistance : e.expected,
  ])).digest("hex");
}

class HostAbort extends Error {}
function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new HostAbort();
}
async function bounded<T>(signal: AbortSignal, begin: () => Promise<T>): Promise<T> {
  checkAbort(signal);
  // Register before invoking trusted host code; race and detach even when host ignores cancellation.
  let onAbort!: () => void;
  const abort = new Promise<never>((_, reject) => {
    onAbort = () => reject(new HostAbort());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    checkAbort(signal);
    return await Promise.race([abort, new Promise<T>((resolve) => resolve(begin()))]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Copy only fields the verifier needs; host adapters may recycle mutable objects. */
function captureProjection(o: EnvironmentObservation, expectation: HostStructuralExpectation): EnvironmentObservation {
  if (!o || !Array.isArray(o.elements) || o.elements.length > 5000 ||
    !Array.isArray(o.frames) || o.frames.length > 5000 ||
    !Array.isArray(o.evidence) || o.evidence.length > 5000) throw new ValidationError("Invalid structural snapshot.");
  // Validate the complete trusted game sample before trimming it. Otherwise
  // a duplicate or mixed frame in an unselected entity could disappear.
  if(expectation.kind==="game_world_destination"&&!projectStructuralGameState(o))
    throw new ValidationError("Invalid destination game observation.");
  if(o.adapterId==="game-state-2d"&&o.elements.some(e=>e.worldGeometry3D!=null))throw new ValidationError("Mixed game geometry is not supported.");
  // Check the selected local-position target before projecting. An invalid
  // world geometry would otherwise be erased by the bounded projection and
  // a mixed observation could authorize dispatch despite being unverifiable.
  if((expectation.kind==="position_changed"||expectation.kind==="application_position_changed")&&o.elements.some(e=>
    e.elementId===expectation.elementId&&e.worldGeometry3D!=null)) {
    throw new ValidationError("Mixed world and local movement evidence is not supported.");
  }
  // The verifier compares exactly one selected element and its frame. Keep
  // every matching duplicate so ambiguity still fails closed, but do not
  // read/copy unrelated elements' bounds or unrelated frame geometry.
  const selected = o.elements.filter(e => e?.elementId === expectation.elementId);
  const frameIds = new Set(selected.map(e=>e.frameId).filter(id=>typeof id==="string"));
  const captured=Date.parse(o.capturedAt);
  return {
    observationId: o.observationId, adapterId: o.adapterId,
    environmentId: o.environmentId, capturedAt: o.capturedAt,
    frames: o.frames.filter(f=>f && frameIds.has(f.frameId)).map(f => ({ frameId: f.frameId, space: f.space, width: f.width, height: f.height,
      unit: f.unit, origin: f.origin, xAxis: f.xAxis, yAxis: f.yAxis, scaleFactor: f.scaleFactor,
      screenOffsetX: f.screenOffsetX, screenOffsetY: f.screenOffsetY }) as typeof f),
    elements: selected.map(e => {
      const checked = expectation.kind === "browser_checked" ? browserCheckedState(o, e) : null;
      return { elementId: e.elementId, role: e.role,
      bounds: e.bounds ? { x: e.bounds.x, y: e.bounds.y, width: e.bounds.width, height: e.bounds.height } : null,
      worldGeometry3D: validWorldGeometry(e.worldGeometry3D) ? {
        frameId:e.worldGeometry3D.frameId,basis:e.worldGeometry3D.basis,unit:e.worldGeometry3D.unit,
        bounds:{x:e.worldGeometry3D.bounds.x,y:e.worldGeometry3D.bounds.y,z:e.worldGeometry3D.bounds.z,
          width:e.worldGeometry3D.bounds.width,height:e.worldGeometry3D.bounds.height,depth:e.worldGeometry3D.bounds.depth},
      } : null,
      frameId: e.frameId, visible: e.visible, enabled: e.enabled,
      ...(checked !== null ? { attributes: { checked: String(checked) } } : {}) };
    }),
    evidence: o.evidence.filter(e=>e && (e.source===EvidenceSource.STRUCTURAL || e.source===EvidenceSource.API) &&
      Date.parse(e.capturedAt)===captured).map(e => ({ source: e.source, capturedAt: e.capturedAt, description: "",
      ...(typeof e.reference==="string"&&(/^app-sample:[a-f0-9]{64}$/.test(e.reference)||
        (expectation.kind==="browser_checked"&&e.source===EvidenceSource.STRUCTURAL&&e.reference===o.environmentId)||
        (expectation.kind==="game_world_destination"&&e.source===EvidenceSource.API&&/^game-sample:[a-f0-9]{64}$/.test(e.reference)))?{reference:e.reference}:{}) })),
    events: [], metadata: { ...(expectation.kind==="browser_checked"?{source:o.metadata?.source}:{}), pageOrigin: o.metadata?.pageOrigin, documentIdentity: o.metadata?.documentIdentity, worldIdentity: o.metadata?.worldIdentity, gameDimension: o.metadata?.gameDimension, gameTick: o.metadata?.gameTick,
      ...(expectation.kind==="game_world_destination"?{sourceIdentity:o.metadata?.sourceIdentity,
        sourceRevision:o.metadata?.sourceRevision,sourceRevisionSemantics:o.metadata?.sourceRevisionSemantics,
        gamePaused:o.metadata?.gamePaused,elementsTruncated:o.metadata?.elementsTruncated,
        screenProjectionAvailable:o.metadata?.screenProjectionAvailable,sourceGameUnit:o.metadata?.sourceGameUnit}:{}) },
  };
}

type BeforeState = "ready" | "already_satisfied" | "invalid";
function validateBefore(observation: EnvironmentObservation, target: HostStructuralTarget, now: number): BeforeState {
  if (!observation || observation.adapterId !== target.adapterId || observation.environmentId !== target.environmentId ||
    !validId(observation.observationId, 512) || !Array.isArray(observation.elements) || observation.elements.length > 5000 ||
    !Array.isArray(observation.evidence) || observation.evidence.length > 5000) return "invalid";
  const captured = Date.parse(observation.capturedAt);
  if(target.expectation.kind==="game_world_destination"){
    if(!Number.isFinite(captured)||captured>now||now-captured>60_000)return "invalid";
    const {kind,...destination}=target.expectation;
    return gameDestinationPrecondition(observation,destination);
  }
  const world2D=target.expectation.kind==="world_position_changed_2d";
  const appCondition=target.expectation.kind==="application_visibility"||target.expectation.kind==="application_enabled"||target.expectation.kind==="application_position_changed";
  if (!Number.isFinite(captured) || captured > now || now - captured > 60_000 ||
    (appCondition ? !applicationApiReferenceAt(observation,captured) :
      world2D ? !worldApiEvidenceAt(observation,captured,"2d") :
      (!observation.evidence.some(e => e?.source === EvidenceSource.STRUCTURAL && Date.parse(e.capturedAt) === captured) &&
      !(target.expectation.kind==="world_position_changed"&&worldApiEvidenceAt(observation,captured))))) return "invalid";
  const matches = observation.elements.filter(e => e?.elementId === target.expectation.elementId);
  if (matches.length !== 1 || !validId(matches[0].role, 512)) return "invalid";
  const e = matches[0];
  if(appCondition&&!applicationIdentityMatches(observation,e))return "invalid";
  if (target.expectation.kind === "world_position_changed_2d") {
    return validWorldIdentity(observation.metadata?.worldIdentity) && worldGeometry2D(observation,e) ? "ready" : "invalid";
  }
  if (target.expectation.kind === "world_position_changed") {
    return validWorldIdentity(observation.metadata?.worldIdentity) && validWorldGeometry(e.worldGeometry3D) ? "ready" : "invalid";
  }
  if (target.expectation.kind === "browser_checked") {
    const v = browserCheckedState(observation, e);
    if (v === null) return "invalid";
    return v === target.expectation.expected ? "already_satisfied" : "ready";
  }
  if (target.expectation.kind !== "position_changed" && target.expectation.kind !== "application_position_changed") {
    const v = target.expectation.kind === "visibility" || target.expectation.kind === "application_visibility" ? e.visible : e.enabled;
    if (typeof v !== "boolean") return "invalid";
    return v === target.expectation.expected ? "already_satisfied" : "ready";
  }
  const rect = e.bounds;
  if (!rect || ![rect.x, rect.y, rect.width, rect.height, rect.x + rect.width, rect.y + rect.height].every(Number.isFinite) ||
    rect.width <= 0 || rect.height <= 0 || !e.frameId || !Array.isArray(observation.frames) || observation.frames.length > 5000) return "invalid";
  const frames = observation.frames.filter(f => f?.frameId === e.frameId);
  if (frames.length !== 1) return "invalid";
  const f = frames[0];
  if(appCondition&&!applicationFrameMatches(observation,f))return "invalid";
  if (!["screen", "window", "viewport", "document", "application"].includes(f.space) ||
    !["pixel", "dip"].includes(f.unit) || !["center", "top_left"].includes(f.origin) ||
    !["positive_left", "positive_right"].includes(f.xAxis) || !["positive_up", "positive_down"].includes(f.yAxis) ||
    ![f.width, f.height, f.scaleFactor].every(v => Number.isFinite(v) && v > 0) ||
    !((f.screenOffsetX === null && f.screenOffsetY === null) ||
      (Number.isFinite(f.screenOffsetX) && Number.isFinite(f.screenOffsetY)))) return "invalid";
  return "ready";
}

/**
 * Reserve (and respect denied/duplicate actions), capture precondition, recheck
 * permission, dispatch once through injected host, recheck before fresh after
 * capture, then verify. Unknown outcomes after dispatch remain UNVERIFIED.
 * Persistence failures propagate: never claim a terminal state not recorded.
 */
export async function runVerifiedStructuralAction(
  policy: ActionPolicy, adapter: HostStructuralAdapter, input: HostStructuralActionInput,
): Promise<HostStructuralActionResult> {
  const target = normalizeTarget(input);
  if (adapter.adapterId !== target.adapterId) throw new ValidationError("Structural adapter does not match target.");
  const timeoutMs = input.timeoutMs ?? 10_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) throw new ValidationError("Invalid action timeout.");
  // Bind snapshots and authorization to the immutable normalized request.
  const params: BeginActionInput = {
    roomId: input.roomId, actorUserId: input.actorUserId,
    principalType: input.principalType, principalId: input.principalId,
    resourceType: STRUCTURAL_ACTION_RESOURCE_TYPE, resourceId: structuralActionResourceId(target),
    operation: target.operation, idempotencyKey: input.idempotencyKey,
  };
  const { action, created } = policy.beginActionOnce(params);
  if (!created || action.status !== ActionStatus.RUNNING) return { action, replayed: !created, dispatchAttempted: false };

  const controller = new AbortController();
  const signal = controller.signal;
  const externalSignal = input.signal;
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onAbort, { once: true });
  if (externalSignal?.aborted) onAbort();
  const deadline = performance.now() + timeoutMs;
  const timer = setTimeout(onAbort, timeoutMs);
  const ensureActive = () => {
    if (performance.now() >= deadline) controller.abort();
    checkAbort(signal);
  };
  let dispatchAttempted = false;
  let status: ActionStatus = ActionStatus.FAILED;
  let errorCode: string | null = "structural_observation_failed";
  let evidenceRef: string | null = null;
  const request: ObservationRequest = Object.freeze({
    environmentId: target.environmentId, requestedBy: action.requestedByUserId,
    includeLabels: false, includePageTitle: false, includeVisualEvidence: false,
    ...(target.expectation.kind === "position_changed" ? { geometryTargetIds: Object.freeze([target.expectation.elementId]) } :
      target.expectation.kind === "browser_checked" ? { geometryTargetIds: Object.freeze([]) } : {}),
  });
  try {
    ensureActive();
    // Capture continuity from reservation through both asynchronous reads.
    const fence=policy.capturePermissionFence(params);
    const stillAuthorized=():boolean=>{
      try {
        return policy.authorizeAction(params).allowed && policy.capturePermissionFence(params)===fence;
      } catch(error) {
        if(error instanceof PlatformError&&[403,404,409].includes(error.statusCode))return false;
        throw error;
      }
    };
    const before = captureProjection(await bounded(signal, () => adapter.observe(request, signal)), target.expectation);
    ensureActive();
    const state = validateBefore(before, target, Date.now());
    if (state !== "ready") {
      status = state === "already_satisfied" ? ActionStatus.CANCELLED : ActionStatus.FAILED;
      errorCode = state === "already_satisfied" ? "structural_already_satisfied" : "structural_precondition_invalid";
    } else {
      ensureActive();
      // No await between this permission decision and invocation.
      if (!stillAuthorized()) {
        status = ActionStatus.CANCELLED;
        errorCode = "structural_dispatch_denied";
      } else {
        const startedAtMs = Date.now();
        await bounded(signal, () => {
          ensureActive();
          dispatchAttempted = true;
          return adapter.dispatch(target, signal);
        });
        const completedAtMs = Date.now();
        ensureActive();
        // Revocation after dispatch also forbids collecting a second snapshot.
        if (!stillAuthorized()) {
          status = ActionStatus.UNVERIFIED;
          errorCode = "structural_verification_denied";
        } else {
          const after = captureProjection(await bounded(signal, () => { ensureActive(); return adapter.observe(request, signal); }), target.expectation);
          ensureActive();
          // Avoid publishing evidence when authorization was revoked during asynchronous capture.
          if (!stillAuthorized()) {
            status = ActionStatus.UNVERIFIED;
            errorCode = "structural_verification_denied";
          } else {
            ensureActive();
            const window={actionId:action.actionId,startedAtMs,completedAtMs,verifiedAtMs:Date.now()};
            const verification=target.expectation.kind==="game_world_destination"
              ? (()=>{const {kind,...destination}=target.expectation;return verifyGameWorldDestination(before,after,destination,window);})()
              : verifyStructuralAction(before,after,target.expectation,window);
            status = verification.status === EnvironmentActionStatus.SUCCEEDED ? ActionStatus.SUCCEEDED :
              verification.status === EnvironmentActionStatus.FAILED ? ActionStatus.FAILED : ActionStatus.UNVERIFIED;
            errorCode = status === ActionStatus.SUCCEEDED ? null : "structural_" + verification.reason;
            evidenceRef = verification.evidenceRef;
          }
        }
      }
    }
  } catch (error) {
    status = dispatchAttempted ? ActionStatus.UNVERIFIED :
      error instanceof HostAbort || signal.aborted ? ActionStatus.CANCELLED : ActionStatus.FAILED;
    errorCode = dispatchAttempted ? "structural_outcome_unknown" :
      status === ActionStatus.CANCELLED ? "structural_cancelled" : "structural_observation_failed";
    evidenceRef = null;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
  return {
    action: policy.finishAction({ actionId: action.actionId, actorUserId: action.requestedByUserId,
      status, evidenceRef, errorCode }),
    replayed: false, dispatchAttempted,
  };
}
