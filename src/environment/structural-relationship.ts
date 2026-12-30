/** Pure same-observation comparison. No host I/O or permission grant. */
import { createHash } from "node:crypto";
import { EvidenceSource, type EnvironmentObservation } from "./models.js";
import { type CoordinateFrame, type CoordinateSpace, type CoordinateUnit } from "./coordinates.js";
import { record, validId, validateSelectedGeometry } from "./context-guidance-evidence.js";
import type { ObservationReference } from "./context.js";

const MAX_AGE_MS=5000;
const MAX_ITEMS=5000;
const MAX_COORDINATE=1e9;
const SCOPE_KEYS=["adapterId","environmentId","referenceElementId","targetElementId","nowMs"] as const;
const FRAME_KEYS=["frameId","space","width","height","unit","origin","xAxis","yAxis","scaleFactor","screenOffsetX","screenOffsetY"] as const;
export interface StructuralRelationshipScope {
  readonly adapterId:string;
  readonly environmentId:string;
  readonly referenceElementId:string;
  readonly targetElementId:string;
  /** Caller supplies current wall-clock milliseconds; never implicitly reads clock. */
  readonly nowMs:number;
}
export type RelationshipUnknownReason =
  | "invalid_selection" | "scope_mismatch" | "invalid_observation" | "stale_observation" | "future_observation"
  | "structural_evidence_unavailable" | "ambiguous_identity" | "element_unobserved" | "geometry_unavailable"
  | "different_frame" | "clipped_or_outside";
type Edges={readonly left:number;readonly top:number;readonly right:number;readonly bottom:number};
export interface StructuralRelationshipGeometry {
  readonly frameId:string;
  readonly space:CoordinateSpace;
  readonly unit:CoordinateUnit;
  /** Target center minus reference center, normalized to positive right/down.
   * Logical units of the exact local frame; no physical screen transform. */
  readonly centerDelta:{readonly x:number;readonly y:number};
  readonly centerDistance:number;
  /** Signed gaps along axes (negative left/up, positive right/down, zero if
   * projections touch or overlap). The orientation fields disambiguate zero. */
  readonly axisGap:{readonly x:number;readonly y:number};
  readonly horizontal:"left"|"right"|"overlapping_axis";
  readonly vertical:"above"|"below"|"overlapping_axis";
  /** Minimum Euclidean separation of the closed rectangles, zero if intersecting. */
  readonly rectangleDistance:number;
  readonly intersection:"disjoint"|"touching"|"overlapping"|"reference_contains_target"|"target_contains_reference"|"equal";
}
export type StructuralRelationshipResult = {
  readonly schemaVersion:1;
  readonly status:"unknown";
  readonly grade:"unknown";
  readonly reason:RelationshipUnknownReason;
  readonly observation:ObservationReference|null;
  readonly evidenceRef:null;
  readonly relationship:null;
} | {
  readonly schemaVersion:1;
  readonly status:"derived";
  readonly grade:"derived";
  readonly observation:ObservationReference;
  readonly evidenceRef:string;
  readonly referenceElementId:string;
  readonly targetElementId:string;
  readonly relationship:StructuralRelationshipGeometry;
};
function opaqueId(value:unknown):value is string{
  return validId(value)&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}
function bounded(value:unknown):value is number{
  return typeof value==="number"&&Number.isFinite(value)&&Math.abs(value)<=MAX_COORDINATE;
}
function exactFrame(a:CoordinateFrame,b:CoordinateFrame):boolean {
  return FRAME_KEYS.every(k=>a[k]===b[k]);
}
function normalized(edges:Edges):Edges{
  // Normalize negative zero for deterministic JSON/number output.
  return {left:edges.left||0,top:edges.top||0,right:edges.right||0,bottom:edges.bottom||0};
}
function relation(reference:Edges,target:Edges,frame:CoordinateFrame):StructuralRelationshipGeometry {
  const centerDelta={
    x:((target.left+target.right)/2-(reference.left+reference.right)/2)||0,
    y:((target.top+target.bottom)/2-(reference.top+reference.bottom)/2)||0,
  };
  const horizontal=target.right<=reference.left?"left":target.left>=reference.right?"right":"overlapping_axis";
  const vertical=target.bottom<=reference.top?"above":target.top>=reference.bottom?"below":"overlapping_axis";
  const axisGap={
    x:(horizontal==="left"?target.right-reference.left:horizontal==="right"?target.left-reference.right:0)||0,
    y:(vertical==="above"?target.bottom-reference.top:vertical==="below"?target.top-reference.bottom:0)||0,
  };
  const overlapX=Math.min(reference.right,target.right)-Math.max(reference.left,target.left);
  const overlapY=Math.min(reference.bottom,target.bottom)-Math.max(reference.top,target.top);
  const contains=(a:Edges,b:Edges)=>a.left<=b.left&&a.right>=b.right&&a.top<=b.top&&a.bottom>=b.bottom;
  const intersection=overlapX<0||overlapY<0?"disjoint":
    overlapX===0||overlapY===0?"touching":
    contains(reference,target)&&contains(target,reference)?"equal":
    contains(reference,target)?"reference_contains_target":
    contains(target,reference)?"target_contains_reference":"overlapping";
  return {frameId:frame.frameId,space:frame.space,unit:frame.unit,centerDelta,centerDistance:Math.hypot(centerDelta.x,centerDelta.y),
    axisGap,horizontal,vertical,rectangleDistance:Math.hypot(axisGap.x,axisGap.y),intersection};
}

/** Accept one already-authorized sample with structural/API evidence at its
 * capture time. This reports only numeric bounding-box relationships, not
 * visibility, occlusion, hit-testing, desired location, physical contact,
 * expected layout or cross-observation identity. No caller/host read occurs.
 * Unknown has no numeric output or untrusted error details. */
