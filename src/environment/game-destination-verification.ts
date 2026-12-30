/** Trusted-host world destination postcondition. Coordinates are explicit
 * AABB world anchors, never camera, viewport, screen pixels or device input. */
import { createHash } from "node:crypto";
import { validWorldGeometry, worldGeometry2D, type ActionVerificationWindow, type StructuralVerificationResult, type VerificationReason } from "./action-verification.js";
import { EnvironmentActionStatus, type ElementSnapshot, type EnvironmentObservation } from "./models.js";
import { projectStructuralGameState, type StructuralGameState } from "./context-game-state.js";
import { validCatalogElementId } from "./context-element-catalog.js";

const MAX_WINDOW_MS=60_000;
const MAX_COORDINATE=1e9;
/** Explicit finite Euclidean tolerance in world units. Zero is allowed. */
export const MAX_GAME_DESTINATION_TOLERANCE=1_000;
type DestinationBase={readonly elementId:string;readonly anchor:"aabb_min"|"aabb_center";
  readonly x:number;readonly y:number;readonly tolerance:number};
export type GameWorldDestinationExpectation=DestinationBase & (
  | {readonly dimension:"2d"}
  | {readonly dimension:"3d";readonly z:number}
);
type AnchorGeometry={frameId:string;point:number[];extents:number[]};
const unsure=(reason:VerificationReason):StructuralVerificationResult=>({status:EnvironmentActionStatus.UNVERIFIED,reason,evidenceRef:null});
const ms=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
const coordinate=(value:unknown):value is number=>typeof value==="number"&&Number.isFinite(value)&&Math.abs(value)<=MAX_COORDINATE;
function captured(value:unknown):number {
  if(typeof value!=="string"||value.length!==24)return NaN;
  const t=Date.parse(value);return ms(t)&&new Date(t).toISOString()===value?t:NaN;
}
export function validGameWorldDestinationExpectation(e:GameWorldDestinationExpectation):boolean {
  return !!e&&(e.dimension==="2d"||e.dimension==="3d")&&
    typeof e.elementId==="string"&&/^game:[a-f0-9]{64}$/.test(e.elementId)&&
    (e.anchor==="aabb_min"||e.anchor==="aabb_center")&&coordinate(e.x)&&coordinate(e.y)&&
    typeof e.tolerance==="number"&&Number.isFinite(e.tolerance)&&e.tolerance>=0&&e.tolerance<=MAX_GAME_DESTINATION_TOLERANCE&&
    (e.dimension==="3d"?coordinate(e.z):!Object.hasOwn(e,"z"))&&
    Object.keys(e).every(key=>["elementId","anchor","dimension","x","y","z","tolerance"].includes(key));
}
/** Host runner preflight reuses the same pure evidence and geometry checks. */
export function gameDestinationPrecondition(o:EnvironmentObservation,expectation:GameWorldDestinationExpectation):"ready"|"already_satisfied"|"invalid" {
  if(!validGameWorldDestinationExpectation(expectation))return "invalid";
  const state=projectStructuralGameState(o),element=selected(o,expectation.elementId);
  if(!state||!element||state.dimension!==expectation.dimension)return "invalid";
  const geometry=anchorGeometry(o,element,state,expectation.anchor);
  if(!geometry)return "invalid";
  const expected=expectation.dimension==="2d"?[expectation.x,expectation.y]:[expectation.x,expectation.y,expectation.z];
  return Math.hypot(...geometry.point.map((v,i)=>v-expected[i]))<=expectation.tolerance?"already_satisfied":"ready";
}
function selected(o:EnvironmentObservation,elementId:string):ElementSnapshot|undefined{
  if(!Array.isArray(o.elements)||o.elements.length>5_000)return undefined;
  const hits=o.elements.filter(e=>e?.elementId===elementId);
  return hits.length===1?hits[0]:undefined;
}
function sameWorldFrame(b:StructuralGameState,a:StructuralGameState):boolean {
  if(b.dimension!==a.dimension||b.world.basis!==a.world.basis||b.world.unit!==a.world.unit||
      b.world.sourceUnit!==a.world.sourceUnit||b.world.frameId===null||b.world.frameId!==a.world.frameId)return false;
  return b.dimension==="2d"&&a.dimension==="2d"?b.world.width===a.world.width&&b.world.height===a.world.height:true;
}
function anchorGeometry(o:EnvironmentObservation,e:ElementSnapshot,projection:StructuralGameState,
  anchor:GameWorldDestinationExpectation["anchor"]):AnchorGeometry|undefined {
  let min:number[],extents:number[],frameId:string;
  if(projection.dimension==="2d"){
    const geo=worldGeometry2D(o,e);if(!geo)return undefined;
    frameId=geo.frame.frameId;min=[geo.bounds.x,geo.bounds.y];extents=[geo.bounds.width,geo.bounds.height];
  }else{
    const g=e.worldGeometry3D;
    if(e.bounds!=null||e.frameId!=null||!validWorldGeometry(g))return undefined;
    frameId=g.frameId;min=[g.bounds.x,g.bounds.y,g.bounds.z];extents=[g.bounds.width,g.bounds.height,g.bounds.depth];
  }
  if(frameId!==projection.world.frameId)return undefined;
  const point=anchor==="aabb_min"?min:min.map((v,i)=>v+extents[i]/2);
  return point.every(coordinate)?{frameId,point,extents}:undefined;
}
const equal=(a:readonly number[],b:readonly number[])=>a.length===b.length&&a.every((v,i)=>v===b[i]);

