import assert from "node:assert/strict";
import test from "node:test";
import {StructuralContextSession,CoordinateFrame,CoordinateSpace,EvidenceSource,explainStructuralTarget,
  type EnvironmentObservation,type StructuralContextUpdate} from "../environment/sdk.js";
const at=Date.parse("2026-12-30T12:00:00.000Z"),scope={adapterId:"chromium-cdp-browser",environmentId:"fixture"} as const;
const target={...scope,elementId:"chosen"};
function sample(n:number,width=800,missing=false,hidden=false):EnvironmentObservation{
  const capturedAt=new Date(at+n*100).toISOString();
  return {...scope,observationId:"sample-"+n,capturedAt,
    frames:[new CoordinateFrame({frameId:"viewport:fixture",space:CoordinateSpace.VIEWPORT,width,height:600})],
    elements:missing?[]:[{elementId:"chosen",role:"button",visible:!hidden,enabled:false,frameId:"viewport:fixture",
      bounds:{x:600,y:20,width:45,height:20},label:"PRIVATE"}],
    evidence:[{source:EvidenceSource.STRUCTURAL,description:"PRIVATE",reference:"fixture",capturedAt}],
    metadata:{source:"chromium-cdp",pageOrigin:"https://example.invalid",documentIdentity:"a".repeat(64),
      elementsTruncated:false,accessibilityTreeTruncated:false,eventCoverage:"sample_only",
      sourceIdentity:"b".repeat(64),sourceRevision:n,sourceRevisionSemantics:"monotonic_revision"},
    events:[]};
}
const update=(session:StructuralContextSession,o:EnvironmentObservation)=>
  session.accept(o,["chosen"],["chosen"],["chosen"],32,false);
const explain=(u:StructuralContextUpdate,now=at+200)=>explainStructuralTarget(u,target,{nowMs:now});
const codes=(u:StructuralContextUpdate)=>explain(u).findings.map(f=>f.code);
test("multiple selected findings coexist; sources are fixed evidence grades, not percentages or raw descriptions",()=>{
  const u=update(new StructuralContextSession(scope),sample(1,500,false,true));
  const result=explain(u);
  assert.equal(result.status,"current");
  assert.ok(result.findings.some(f=>f.code==="visibility_reported_hidden"&&f.grade==="reported"));
  assert.ok(result.findings.some(f=>f.code==="outside_frame"&&f.grade==="derived"));
  assert.ok(result.findings.some(f=>f.code==="enabled_reported_false"&&f.grade==="reported"));
  assert.deepEqual(result.observation,u.observation);
  assert.deepEqual(result.unknown,["network_connectivity","current_page_loading","css_causal_rule","occlusion","causality"]);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|example.invalid|confidence|%/);
});
test("missing versus catalog projection limit, absent selection and stale/future",()=>{
  const u=update(new StructuralContextSession(scope),sample(1,800,true));
  assert.ok(codes(u).includes("not_observed"));assert.equal(explain(u).status,"refresh_required");
  assert.ok(!codes(u).includes("observation_bounded_or_unknown"));
  const bounded=update(new StructuralContextSession(scope),{...sample(1,800,true),metadata:{...sample(1).metadata,elementsTruncated:true}});
  assert.ok(codes(bounded).includes("observation_bounded_or_unknown"));
  const o=sample(1);
  const projected=new StructuralContextSession(scope).accept({...o,elements:[{elementId:"aaa",role:"button"},...o.elements]},[],[],undefined,1);
  assert.deepEqual(explain(projected).status,"uncertain");
  assert.ok(codes(projected).includes("catalog_projection_truncated"));
  assert.ok(!codes(projected).includes("not_observed"));
  assert.deepEqual(explain(u,at+6000).findings.map(f=>f.code),["stale_sample"]);
  assert.deepEqual(explain(u,at).findings.map(f=>f.code),["future_sample"]);
  const unscoped=new StructuralContextSession(scope).accept(o,["chosen"],["chosen"]);
  assert.deepEqual(codes(unscoped),["scope_unconfirmed"]);
});
test("same frame extent change can be possible only with actual missing/clipped context; event warnings suppress hypothesis",()=>{
  const session=new StructuralContextSession(scope);
  update(session,sample(1));
  const u=update(session,sample(2,500));
  // A shape-compatible existing viewport projection; real adapter integration
  // is exercised separately in the Chromium fixture.
  const targetState={kind:"browser_visual_viewport" as const,...scope,observation:u.observation,
    frameId:"viewport:fixture",width:500,height:600,visualScale:1,unit:"css_pixel" as const};
  const paired={...u,targetState};
  assert.ok(codes(paired).includes("viewport_extent_changed"));
  assert.ok(explain(paired).findings.some(f=>f.code==="viewport_change_may_contribute"&&f.grade==="possible"));
  assert.deepEqual(explain(paired).target,{kind:"browser_visual_viewport",width:500,height:600,visualScale:1,unit:"css_pixel"});
  assert.ok(!codes({...paired,eventSummary:{...u.eventSummary,staleEvents:true}}).includes("viewport_change_may_contribute"));
  const eventOnly={...paired,delta:{...u.delta!,changes:[]},eventSummary:{...u.eventSummary,counts:[{kind:"viewport_resized" as const,count:1}]}};
  assert.ok(codes(eventOnly).includes("viewport_resize_reported"));
  assert.ok(!codes(eventOnly).includes("viewport_change_may_contribute"));
  const older={...paired,delta:{...u.delta!,previous:{...u.delta!.previous,capturedAt:new Date(at-10000).toISOString()}}};
  assert.ok(!codes(older).includes("viewport_change_may_contribute"));
});
test("crossed references, mismatched scope/geometry/catalog, duplicate and false boundary suppress all positives",()=>{
  const u=update(new StructuralContextSession(scope),sample(1,500));
  const contradiction=(v:StructuralContextUpdate)=>assert.deepEqual(codes(v),["inconsistent_evidence"]);
  contradiction({...u,elementCatalog:{...u.elementCatalog!,observation:{...u.observation,observationId:"stale"}}});
  contradiction({...u,elementCatalog:{...u.elementCatalog!,entries:[{...u.elementCatalog!.entries[0],visible:false}]}});
  contradiction({...u,diagnoses:[...u.diagnoses,u.diagnoses[0]]});
  contradiction({...u,diagnoses:[{...u.diagnoses[0],continuity:"document_boundary"}]});
  contradiction({...u,diagnoses:[{...u.diagnoses[0],findings:u.diagnoses[0].findings.map(f=>f.code==="outside_frame"?{...f,code:"inside_frame"}:f)}]});
  contradiction({...u,targetState:{kind:"browser_visual_viewport",...scope,observation:u.observation,
    frameId:"viewport:fixture",width:800,height:600,unit:"css_pixel",visualScale:1}});
  assert.deepEqual(explainStructuralTarget(u,{...target,environmentId:"other"},{nowMs:at+200}).findings.map(f=>f.code),["inconsistent_evidence"]);
  const session=new StructuralContextSession(scope);update(session,sample(1));
  const refreshed=update(session,{...sample(2),metadata:{...sample(2).metadata,documentIdentity:"c".repeat(64)}});
  assert.deepEqual(codes(refreshed),["document_boundary"]);assert.equal(explain(refreshed).status,"refresh_required");
});

