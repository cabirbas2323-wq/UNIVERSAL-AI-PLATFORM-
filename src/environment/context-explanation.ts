/** Pure explanation of one already-authorized structural sample. No I/O,
 * causal inference engine, confidence percentages, or new observations. */
import { ValidationError } from "../platform/models.js";
import { guideStructuralContext, type ContextGuidanceOptions } from "./context-guidance.js";
import { record, sameObservation, validGuidanceSample, validateSelectedGeometry } from "./context-guidance-evidence.js";
import { contextResponse } from "./context-client-validation.js";
import { validCatalogElementId } from "./context-element-catalog.js";
import { hasUnreliableEventContinuity } from "./context-events.js";
import type { DiagnosticFinding, ObservationReference, StructuralContextUpdate } from "./context.js";

export interface StructuralExplanationTarget {
  readonly adapterId: string;
  readonly environmentId: string;
  readonly elementId: string;
}
export type StructuralExplanationCode = DiagnosticFinding |
  "target_observed" | "catalog_projection_truncated" | "document_boundary" | "world_boundary" |
  "no_longer_observed" | "viewport_size_reported" | "viewport_scale_reported" | "window_size_reported" |
  "viewport_resize_reported" | "viewport_extent_changed" | "viewport_change_may_contribute" |
  "event_history_unreliable" | "selected_evidence_missing" | "scope_unconfirmed" |
  "stale_sample" | "future_sample" | "inconsistent_evidence";
export type EvidenceGrade = "reported" | "derived" | "possible" | "unknown";
type EvidenceSource = "diagnosis" | "geometry" | "catalog" | "target_state" | "delta" | "events" | "sample";
export interface StructuralExplanation {
  readonly schemaVersion: 1;
  readonly observation: ObservationReference;
  readonly elementId: string;
  readonly status: "current" | "refresh_required" | "uncertain";
  readonly findings: readonly {readonly code: StructuralExplanationCode;readonly grade: EvidenceGrade;
    readonly sources: readonly EvidenceSource[]}[];
  /** Current reported target measurements, not physical pixels or a cause. */
  readonly target: {readonly kind:"browser_visual_viewport";readonly width:number;readonly height:number;
    readonly visualScale:number;readonly unit:"css_pixel"} |
    {readonly kind:"desktop_window";readonly width:number;readonly height:number;
      readonly unit:"backend_window_unit"} | null;
  /** These are NOT evaluated by the projections, even when page_loaded was observed. */
  readonly unknown: readonly ["network_connectivity","current_page_loading","css_causal_rule","occlusion","causality"];
}
const unknowns=["network_connectivity","current_page_loading","css_causal_rule","occlusion","causality"] as const;
const MAX_AGE_MS=5_000;
const MAX_TARGETS=64;

// Reuse the existing wire's strict shape and cross-projection checks without
// trusting any raw request or requiring I/O. The host-only game projection is
// deliberately not interpreted or forwarded by this companion.
function consistentSample(update:StructuralContextUpdate,scope:StructuralExplanationTarget):boolean {
  const ids=(items:unknown):string[]|undefined=>{
    if(!Array.isArray(items)||items.length>MAX_TARGETS||!items.every(x=>record(x)&&validCatalogElementId(x.elementId)))return undefined;
    const result=items.map(x=>x.elementId as string);
    return new Set(result).size===result.length?result:undefined;
  };
  const diagnoses=ids(update.diagnoses),geometry=update.geometry===undefined?[]:ids(update.geometry);
  const controls=update.controlStates===undefined?undefined:ids(update.controlStates?.entries);
  if(!diagnoses||!geometry||(update.controlStates!==undefined&&!controls))return false;
  const catalog=update.elementCatalog;
  if(catalog!==undefined&&(!record(catalog)||!Array.isArray(catalog.entries)||catalog.entries.length>256))return false;
  // A short full catalog can have any request limit >= count; a truncated one
  // has exactly its requested limit. This is structural validation, not proof
  // of the originating request. Caller remains responsible for authorization.
  const catalogLimit=catalog===undefined?undefined:Math.max(1,catalog.entries.length);
  const {gameState:_,...wire}=update;
  return !!contextResponse({context:wire},{adapterId:scope.adapterId,environmentId:scope.environmentId,
    diagnoseElementIds:diagnoses,geometryElementIds:geometry,elementCatalogLimit:catalogLimit,
    includeTargetState:update.targetState!==undefined,controlStateElementIds:controls});
}

