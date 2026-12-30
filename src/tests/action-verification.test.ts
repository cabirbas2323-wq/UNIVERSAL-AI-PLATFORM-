import assert from "node:assert/strict";
import test from "node:test";
import { CoordinateFrame, CoordinateSpace, CoordinateUnit } from "../environment/coordinates.js";
import { EnvironmentActionStatus, EvidenceSource, type EnvironmentObservation } from "../environment/models.js";
import { verifyStructuralAction, type StructuralExpectation } from "../environment/action-verification.js";

const start = Date.parse("2026-01-01T00:00:10Z");
const window = { actionId: "local-action-1", startedAtMs: start, completedAtMs: start + 100, verifiedAtMs: start + 200 };
const visibility: StructuralExpectation = { kind: "visibility", elementId: "opaque-1", expected: true };
const moving: StructuralExpectation = { kind: "position_changed", elementId: "opaque-1", minDistance: 5 };
function observation(before: boolean, patch: Partial<EnvironmentObservation> = {}): EnvironmentObservation {
  const capturedAt = new Date(before ? start - 100 : start + 150).toISOString();
  return {
    observationId: before ? "before" : "after", adapterId: "fake-adapter", environmentId: "fake-env", capturedAt,
    frames: [new CoordinateFrame({ frameId: "viewport", space: CoordinateSpace.VIEWPORT, width: 800, height: 600,
      screenOffsetX: null, screenOffsetY: null })],
    elements: [{ elementId: "opaque-1", role: "button", visible: !before, enabled: !before,
      frameId: "viewport", bounds: { x: before ? 1 : 4, y: before ? 2 : 6, width: 20, height: 10 },
      label: "secret label", attributes: { value: "private raw text" } }],
    events: [], evidence: [{ source: EvidenceSource.STRUCTURAL, capturedAt, description: "trusted adapter evidence" }],
    metadata: { pageOrigin: "https://example.invalid", pageTitle: "private page title" },
    ...patch,
  };
}
function changed(before: boolean, element: Partial<EnvironmentObservation["elements"][number]>): EnvironmentObservation {
  const o = observation(before);
  return { ...o, elements: [{ ...o.elements[0], ...element }] };
}
function verify(before = observation(true), after = observation(false), expectation = visibility) {
  return verifyStructuralAction(before, after, expectation, window);
}
function assertUnverified(result: ReturnType<typeof verify>, reason: string) {
  assert.equal(result.status, EnvironmentActionStatus.UNVERIFIED);
  assert.equal(result.reason, reason);
  assert.equal(result.evidenceRef, null);
}