test("desktop inactive is an explicit current report; contradictory visible/window and sample coverage are withheld",()=>{
  const nativeScope={adapterId:"touchpoint-native-desktop",environmentId:"native-fixture"};
  const o=sample(1);
  const native:EnvironmentObservation={...o,...nativeScope,frames:[new CoordinateFrame({
    frameId:"window:native-fixture",space:CoordinateSpace.WINDOW,width:800,height:600,screenOffsetX:20,screenOffsetY:30,
  })],elements:[{...o.elements[0],frameId:"window:native-fixture"}],
    metadata:{platform:"native_desktop",windowVisible:true,windowActive:false,elementsTruncated:false},
    evidence:[{source:EvidenceSource.STRUCTURAL,capturedAt:o.capturedAt,reference:nativeScope.environmentId,description:"fixture"}]};
  const u=new StructuralContextSession(nativeScope).accept(native,["chosen"],["chosen"],["chosen"],32,true);
  const explainNative=(v:StructuralContextUpdate)=>explainStructuralTarget(v,{...nativeScope,elementId:"chosen"},{nowMs:at+200});
  const result=explainNative(u);
  assert.equal(result.status,"current");
  assert.ok(result.findings.some(f=>f.code==="window_reported_inactive"&&f.grade==="reported"));
  assert.deepEqual(result.target,{kind:"desktop_window",width:800,height:600,unit:"backend_window_unit"});
  assert.equal(u.targetState?.kind,"desktop_window");
  if(u.targetState?.kind!=="desktop_window")throw Error("missing state");
  assert.deepEqual(explainNative({...u,targetState:{...u.targetState,windowActive:true}}).findings.map(f=>f.code),["inconsistent_evidence"]);
  const missing=update(new StructuralContextSession(scope),sample(1,800,true));
  assert.deepEqual(codes({...missing,elementCatalog:{...missing.elementCatalog!,coverage:"bounded_or_unknown"}}),["inconsistent_evidence"]);
});
