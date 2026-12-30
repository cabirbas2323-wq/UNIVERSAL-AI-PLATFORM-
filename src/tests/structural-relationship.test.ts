import assert from "node:assert/strict";
import test from "node:test";
import {CoordinateFrame,CoordinateSpace,CoordinateUnit,CoordinateOrigin,AxisDirection,EvidenceSource,
  deriveStructuralRelationship,type EnvironmentObservation,type Rect,type StructuralRelationshipScope} from "../environment/sdk.js";
const capturedAt="2026-12-30T10:00:00.000Z",nowMs=Date.parse(capturedAt);
const scope:StructuralRelationshipScope={adapterId:"fixture-adapter",environmentId:"fixture-environment",referenceElementId:"ref",targetElementId:"target",nowMs};
const frame=new CoordinateFrame({frameId:"same",space:CoordinateSpace.VIEWPORT,width:200,height:100});
function sample(a:Rect={x:10,y:10,width:20,height:20},b:Rect={x:40,y:35,width:10,height:10},f=frame):EnvironmentObservation{
  return {observationId:"fixture-observation",adapterId:scope.adapterId,environmentId:scope.environmentId,capturedAt,
    frames:[f],elements:[{elementId:"ref",role:"object",frameId:f.frameId,bounds:a},
      {elementId:"target",role:"object",frameId:f.frameId,bounds:b}],events:[],metadata:{},
    evidence:[{source:EvidenceSource.STRUCTURAL,capturedAt,description:"synthetic"}]};
}
function derived(observation:EnvironmentObservation,selection=scope){
  const result=deriveStructuralRelationship(observation,selection);
  assert.equal(result.status,"derived");
  assert.equal(result.grade,"derived");assert.match(result.evidenceRef,/^structural-relation:v1:sha256:[a-f0-9]{64}$/);
  return result;
}
function unknown(observation:EnvironmentObservation,reason:string,selection=scope){
  const result=deriveStructuralRelationship(observation,selection);
  assert.equal(result.status,"unknown");assert.equal(result.grade,"unknown");assert.equal(result.reason,reason);
  assert.equal(result.evidenceRef,null);assert.equal(result.relationship,null);
}
test("ordered target minus reference center and nearest rectangle distances in same local frame",()=>{
  const raw=sample(),first=derived(raw),r=first.relationship;
  assert.deepEqual(r,{frameId:"same",space:CoordinateSpace.VIEWPORT,unit:CoordinateUnit.PIXEL,
    centerDelta:{x:25,y:20},centerDistance:Math.hypot(25,20),axisGap:{x:10,y:5},
    horizontal:"right",vertical:"below",rectangleDistance:Math.hypot(10,5),intersection:"disjoint"});
  const inverse=derived(raw,{...scope,referenceElementId:"target",targetElementId:"ref"}).relationship;
  assert.deepEqual(inverse.centerDelta,{x:-25,y:-20});
  assert.deepEqual(inverse.axisGap,{x:-10,y:-5});assert.equal(inverse.horizontal,"left");assert.equal(inverse.vertical,"above");
  assert.equal(inverse.rectangleDistance,r.rectangleDistance);assert.equal(inverse.centerDistance,r.centerDistance);
  assert.equal(first.evidenceRef,derived(raw).evidenceRef);
  assert.notEqual(first.evidenceRef,derived({...raw,observationId:"fresh-id"}).evidenceRef);
});
test("center-origin, reversed axes and logical DIP remain independent of physical scale/offset",()=>{
  const reversed=new CoordinateFrame({frameId:"reversed",space:CoordinateSpace.WINDOW,width:200,height:100,
    unit:CoordinateUnit.DIP,origin:CoordinateOrigin.CENTER,xAxis:AxisDirection.POSITIVE_LEFT,yAxis:AxisDirection.POSITIVE_UP,
    scaleFactor:2,screenOffsetX:42,screenOffsetY:52});
  const raw=sample({x:20,y:10,width:10,height:10},{x:-20,y:-10,width:10,height:10},reversed);
  const r=derived(raw).relationship;
  assert.equal(r.unit,CoordinateUnit.DIP);assert.deepEqual(r.centerDelta,{x:40,y:20});assert.deepEqual(r.axisGap,{x:30,y:10});
  assert.equal(r.horizontal,"right");assert.equal(r.vertical,"below");
});
test("exact bounding-box edge/corner touch, overlap and directional containment only",()=>{
  const ref={x:10,y:10,width:20,height:20};
  const cases=[
    [{x:30,y:15,width:10,height:10},"touching","right","overlapping_axis"],
    [{x:30,y:30,width:10,height:10},"touching","right","below"],
    [{x:20,y:20,width:20,height:20},"overlapping","overlapping_axis","overlapping_axis"],
    [{x:10,y:12,width:20,height:10},"reference_contains_target","overlapping_axis","overlapping_axis"],
    [{x:5,y:5,width:30,height:30},"target_contains_reference","overlapping_axis","overlapping_axis"],
    [{...ref},"equal","overlapping_axis","overlapping_axis"],
  ] as const;
  for(const [target,intersection,horizontal,vertical] of cases){
    const r=derived(sample(ref,target)).relationship;
    assert.equal(r.intersection,intersection);assert.equal(r.horizontal,horizontal);assert.equal(r.vertical,vertical);
    assert.equal(r.rectangleDistance,0);
  }
});
test("stale/future/foreign/missing/mixed/duplicate/clipped geometry fail closed",()=>{
  const raw=sample();
  unknown(raw,"stale_observation",{...scope,nowMs:nowMs+5001});
  unknown(raw,"future_observation",{...scope,nowMs:nowMs-1});
  unknown(raw,"scope_mismatch",{...scope,adapterId:"other"});
  unknown(raw,"scope_mismatch",{...scope,environmentId:"other"});
  unknown(raw,"invalid_selection",{...scope,targetElementId:"ref"});
  unknown(raw,"invalid_selection",{...scope,selector:"never allowed"} as StructuralRelationshipScope);
  unknown(raw,"element_unobserved",{...scope,targetElementId:"missing"});
  unknown({...raw,elements:[...raw.elements,raw.elements[0]]},"ambiguous_identity");
  unknown({...raw,frames:[frame,frame]},"ambiguous_identity");
  unknown({...raw,frames:[]},"geometry_unavailable");
  const other=new CoordinateFrame({...frame,frameId:"other"});
  unknown({...raw,frames:[frame,other],elements:[raw.elements[0],{...raw.elements[1],frameId:other.frameId}]},"different_frame");
  unknown(sample(undefined,{x:195,y:10,width:10,height:10}),"clipped_or_outside");
  unknown(sample(undefined,{x:250,y:10,width:10,height:10}),"clipped_or_outside");
  unknown(sample(undefined,{x:20,y:10,width:0,height:10}),"geometry_unavailable");
  unknown(sample(undefined,{x:20,y:10,width:-1,height:10}),"geometry_unavailable");
  unknown(sample(undefined,{x:Infinity,y:10,width:20,height:10}),"geometry_unavailable");
  const {xAxis,...malformed}=frame;
  unknown({...raw,frames:[malformed as CoordinateFrame]},"geometry_unavailable");
  unknown({...raw,frames:[{...frame,width:1e10} as CoordinateFrame]},"geometry_unavailable");
  const world=new CoordinateFrame({frameId:"world",space:CoordinateSpace.GAME_WORLD,unit:CoordinateUnit.WORLD,width:200,height:100});
  unknown(sample(undefined,undefined,world),"geometry_unavailable");
  unknown({...raw,elements:[raw.elements[0],{...raw.elements[1],worldGeometry3D:{frameId:"world",basis:"right_handed_y_up",unit:"world",
    bounds:{x:0,y:0,z:0,width:1,height:1,depth:1}}}]},"geometry_unavailable");
  unknown({...raw,evidence:[{...raw.evidence[0],source:EvidenceSource.VISUAL}]},"structural_evidence_unavailable");
  unknown({...raw,evidence:[{...raw.evidence[0],capturedAt:new Date(nowMs-1).toISOString()}]},"structural_evidence_unavailable");
});
test("uses selected numbers only; no labels, unselected bounds, attributes, event or visual data",()=>{
  const raw=sample();
  const poison=()=>{throw new Error("private text");};
  Object.defineProperty(raw.elements[0],"label",{get:poison});
  Object.defineProperty(raw.elements[1],"attributes",{get:poison});
  const unused={elementId:"private-unselected",role:"status"};
  Object.defineProperty(unused,"bounds",{get:poison});
  raw.elements.push(unused);
  Object.defineProperty(raw,"events",{get:poison});
  Object.defineProperty(raw.evidence[0],"description",{get:poison});
  const out=derived(raw);
  assert.doesNotMatch(JSON.stringify(out),/private text|private-unselected|visibility|occlusion|click/);
});