export function deriveStructuralRelationship(
  sample:EnvironmentObservation,scope:StructuralRelationshipScope,
):StructuralRelationshipResult {
  let observation:ObservationReference|null=null;
  const unknown=(reason:RelationshipUnknownReason):StructuralRelationshipResult=>({
    schemaVersion:1,status:"unknown",grade:"unknown",reason,observation,evidenceRef:null,relationship:null,
  });
  try{
    if(!record(scope)||Reflect.ownKeys(scope).length!==SCOPE_KEYS.length||!SCOPE_KEYS.every(k=>{
      const d=Object.getOwnPropertyDescriptor(scope,k);return d!==undefined&&"value" in d;
    })||!opaqueId(scope.adapterId)||!opaqueId(scope.environmentId)||
       !opaqueId(scope.referenceElementId)||!opaqueId(scope.targetElementId)||scope.referenceElementId===scope.targetElementId||
       !Number.isSafeInteger(scope.nowMs)||scope.nowMs<0)return unknown("invalid_selection");
    if(!record(sample)||sample.adapterId!==scope.adapterId||sample.environmentId!==scope.environmentId)
      return unknown("scope_mismatch");
    if(!opaqueId(sample.observationId)||typeof sample.capturedAt!=="string"||sample.capturedAt.length!==24||
       !Number.isFinite(Date.parse(sample.capturedAt))||new Date(Date.parse(sample.capturedAt)).toISOString()!==sample.capturedAt)
      return unknown("invalid_observation");
    observation={observationId:sample.observationId,capturedAt:sample.capturedAt};
    const age=scope.nowMs-Date.parse(sample.capturedAt);
    if(age<0)return unknown("future_observation");
    if(age>MAX_AGE_MS)return unknown("stale_observation");
    if(!Array.isArray(sample.evidence)||sample.evidence.length>MAX_ITEMS||
       !sample.evidence.some(e=>e&&(e.source===EvidenceSource.STRUCTURAL||e.source===EvidenceSource.API)&&e.capturedAt===sample.capturedAt))
      return unknown("structural_evidence_unavailable");
    if(!Array.isArray(sample.elements)||sample.elements.length>MAX_ITEMS||!Array.isArray(sample.frames)||sample.frames.length>MAX_ITEMS)
      return unknown("invalid_observation");
    const elements=new Map<string,EnvironmentObservation["elements"][number]>(),frames=new Map<string,CoordinateFrame>();
    // Index IDs only. No labels, attributes, unrelated bounds or event payloads are read.
    for(const e of sample.elements){
      if(!e||!opaqueId(e.elementId)||elements.has(e.elementId))return unknown("ambiguous_identity");
      elements.set(e.elementId,e);
    }
    for(const f of sample.frames){
      if(!f||!opaqueId(f.frameId)||frames.has(f.frameId))return unknown("ambiguous_identity");
      frames.set(f.frameId,f);
    }
    const ref=elements.get(scope.referenceElementId),target=elements.get(scope.targetElementId);
    if(!ref||!target)return unknown("element_unobserved");
    if(ref.worldGeometry3D!=null||target.worldGeometry3D!=null||!ref.bounds||!target.bounds||
       !opaqueId(ref.frameId)||!opaqueId(target.frameId))return unknown("geometry_unavailable");
    const refFrame=frames.get(ref.frameId),targetFrame=frames.get(target.frameId);
    if(!refFrame||!targetFrame)return unknown("geometry_unavailable");
    if(!exactFrame(refFrame,targetFrame))return unknown("different_frame");
    if(![refFrame.width,refFrame.height,refFrame.scaleFactor,
      ref.bounds.x,ref.bounds.y,ref.bounds.width,ref.bounds.height,
      target.bounds.x,target.bounds.y,target.bounds.width,target.bounds.height].every(bounded)||
       (!(refFrame.screenOffsetX===null&&refFrame.screenOffsetY===null)&&
       ![refFrame.screenOffsetX,refFrame.screenOffsetY].every(bounded)))return unknown("geometry_unavailable");
    const project=(element:typeof ref,frame:CoordinateFrame)=>validateSelectedGeometry({
      elementId:element.elementId,presence:"observed",local2D:{frame,bounds:element.bounds},world3D:null,
    });
    const a=project(ref,refFrame),b=project(target,targetFrame);
    if(!a||!b||!a.local||!b.local||!a.localEdges||!b.localEdges||a.world!==null||b.world!==null)
      return unknown("geometry_unavailable");
    if(a.clipping!=="inside_frame"||b.clipping!=="inside_frame")return unknown("clipped_or_outside");
    const reference=normalized(a.localEdges),selected=normalized(b.localEdges);
    if(![refFrame.width,refFrame.height,refFrame.scaleFactor,...Object.values(reference),...Object.values(selected)]
      .every(bounded)||reference.right<=reference.left||reference.bottom<=reference.top||
      selected.right<=selected.left||selected.bottom<=selected.top)return unknown("geometry_unavailable");
    const relationship=relation(reference,selected,refFrame);
    const digest=createHash("sha256").update(JSON.stringify([
      sample.adapterId,sample.environmentId,observation.observationId,observation.capturedAt,
      scope.referenceElementId,scope.targetElementId,FRAME_KEYS.map(k=>refFrame[k]),reference,selected,
    ])).digest("hex");
    return {schemaVersion:1,status:"derived",grade:"derived",observation,evidenceRef:"structural-relation:v1:sha256:"+digest,
      referenceElementId:scope.referenceElementId,targetElementId:scope.targetElementId,relationship};
  }catch{
    return unknown("invalid_observation");
  }
}