test("visibility transition yields deterministic digest without private data", () => {
  const result = verify();
  assert.equal(result.status, EnvironmentActionStatus.SUCCEEDED);
  assert.match(result.evidenceRef!, /^structural:v1:sha256:[0-9a-f]{64}$/);
  assert.deepEqual(result, verify());
  const redacted = changed(false, { label: "other secret", attributes: { value: "different value" } });
  assert.deepEqual(result, verify(observation(true), redacted));
  assert.doesNotMatch(JSON.stringify(result), /secret|private|https:/);
  assert.notEqual(verifyStructuralAction(observation(true), observation(false), visibility, { ...window, actionId: "different" }).evidenceRef, result.evidenceRef);
});
test("hidden and enabled transitions require both explicit booleans", () => {
  const hidden: StructuralExpectation = { kind: "visibility", elementId: "opaque-1", expected: false };
  assert.equal(verify(changed(true, { visible: true }), changed(false, { visible: false }), hidden).status, EnvironmentActionStatus.SUCCEEDED);
  const enabled: StructuralExpectation = { kind: "enabled", elementId: "opaque-1", expected: true };
  assert.equal(verify(observation(true), observation(false), enabled).status, EnvironmentActionStatus.SUCCEEDED);
  assertUnverified(verify(changed(true, { enabled: undefined }), observation(false), enabled), "state_unreported");
  assertUnverified(verify(observation(true), changed(false, { visible: null })), "state_unreported");
});
test("same state already meeting goal is not success; contrary state is failed", () => {
  assertUnverified(verify(changed(true, { visible: true })), "already_satisfied");
  const result = verify(observation(true), changed(false, { visible: false }));
  assert.equal(result.status, EnvironmentActionStatus.FAILED);
  assert.equal(result.reason, "postcondition_not_met");
  assert.ok(result.evidenceRef);
});
test("absence and duplicate identities never prove hidden, even with nontruncated metadata", () => {
  const missing = observation(false, { elements: [], metadata: { pageOrigin: "https://example.invalid", elementsTruncated: false } });
  assertUnverified(verify(observation(true), missing, { kind: "visibility", elementId: "opaque-1", expected: false }), "target_missing_or_ambiguous");
  const actual = observation(false);
  assertUnverified(verify(observation(true), { ...actual, elements: [actual.elements[0], actual.elements[0]] }), "target_missing_or_ambiguous");
  assertUnverified(verify(observation(true), changed(false, { role: "textbox" })), "identity_mismatch");
});
test("adapter, target environment and navigation-origin mismatch fail closed", () => {
  assertUnverified(verify(observation(true), observation(false, { adapterId: "other" })), "scope_mismatch");
  assertUnverified(verify(observation(true), observation(false, { environmentId: "other" })), "scope_mismatch");
  assertUnverified(verify(observation(true), observation(false, { metadata: { pageOrigin: "https://other.invalid" } })), "origin_changed_or_unknown");
  assertUnverified(verify(observation(true), observation(false, { metadata: {} })), "origin_changed_or_unknown");
});
test("invalid, stale, pre-completion and replayed timestamps fail closed", () => {
  assertUnverified(verifyStructuralAction(observation(true), observation(false), visibility, { ...window, completedAtMs: start - 1 }), "invalid_time_window");
  assertUnverified(verifyStructuralAction(observation(true), observation(false), visibility, { ...window, verifiedAtMs: start + 70_000 }), "invalid_time_window");
  assertUnverified(verify(observation(true, { capturedAt: new Date(start - 60_001).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true, { capturedAt: new Date(start).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true), observation(false, { capturedAt: new Date(start + 99).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true), observation(false, { capturedAt: new Date(start + 201).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true), observation(false, { observationId: "before" })), "stale_or_unordered_observation");
});
test("fresh structural evidence rather than visual or stale evidence is required", () => {
  const o = observation(false);
  assertUnverified(verify(observation(true), { ...o, evidence: [{ ...o.evidence[0], source: EvidenceSource.VISUAL }] }), "structural_evidence_missing");
  assertUnverified(verify(observation(true, { evidence: [] }), o), "structural_evidence_missing");
  assertUnverified(verify(observation(true), { ...o, evidence: [{ ...o.evidence[0], capturedAt: new Date(start - 1).toISOString() }] }), "structural_evidence_missing");
});
test("position change uses identical explicit local coordinate frame and minimum distance", () => {
  assert.equal(verify(observation(true), observation(false), moving).status, EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(observation(true), observation(false), { ...moving, minDistance: 6 }).status, EnvironmentActionStatus.FAILED);
  assertUnverified(verify(observation(true), observation(false), { ...moving, minDistance: NaN }), "invalid_input");
  assertUnverified(verify(observation(true), changed(false, { bounds: null }), moving), "geometry_unavailable");
  assertUnverified(verify(observation(true), changed(false, { bounds: { x: 4, y: 6, width: 0, height: 10 } }), moving), "geometry_unavailable");
});
test("frame resize, offset or scale changes cannot prove position change", () => {
  const af = observation(false).frames[0];
  for (const change of [{ width: 801 }, { scaleFactor: 2 }, { screenOffsetX: 10, screenOffsetY: 10 }]) {
    assertUnverified(verify(observation(true), observation(false, { frames: [new CoordinateFrame({ ...af, ...change })] }), moving), "frame_changed");
  }
  assertUnverified(verify(observation(true), observation(false, { frames: [af, af] }), moving), "geometry_unavailable");
  assertUnverified(verify(observation(true), changed(false, { frameId: "other" }), moving), "frame_changed");
  assertUnverified(verify(observation(true), observation(false, { frames: [new CoordinateFrame({ ...af, space: CoordinateSpace.GAME_WORLD, unit: CoordinateUnit.WORLD })] }), moving), "geometry_unavailable");
});

test("action verification refuses same-origin document replacement and unknown identity", () => {
  const a = observation(true,{metadata:{pageOrigin:"https://example.invalid",documentIdentity:"a".repeat(64)}});
  for(const documentIdentity of ["b".repeat(64), undefined, "bad"]) {
    const b = observation(false,{metadata:{pageOrigin:"https://example.invalid",documentIdentity}});
    assertUnverified(verify(a,b), "document_changed_or_unknown");
  }
});

const worldMoving:StructuralExpectation={kind:"world_position_changed",elementId:"opaque-1",minDistance:13};
function worldObservation(before:boolean,x:number,y:number,z:number,worldIdentity:unknown="a".repeat(64)):EnvironmentObservation {
  return {...observation(before),frames:[],metadata:{worldIdentity},elements:[{
    elementId:"opaque-1",role:"player",worldGeometry3D:{frameId:"world",basis:"right_handed_y_up",unit:"world",bounds:{x,y,z,width:1,height:2,depth:3}},
    label:"secret world label",
  }]};
}
test("3D position threshold verifies only same-world finite AABB displacement",()=>{
  const first=worldObservation(true,0,0,0),after=worldObservation(false,3,4,12);
  const result=verify(first,after,worldMoving);
  assert.equal(result.status,EnvironmentActionStatus.SUCCEEDED);
  assert.match(result.evidenceRef!,/^structural:v1:sha256:/);
  assert.equal(verify(first,after,{...worldMoving,minDistance:14}).status,EnvironmentActionStatus.FAILED);
  assert.equal(verify(first,after,{...worldMoving,minDistance:NaN}).reason,"invalid_input");
  assert.doesNotMatch(JSON.stringify(result),/secret|a{64}/);
  assertUnverified(verify(first,after,moving),"geometry_unavailable");
});
test("3D verification refuses replacement world, missing identity, changed frame and resized bounds",()=>{
  const first=worldObservation(true,0,0,0);
  const after=worldObservation(false,3,4,12);
  for(const identity of [undefined,null,"b".repeat(64),"invalid"]){
    assertUnverified(verify(first,{...after,metadata:{worldIdentity:identity}},worldMoving),"world_changed_or_unknown");
  }
  const e=after.elements[0],g=e.worldGeometry3D!;
  const next=(geometry:typeof g | null):EnvironmentObservation=>({...after,elements:[{...e,worldGeometry3D:geometry}]});
  assertUnverified(verify(first,next({...g,frameId:"other"}),worldMoving),"frame_changed");
  assertUnverified(verify(first,next({...g,bounds:{...g.bounds,width:2}}),worldMoving),"world_bounds_changed");
  assertUnverified(verify(first,next({...g,bounds:{...g.bounds,z:Infinity}}),worldMoving),"geometry_unavailable");
  assertUnverified(verify(first,next(null),worldMoving),"geometry_unavailable");
  assertUnverified(verify({...observation(true),metadata:{worldIdentity:"a".repeat(64)}},{...observation(false),metadata:{worldIdentity:"b".repeat(64)}}),"world_changed_or_unknown");
});
test("host-owned game-state API evidence needs exact 3D scope and advancing tick",()=>{
  const api=(before:boolean,tick:number)=>{const o=worldObservation(before,0,0,before?0:13);return {
    ...o,adapterId:"game-state-3d",metadata:{...o.metadata,gameDimension:"3d",gameTick:tick},
    evidence:[{...o.evidence[0],source:EvidenceSource.API}],
  };};
  assert.equal(verify(api(true,1),api(false,2),worldMoving).status,EnvironmentActionStatus.SUCCEEDED);
  assertUnverified(verify(api(true,2),api(false,2),worldMoving),"stale_or_unordered_observation");
  assertUnverified(verify(api(true,3),api(false,2),worldMoving),"stale_or_unordered_observation");
  const after=api(false,2);
  assertUnverified(verify(api(true,1),{...after,metadata:{...after.metadata,gameDimension:"2d"}},worldMoving),"structural_evidence_missing");
  assertUnverified(verify({...api(true,1),adapterId:"untrusted-api"},{...after,adapterId:"untrusted-api"},worldMoving),"structural_evidence_missing");
});

const worldMoving2D:StructuralExpectation={kind:"world_position_changed_2d",elementId:"opaque-1",minDistance:5};
function world2DObservation(before:boolean,tick=before?1:2):EnvironmentObservation {
  const o=observation(before);
  return {...o,adapterId:"game-state-2d",
    frames:[new CoordinateFrame({frameId:"world-2d",space:CoordinateSpace.GAME_WORLD,width:100,height:100})],
    elements:[{elementId:"opaque-1",role:"player",frameId:"world-2d",bounds:{x:before?0:3,y:before?0:4,width:2,height:3}}],
    metadata:{worldIdentity:"a".repeat(64),gameDimension:"2d",gameTick:tick},
    evidence:[{...o.evidence[0],source:EvidenceSource.API}]};
}
test("2D movement uses exact world units and own API evidence, not viewport or 3D",()=>{
  const b=world2DObservation(true),a=world2DObservation(false);
  assert.equal(verify(b,a,worldMoving2D).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(b,a,{...worldMoving2D,minDistance:6}).status,EnvironmentActionStatus.FAILED);
  assertUnverified(verify(b,a,moving),"structural_evidence_missing");
  assertUnverified(verify(b,a,worldMoving),"structural_evidence_missing");
  assertUnverified(verify(b,world2DObservation(false,1),worldMoving2D),"stale_or_unordered_observation");
  assertUnverified(verify(b,{...a,metadata:{...a.metadata,worldIdentity:"b".repeat(64)}},worldMoving2D),"world_changed_or_unknown");
  assertUnverified(verify(b,{...a,evidence:[{...a.evidence[0],source:EvidenceSource.STRUCTURAL}]},worldMoving2D),"structural_evidence_missing");
  assertUnverified(verify(b,{...a,metadata:{...a.metadata,gameDimension:"3d"}},worldMoving2D),"structural_evidence_missing");
});
test("2D movement rejects mixed, missing, resized and ambiguous geometry",()=>{
  const b=world2DObservation(true),a=world2DObservation(false),frame=a.frames[0],e=a.elements[0];
  for(const frames of [
    [],[frame,frame],[new CoordinateFrame({...frame,space:CoordinateSpace.VIEWPORT,unit:CoordinateUnit.PIXEL})],
    [new CoordinateFrame({...frame,scaleFactor:2})],
  ])assertUnverified(verify(b,{...a,frames},worldMoving2D),"geometry_unavailable");
  assertUnverified(verify(b,{...a,frames:[new CoordinateFrame({...frame,width:101})]},worldMoving2D),"frame_changed");
  assertUnverified(verify(b,{...a,elements:[{...e,bounds:{...e.bounds!,width:3}}]},worldMoving2D),"world_bounds_changed");
  assertUnverified(verify(b,{...a,elements:[{...e,bounds:{...e.bounds!,x:Infinity}}]},worldMoving2D),"geometry_unavailable");
  assertUnverified(verify(b,{...a,elements:[{...e,worldGeometry3D:{frameId:"mixed",basis:"right_handed_y_up",unit:"world",bounds:{x:0,y:0,z:0,width:1,height:1,depth:1}}}]},worldMoving2D),"geometry_unavailable");
});

test("local movement cannot be verified from a relocated resize or a mixed world rectangle", () => {
  assertUnverified(verify(observation(true), changed(false, {
    bounds: { x: 80, y: 90, width: 90, height: 75 },
  }), moving), "local_bounds_changed");
  assertUnverified(verify(observation(true), changed(false, {
    worldGeometry3D: { basis: "right_handed_y_up", unit: "world", frameId: "world",
      bounds: { x: 0, y: 0, z: 0, width: 1, height: 1, depth: 1 } },
  }), moving), "geometry_unavailable");
});

test("trusted host application samples verify explicit application conditions but not generic structural ones",async()=>{
  const {HostApplicationAdapter}=await import("../adapters/host-application.js");
  let now=start-100, revision=1, x=0, enabled=false;
  let sharing=0;
  const adapter=new HostApplicationAdapter({
    adapterId:"fixture-app",environmentId:"fixture-view",now:()=>now,
    authorize:actor=>actor==="owner",canShareEntity:()=>true,sharingRevision:()=>sharing,
    readState:()=>({schemaVersion:1,environmentId:"fixture-view",instanceId:"view-one",revision,
      capturedAt:new Date(now).toISOString(),frame:{width:100,height:100,unit:CoordinateUnit.DIP},
      elements:[{id:"control",role:"button",visible:true,enabled,bounds:{x,y:0,width:10,height:10}}]}),
  });
  const req={environmentId:"fixture-view",requestedBy:"owner"};
  const before=await adapter.observe(req);
  const elementId=before.elements[0].elementId;
  now=start+150; revision=2;x=6;enabled=true;
  const after=await adapter.observe(req);
  const appMove:StructuralExpectation={kind:"application_position_changed",elementId,minDistance:5};
  assert.equal(verifyStructuralAction(before,after,appMove,window).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verifyStructuralAction(before,after,{...appMove,minDistance:7},window).status,EnvironmentActionStatus.FAILED);
  assert.equal(verifyStructuralAction(before,after,{kind:"application_enabled",elementId,expected:true},window).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verifyStructuralAction(before,after,{kind:"position_changed",elementId,minDistance:5},window).reason,"structural_evidence_missing");
  assert.equal(verifyStructuralAction(before,{...after,evidence:[{...after.evidence[0],reference:"other"}]},appMove,window).reason,"structural_evidence_missing");
  assert.equal(verifyStructuralAction(before,{...after,evidence:[{...after.evidence[0],reference:before.evidence[0].reference}]},appMove,window).reason,"stale_or_unordered_observation");
  sharing++; now=start+160; revision++;
  const changedPermission=await adapter.observe(req);
  assertUnverified(verifyStructuralAction(before,changedPermission,appMove,window),"document_changed_or_unknown");
});

const checkedId = "cdp:" + "a".repeat(64);
const checked: StructuralExpectation = { kind:"browser_checked", elementId:checkedId, expected:true };
function checkObservation(before:boolean, state?:string, role="checkbox"):EnvironmentObservation {
  const sample=observation(before);
  return {...sample,adapterId:"chromium-cdp-browser",
    metadata:{...sample.metadata,documentIdentity:"b".repeat(64),source:"chrome-devtools-protocol"},
    elements:[{...sample.elements[0],elementId:checkedId,role,attributes:{value:"private raw text",...(state===undefined?{}:{checked:state})}}],
    evidence:sample.evidence.map(e=>({...e,reference:sample.environmentId}))};
}
test("Chromium checkbox/radio/switch checked transitions require explicit AX state and evidence",()=>{
  for(const role of ["checkbox","switch","radio","menuitemcheckbox","menuitemradio"]) {
    const before=checkObservation(true,"false",role),after=checkObservation(false,"true",role);
    const success=verify(before,after,checked);
    assert.equal(success.status,EnvironmentActionStatus.SUCCEEDED);
    assert.match(success.evidenceRef!,/^structural:v1:sha256:[a-f0-9]{64}$/);
    assert.deepEqual(success,verify(before,after,checked));
    assert.doesNotMatch(JSON.stringify(success),/private|secret|example/);
    assertUnverified(verify(checkObservation(true,"true",role),after,checked),"already_satisfied");
    assert.equal(verify(before,checkObservation(false,"false",role),checked).status,EnvironmentActionStatus.FAILED);
    assert.equal(verify(checkObservation(true,"true",role),checkObservation(false,"false",role),{...checked,expected:false}).status,EnvironmentActionStatus.SUCCEEDED);
  }
  assert.equal(verify(checkObservation(true,"mixed"),checkObservation(false,"true"),checked).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(checkObservation(true,"false"),checkObservation(false,"mixed"),checked).status,EnvironmentActionStatus.FAILED);
  assertUnverified(verify(checkObservation(true,"mixed","switch"),checkObservation(false,"true","switch"),checked),"state_unreported");
  for(const bad of [undefined,"TRUE","0","1","yes","secret"]) {
    assertUnverified(verify(checkObservation(true,bad),checkObservation(false,"true"),checked),"state_unreported");
    assertUnverified(verify(checkObservation(true,"false"),checkObservation(false,bad),checked),"state_unreported");
  }
  assertUnverified(verify(checkObservation(true,"false","button"),checkObservation(false,"true","button"),checked),"state_unreported");
  const b=checkObservation(true,"false"),a=checkObservation(false,"true");
  assertUnverified(verify(b,{...a,elements:[a.elements[0],a.elements[0]]},checked),"target_missing_or_ambiguous");
  assertUnverified(verify(b,{...a,metadata:{...a.metadata,documentIdentity:"c".repeat(64)}},checked),"document_changed_or_unknown");
  assertUnverified(verify({...b,metadata:{...b.metadata,documentIdentity:undefined}},{...a,metadata:{...a.metadata,documentIdentity:undefined}},checked),"state_unreported");
  assertUnverified(verify(b,{...a,evidence:a.evidence.map(e=>({...e,reference:"not-this-target"}))},checked),"state_unreported");
  assertUnverified(verify(b,{...a,metadata:{...a.metadata,source:"custom"}},checked),"state_unreported");
  const wrongOrigin="https://example.invalid/path?private=1";
  assertUnverified(verify({...b,metadata:{...b.metadata,pageOrigin:wrongOrigin}},{...a,metadata:{...a.metadata,pageOrigin:wrongOrigin}},checked),"state_unreported");
  assertUnverified(verify({...b,adapterId:"other"},{...a,adapterId:"other"},checked),"state_unreported");
  const inherited=Object.create({checked:"true"}) as Record<string,string>;
  assertUnverified(verify(b,{...a,elements:[{...a.elements[0],attributes:inherited}]},checked),"state_unreported");
});