/** Only a fresh, same-world before/outside -> after/within destination
 * tolerance transition verifies success. No inference of causation/path,
 * physics, visibility, screen coordinate or a reported command's execution. */
export function verifyGameWorldDestination(before:EnvironmentObservation,after:EnvironmentObservation,
  expectation:GameWorldDestinationExpectation,window:ActionVerificationWindow):StructuralVerificationResult{
  if(!before||!after||!window||!validGameWorldDestinationExpectation(expectation)||!validCatalogElementId(window.actionId)||
      !validCatalogElementId(before.observationId)||!validCatalogElementId(after.observationId)||
      !validCatalogElementId(before.environmentId)||!validCatalogElementId(after.environmentId))return unsure("invalid_input");
  const {startedAtMs:start,completedAtMs:end,verifiedAtMs:now}=window;
  if(!ms(start)||!ms(end)||!ms(now)||start>end||end>now||end-start>MAX_WINDOW_MS||now-end>MAX_WINDOW_MS)return unsure("invalid_time_window");
  if(before.adapterId!==after.adapterId||before.environmentId!==after.environmentId)return unsure("scope_mismatch");
  const bTime=captured(before.capturedAt),aTime=captured(after.capturedAt);
  if(!ms(bTime)||!ms(aTime)||bTime>=start||aTime<=end||aTime>now||start-bTime>MAX_WINDOW_MS||
     now-aTime>MAX_WINDOW_MS||before.observationId===after.observationId)return unsure("stale_or_unordered_observation");
  const bElement=selected(before,expectation.elementId),aElement=selected(after,expectation.elementId);
  const b=projectStructuralGameState(before),a=projectStructuralGameState(after);
  if(!b||!a)return unsure(!bElement||!aElement?"target_missing_or_ambiguous":"structural_evidence_missing");
  if(b.dimension!==expectation.dimension||a.dimension!==expectation.dimension)return unsure("scope_mismatch");
  if(b.worldIdentity!==a.worldIdentity)return unsure("world_changed_or_unknown");
  if(!bElement||!aElement)return unsure("target_missing_or_ambiguous");
  if(bElement.role!==aElement.role)return unsure("identity_mismatch");
  if(!sameWorldFrame(b,a))return unsure("frame_changed");
  const bg=anchorGeometry(before,bElement,b,expectation.anchor),ag=anchorGeometry(after,aElement,a,expectation.anchor);
  if(!bg||!ag)return unsure("geometry_unavailable");
  if(bg.frameId!==ag.frameId)return unsure("frame_changed");
  if(!equal(bg.extents,ag.extents))return unsure("world_bounds_changed");
  const target=expectation.dimension==="2d"?[expectation.x,expectation.y]:[expectation.x,expectation.y,expectation.z];
  const distance=(point:readonly number[])=>Math.hypot(...point.map((v,i)=>v-target[i]));
  const bWithin=distance(bg.point)<=expectation.tolerance,aWithin=distance(ag.point)<=expectation.tolerance;
  if(a.tick<b.tick)return unsure("stale_or_unordered_observation");
  if(a.tick===b.tick){
    // A repeated producer revision is not new evidence. Equal revision with
    // a different anchor, state or evidence reference is contradictory.
    if(!equal(bg.point,ag.point)||b.paused!==a.paused||b.sampleEvidenceRef!==a.sampleEvidenceRef)return unsure("stale_or_unordered_observation");
    return unsure(bWithin&&aWithin?"already_satisfied":"stale_or_unordered_observation");
  }
  if(a.sampleEvidenceRef===b.sampleEvidenceRef)return unsure("stale_or_unordered_observation");
  if(bWithin&&aWithin)return unsure("already_satisfied");
  const status=aWithin?EnvironmentActionStatus.SUCCEEDED:EnvironmentActionStatus.FAILED;
  const reason=aWithin?"transition_observed":"postcondition_not_met";
  const digest=createHash("sha256").update(JSON.stringify([
    "uap-host-game-destination-v1",window.actionId,start,end,now,b.adapterId,b.environmentId,b.dimension,b.worldIdentity,b.world,
    b.observation.observationId,bTime,b.tick,b.sampleEvidenceRef,bg.point,bg.extents,
    a.observation.observationId,aTime,a.tick,a.sampleEvidenceRef,ag.point,ag.extents,
    expectation.elementId,bElement.role,expectation.anchor,target,expectation.tolerance,status,reason,
  ])).digest("hex");
  return {status,reason,evidenceRef:"structural:v1:sha256:"+digest};
}
