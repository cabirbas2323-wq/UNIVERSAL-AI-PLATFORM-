import assert from "node:assert/strict";
import test from "node:test";
import { AxisDirection, CoordinateFrame, CoordinateOrigin, CoordinateSpace, CoordinateUnit,
  EnvironmentActionStatus, EvidenceSource, projectBrowserViewportSize, verifyBrowserViewportSize,
  type EnvironmentObservation } from "../environment/sdk.js";

const at=Date.parse("2026-01-01T00:00:10.000Z");
const window={actionId:"viewport-owner-action",startedAtMs:at,completedAtMs:at+100,verifiedAtMs:at+200};
function sample(before:boolean,width=before?800:900,height=before?600:700):EnvironmentObservation {
  const capturedAt=new Date(before?at-100:at+150).toISOString();
  return {observationId:before?"before":"after",environmentId:"selected-tab",adapterId:"chromium-cdp-browser",capturedAt,
    metadata:{source:"chrome-devtools-protocol",viewportUnits:"css_pixels",viewportSampleKind:"cssVisualViewport",
      viewportScale:1,pageOrigin:"https://fixture.invalid",documentIdentity:"a".repeat(64),rawLabel:"private text"},
    frames:[new CoordinateFrame({frameId:"viewport:selected-tab",space:CoordinateSpace.VIEWPORT,
      unit:CoordinateUnit.PIXEL,origin:CoordinateOrigin.TOP_LEFT,xAxis:AxisDirection.POSITIVE_RIGHT,yAxis:AxisDirection.POSITIVE_DOWN,
      width,height,scaleFactor:1,screenOffsetX:null,screenOffsetY:null})],elements:[],events:[],
    evidence:[{source:EvidenceSource.STRUCTURAL,description:"private page title",reference:"selected-tab",capturedAt}]};
}
const expected={width:900,height:700};
const verify=(before=sample(true),after=sample(false),target=expected,span=window)=>verifyBrowserViewportSize(before,after,target,span);
function unsure(result:ReturnType<typeof verify>,reason:string) {
  assert.deepEqual(result,{status:EnvironmentActionStatus.UNVERIFIED,reason,evidenceRef:null});
}
function meta(s:EnvironmentObservation,metadata:Record<string,unknown>):EnvironmentObservation {
  return {...s,metadata:{...s.metadata,...metadata}};
}
test("explicit Chromium visual viewport size is usable even with no observed elements; exact readback is deterministic",()=>{
  const b=sample(true),a=sample(false);
  assert.deepEqual(projectBrowserViewportSize(b),{frameId:"viewport:selected-tab",unit:"css_pixel",sampleKind:"visual",visualScale:1,
    width:800,height:600,observationId:b.observationId,capturedAt:b.capturedAt});
  const result=verify();
  assert.equal(result.status,EnvironmentActionStatus.SUCCEEDED);assert.equal(result.reason,"transition_observed");
  assert.match(result.evidenceRef!,/^structural:v1:sha256:[a-f0-9]{64}$/);
  assert.deepEqual(result,verify());
  assert.deepEqual(result,verify(meta(b,{rawLabel:"different confidential label"}),a));
  assert.doesNotMatch(JSON.stringify(result),/private|fixture|selected-tab|a{64}/);
  assert.notEqual(verify(b,a,expected,{...window,actionId:"other"}).evidenceRef,result.evidenceRef);
  assert.equal(verify(b,sample(false,800,600)).status,EnvironmentActionStatus.FAILED);
  assert.equal(verify(b,sample(false,900,699.9)).status,EnvironmentActionStatus.FAILED);
  unsure(verify(sample(true,900,700),sample(false)),"already_satisfied");
  assert.equal(verifyBrowserViewportSize(sample(true,800.25,600.5),sample(false,900.5,700.75),{width:900.5,height:700.75},window).status,
    EnvironmentActionStatus.SUCCEEDED);
});
test("viewport readback refuses unknown/fallback geometry, changed visual scale, coordinate frames and ambiguous evidence",()=>{
  const b=sample(true),a=sample(false);
  for(const patch of [{viewportSampleKind:"cssLayoutViewport"},{viewportSampleKind:undefined},{viewportScale:undefined},
    {viewportScale:null},{viewportScale:0},{viewportScale:NaN},{viewportScale:Infinity},{viewportScale:"1"},{viewportScale:101}]) {
    assert.equal(projectBrowserViewportSize(meta(a,patch)),null);
    unsure(verify(b,meta(a,patch)),"geometry_unavailable");
  }
  unsure(verify(b,meta(a,{viewportScale:2})),"frame_changed");
  for(const frame of [
    {...a.frames[0],frameId:"viewport:other-tab"},
    {...a.frames[0],space:CoordinateSpace.SCREEN},
    {...a.frames[0],unit:CoordinateUnit.DIP},
    {...a.frames[0],origin:CoordinateOrigin.CENTER},
    {...a.frames[0],xAxis:AxisDirection.POSITIVE_LEFT},
    {...a.frames[0],yAxis:AxisDirection.POSITIVE_UP},
    {...a.frames[0],scaleFactor:2},
    {...a.frames[0],screenOffsetX:0,screenOffsetY:0},
    {...a.frames[0],width:0},{...a.frames[0],height:100001},
  ]) unsure(verify(b,{...a,frames:[frame] as typeof a.frames}),"geometry_unavailable");
  unsure(verify(b,{...a,frames:[]}),"geometry_unavailable");
  unsure(verify(b,{...a,frames:[a.frames[0],a.frames[0]]}),"geometry_unavailable");
  for(const evidence of [[],[...a.evidence,...a.evidence],a.evidence.map(e=>({...e,reference:"other"})),
    a.evidence.map(e=>({...e,source:EvidenceSource.EVENT})),a.evidence.map(e=>({...e,capturedAt:b.capturedAt}))]) {
    unsure(verify(b,{...a,evidence}),"structural_evidence_missing");
  }
  unsure(verify(b,meta(a,{viewportUnits:"physical_pixels"})),"structural_evidence_missing");
  unsure(verify(b,meta(a,{source:"custom"})),"structural_evidence_missing");
  unsure(verify({...b,adapterId:"fake"}, {...a,adapterId:"fake"}),"structural_evidence_missing");
});
test("viewport verification cannot cross scopes or document/origin boundaries, or reuse stale observations",()=>{
  const b=sample(true),a=sample(false);
  unsure(verify(b,{...a,adapterId:"fake"}),"scope_mismatch");
  unsure(verify(b,{...a,environmentId:"other-tab"}),"scope_mismatch");
  unsure(verify(b,meta(a,{documentIdentity:"b".repeat(64)})),"document_changed_or_unknown");
  unsure(verify(meta(b,{documentIdentity:undefined}),meta(a,{documentIdentity:undefined})),"document_changed_or_unknown");
  unsure(verify(b,meta(a,{pageOrigin:"http://other.invalid"})),"origin_changed_or_unknown");
  for(const pageOrigin of ["https://fixture.invalid/path?private=yes","file://",undefined,"https://fixture.invalid/"]) {
    unsure(verify(meta(b,{pageOrigin}),meta(a,{pageOrigin})),"origin_changed_or_unknown");
  }
  unsure(verify(b,{...a,observationId:b.observationId}),"stale_or_unordered_observation");
  unsure(verify(b,{...a,capturedAt:b.capturedAt}),"stale_or_unordered_observation");
  unsure(verify(b,{...a,capturedAt:new Date(at+100).toISOString()}),"stale_or_unordered_observation");
  unsure(verify({...b,capturedAt:new Date(at-60_001).toISOString()},a),"stale_or_unordered_observation");
  unsure(verify(b,a,expected,{...window,completedAtMs:at-1}),"invalid_time_window");
  unsure(verify(b,a,expected,{...window,actionId:"bad\u200d"}),"invalid_input");
  for(const width of [0,-1,NaN,Infinity,100001]) unsure(verify(b,a,{...expected,width}),"invalid_input");
});
