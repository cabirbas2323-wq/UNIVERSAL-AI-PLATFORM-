/** Pure trusted-host game pause/resume postcondition. No action dispatch,
 * game control, game reader, network, authorization or persistence. */
import { createHash } from "node:crypto";
import type { ActionVerificationWindow, StructuralVerificationResult, VerificationReason } from "./action-verification.js";
import { EnvironmentActionStatus, type EnvironmentObservation } from "./models.js";
import { projectStructuralGameState, type StructuralGameState } from "./context-game-state.js";
import { validCatalogElementId } from "./context-element-catalog.js";

const MAX_WINDOW_MS = 60_000;
const unsure = (reason:VerificationReason):StructuralVerificationResult =>
  ({status:EnvironmentActionStatus.UNVERIFIED,reason,evidenceRef:null});
const ms = (value:unknown):value is number => typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
function captured(value:unknown):number {
  if(typeof value!=="string"||value.length!==24)return NaN;
  const date=Date.parse(value);
  return ms(date)&&new Date(date).toISOString()===value?date:NaN;
}
function sameWorldFrame(before:StructuralGameState,after:StructuralGameState):boolean {
  if(before.dimension!==after.dimension || before.world.basis!==after.world.basis ||
      before.world.unit!==after.world.unit || before.world.sourceUnit!==after.world.sourceUnit) return false;
  if(before.dimension==="2d"&&after.dimension==="2d"){
    return before.world.frameId===after.world.frameId&&before.world.width===after.world.width&&before.world.height===after.world.height;
  }
  // A 3D sample can legitimately be empty. If both samples report a
  // world frame it must agree; never invent a frame for the empty sample.
  return before.world.frameId===null||after.world.frameId===null||before.world.frameId===after.world.frameId;
}

/** Verify a requested pause/resume against two explicit, authorized API
 * snapshots bracketing the host's action window. "Tick" is the producer's
 * declared state/sample revision, not necessarily a simulation/physics tick.
 * A stable paused engine may yield repeated ticks: these never establish a
 * new transition. Only host evidence, not proof of causation. */
export function verifyGamePauseState(before:EnvironmentObservation,after:EnvironmentObservation,
  expectedPaused:boolean,window:ActionVerificationWindow):StructuralVerificationResult {
  if(!before||!after||!window||typeof expectedPaused!=="boolean"||!validCatalogElementId(window.actionId)||
      !validCatalogElementId(before.observationId)||!validCatalogElementId(after.observationId)||
      !validCatalogElementId(before.environmentId)||!validCatalogElementId(after.environmentId))return unsure("invalid_input");
  const {startedAtMs:start,completedAtMs:end,verifiedAtMs:now}=window;
  if(!ms(start)||!ms(end)||!ms(now)||start>end||end>now||end-start>MAX_WINDOW_MS||now-end>MAX_WINDOW_MS)return unsure("invalid_time_window");
  if(before.adapterId!==after.adapterId||before.environmentId!==after.environmentId)return unsure("scope_mismatch");
  const bTime=captured(before.capturedAt),aTime=captured(after.capturedAt);
  if(!ms(bTime)||!ms(aTime)||bTime>=start||aTime<=end||aTime>now||start-bTime>MAX_WINDOW_MS||
      now-aTime>MAX_WINDOW_MS||before.observationId===after.observationId)return unsure("stale_or_unordered_observation");
  const b=projectStructuralGameState(before),a=projectStructuralGameState(after);
  if(!b||!a)return unsure("state_unreported");
  if(b.worldIdentity!==a.worldIdentity||b.dimension!==a.dimension)return unsure("world_changed_or_unknown");
  if(!sameWorldFrame(b,a))return unsure("frame_changed");
  if(a.tick<b.tick)return unsure("stale_or_unordered_observation");
  if(a.tick===b.tick){
    // The current adapter's same-revision fingerprint includes pause state.
    // Conflicting pause values or evidence refs at one tick are invalid;
    // a repeated unchanged snapshot is not fresh postcondition evidence.
    if(b.paused!==a.paused||b.sampleEvidenceRef!==a.sampleEvidenceRef)return unsure("stale_or_unordered_observation");
    return unsure(a.paused===expectedPaused?"already_satisfied":"stale_or_unordered_observation");
  }
  if(a.sampleEvidenceRef===b.sampleEvidenceRef)return unsure("stale_or_unordered_observation");
  if(a.paused===expectedPaused&&b.paused===expectedPaused)return unsure("already_satisfied");
  const success=a.paused===expectedPaused;
  const status=success?EnvironmentActionStatus.SUCCEEDED:EnvironmentActionStatus.FAILED;
  const reason=success?"transition_observed":"postcondition_not_met";
  const digest=createHash("sha256").update(JSON.stringify([
    "uap-host-game-pause-v1",window.actionId,start,end,now,b.adapterId,b.environmentId,b.dimension,b.worldIdentity,
    b.world,a.world,b.observation.observationId,bTime,b.tick,b.sampleEvidenceRef,b.paused,
    a.observation.observationId,aTime,a.tick,a.sampleEvidenceRef,a.paused,expectedPaused,status,reason,
  ])).digest("hex");
  return {status,reason,evidenceRef:"structural:v1:sha256:"+digest};
}