/** Evidence-grade categories describe provenance, not statistical confidence.
 * Same-sample findings can coexist. A possible contribution is never a cause. */
export function explainStructuralTarget(update:StructuralContextUpdate,scope:StructuralExplanationTarget,
  options:ContextGuidanceOptions):StructuralExplanation {
  if(!record(scope)||!validCatalogElementId(scope.adapterId)||!validCatalogElementId(scope.environmentId)||
     !validCatalogElementId(scope.elementId)||!record(options)||!validGuidanceSample(update))
    throw new ValidationError("Invalid structural explanation input");
  const age=options.nowMs-Date.parse(update.observation.capturedAt),maxAge=options.maxAgeMs??MAX_AGE_MS;
  if(!Number.isSafeInteger(options.nowMs)||options.nowMs<0||!Number.isSafeInteger(maxAge)||maxAge<1)
    throw new ValidationError("Invalid structural explanation clock");
  const base={schemaVersion:1 as const,observation:{observationId:update.observation.observationId,capturedAt:update.observation.capturedAt},
    elementId:scope.elementId,unknown:unknowns};
  const findings:StructuralExplanation["findings"][number][]=[];
  const add=(code:StructuralExplanationCode,grade:EvidenceGrade,...sources:EvidenceSource[])=>{
    if(!findings.some(f=>f.code===code))findings.push({code,grade,sources});
  };
  const stop=(code:StructuralExplanationCode,status:StructuralExplanation["status"]):StructuralExplanation=>{
    return {...base,status,target:null,findings:[{code,grade:"unknown",sources:["sample"]}]};
  };
  if(age<0)return stop("future_sample","refresh_required");
  if(age>maxAge)return stop("stale_sample","refresh_required");
  if(!consistentSample(update,scope))return stop("inconsistent_evidence","uncertain");
  if(!update.delta&&!update.elementCatalog&&!update.targetState&&!update.controlStates)
    return stop("scope_unconfirmed","uncertain");
  const guidance=guideStructuralContext(update,[{elementId:scope.elementId,goal:"structure"}],options).targets[0];
  if(guidance.reason==="inconsistent_evidence")return stop("inconsistent_evidence","uncertain");
  const diagnosis=update.diagnoses.find(d=>d.elementId===scope.elementId);
  const geometry=update.geometry?.find(g=>g.elementId===scope.elementId);
  const numeric=validateSelectedGeometry(geometry);
  if(!numeric)return stop("inconsistent_evidence","uncertain");
  const catalog=update.elementCatalog;
  const entry=catalog?.entries.find(e=>e.elementId===scope.elementId);
  const delta=update.delta, state=update.targetState;
  const codes=new Set(diagnosis?.findings.map(f=>f.code)??[]);
  const has=(code:DiagnosticFinding)=>codes.has(code);
  const absent=has("not_observed")||geometry?.presence==="not_observed"||
    (!entry&&catalog?.outputTruncated===false);
  const observed=!!entry||geometry?.presence==="observed"||
    ["inside_frame","outside_frame","partly_outside_frame","zero_area","geometry_unavailable","visibility_unreported",
      "visibility_reported_hidden","enabled_reported_false"].some(code=>codes.has(code as DiagnosticFinding));
  // Guide already checks selected numerics. These cross-checks add catalog
  // visibility and continuity semantics not implied by a single diagnosis.
  if((absent&&observed)||(diagnosis&&catalog&&absent&&
      has("observation_bounded_or_unknown")!==(catalog.coverage==="bounded_or_unknown"))||
    (diagnosis&&entry&&(
    entry.visible!==(has("visibility_reported_hidden")?false:has("visibility_unreported")?null:true)||
    (entry.enabled===false)!==has("enabled_reported_false")))||
    (diagnosis?.continuity==="document_boundary"&&!(delta?.pageOriginChanged||delta?.documentBoundaryChanged))||
    (diagnosis?.continuity==="world_boundary"&&!delta?.worldBoundaryChanged)||
    (diagnosis?.continuity==="no_longer_observed"&&(!delta||!absent)))return stop("inconsistent_evidence","uncertain");
  if(delta?.pageOriginChanged||delta?.documentBoundaryChanged){
    add("document_boundary","derived","delta");
    return {...base,status:"refresh_required",findings,target:null};
  }
  if(delta?.worldBoundaryChanged){
    add("world_boundary","derived","delta");
    return {...base,status:"refresh_required",findings,target:null};
  }
  if(state?.kind==="desktop_window"&&diagnosis&&(has("window_reported_hidden")||
     has("window_reported_inactive")===state.windowActive))return stop("inconsistent_evidence","uncertain");
  for(const f of diagnosis?.findings??[]){
    if(f.basis==="derived"&&!numeric.clipping){
      // Do not upgrade a textual clipping claim without its selected numbers.
      add("geometry_unavailable","unknown","diagnosis");continue;
    }
    add(f.code,f.basis,"diagnosis",...(f.basis==="derived"?["geometry" as const]:[]));
  }
  if(numeric.clipping)add(numeric.clipping,"derived","geometry");
  if(observed)add("target_observed","reported",entry?"catalog":geometry?"geometry":"diagnosis");
  if(absent){
    add("not_observed","reported",diagnosis?"diagnosis":geometry?"geometry":"catalog");
    if(catalog?.coverage==="bounded_or_unknown"||(!catalog&&(delta?.coverage!=="adapter_reports_not_truncated"||has("observation_bounded_or_unknown"))))
      add("observation_bounded_or_unknown","unknown","sample");
  }
  if(entry?.visible===false)add("visibility_reported_hidden","reported","catalog");
  if(entry?.enabled===false)add("enabled_reported_false","reported","catalog");
  if(catalog?.outputTruncated)add("catalog_projection_truncated","reported","catalog");
  if(diagnosis?.continuity==="no_longer_observed"||
     delta?.changes.some(c=>c.subject==="element"&&c.id===scope.elementId&&c.kind==="no_longer_observed"))
    add("no_longer_observed","derived","delta");
  const target:StructuralExplanation["target"]=state?.kind==="browser_visual_viewport"?
    {kind:state.kind,width:state.width,height:state.height,visualScale:state.visualScale,unit:state.unit}:
    state?.kind==="desktop_window"?{kind:state.kind,width:state.width,height:state.height,unit:state.unit}:null;
  if(state?.kind==="browser_visual_viewport"){
    add("viewport_size_reported","reported","target_state");add("viewport_scale_reported","reported","target_state");
  }else if(state?.kind==="desktop_window"){
    add("window_size_reported","reported","target_state");
    if(!state.windowActive)add("window_reported_inactive","reported","target_state");
  }
  const events=update.eventSummary;
  const eventReliable=events.coverage==="sample_only"&&!events.gap&&!events.truncated&&!hasUnreliableEventContinuity(events);
  if(!eventReliable)add("event_history_unreliable","unknown","events");
  const paired=!!delta&&sameObservation(delta.current,update.observation)&&
    options.nowMs-Date.parse(delta.previous.capturedAt)<=maxAge&&!events.gap;
  const resized=state?.kind==="browser_visual_viewport"&&eventReliable&&events.counts.some(c=>c.kind==="viewport_resized");
  if(resized)add("viewport_resize_reported","reported","events");
  const extentChanged=state?.kind==="browser_visual_viewport"&&paired&&delta?.changes.some(c=>
    c.subject==="frame"&&c.id===state.frameId&&c.kind==="changed"&&(c.fields.includes("width")||c.fields.includes("height")));
  if(extentChanged)add("viewport_extent_changed","derived","delta","target_state");
  if(extentChanged&&eventReliable&&(absent||numeric.clipping==="outside_frame"||numeric.clipping==="partly_outside_frame"))
    add("viewport_change_may_contribute","possible","delta","target_state",absent?"sample":"geometry");
  if(!observed&&!absent)add("selected_evidence_missing","unknown","sample");
  return {...base,status:absent?"refresh_required":observed?"current":"uncertain",findings,target};
}
