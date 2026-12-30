import assert from "node:assert/strict";
import test from "node:test";
import {GameStateAdapter,verifyGameWorldDestination,verifyStructuralAction,EnvironmentActionStatus,
  type EnvironmentObservation,type GameWorldDestinationExpectation,type ActionVerificationWindow} from "../environment/sdk.js";
const at=Date.parse("2026-12-30T00:00:10.000Z");
const span:ActionVerificationWindow={actionId:"fixture-world-destination",startedAtMs:at,completedAtMs:at+100,verifiedAtMs:at+200};
const environmentId="destination-fixture";
function raw(before:boolean,three:boolean,tick:number,x:number,y:number,z:number){
  return {schemaVersion:three?2:1,environmentId,instanceId:"PRIVATE-WORLD",paused:false,tick,truncated:false,
    capturedAt:new Date(before?at-100:at+150).toISOString(),
    ...(three?{basis:"right_handed_y_up"}:{width:50,height:40}),
    entities:[{id:"PRIVATE-ENTITY",role:"player",x,y,width:2,height:4,...(three?{z,depth:2}:{}),privateName:"PRIVATE-NAME"}],events:[]};
}
type Pair={before:EnvironmentObservation;after:EnvironmentObservation};
async function pair(three=false,from=[2,3,8],to=[5,3,14],firstTick=1,secondTick=2,
  patchBefore:Record<string,unknown>={},patchAfter:Record<string,unknown>={}):Promise<Pair>{
  let payload:unknown={...raw(true,three,firstTick,from[0],from[1],from[2]),...patchBefore};
  const adapter=new GameStateAdapter({environmentId,dimension:three?"3d":"2d",readState:async()=>payload,
    authorize:actor=>actor==="owner",now:()=>span.verifiedAtMs});
  const request={environmentId,requestedBy:"owner"};
  const before=await adapter.observe(request);
  payload={...raw(false,three,secondTick,to[0],to[1],to[2]),...patchAfter};
  const after=await adapter.observe(request);
  return {before,after};
}
function target(p:Pair,three=false):GameWorldDestinationExpectation{
  return three?{dimension:"3d",elementId:p.before.elements[0].elementId,anchor:"aabb_min",x:5,y:3,z:14,tolerance:0}:
    {dimension:"2d",elementId:p.before.elements[0].elementId,anchor:"aabb_min",x:5,y:3,tolerance:0};
}
const verify=(p:Pair,e:GameWorldDestinationExpectation=target(p),window=span)=>verifyGameWorldDestination(p.before,p.after,e,window);
function unsure(result:ReturnType<typeof verify>,reason:string){assert.deepEqual(result,{status:EnvironmentActionStatus.UNVERIFIED,reason,evidenceRef:null});}

test("2D world arrival differs from displacement: exact anchor, center, explicit tolerance, direction and overshoot",async()=>{
  const p=await pair(),e=target(p);
  const result=verify(p,e);assert.equal(result.status,EnvironmentActionStatus.SUCCEEDED);
  assert.match(result.evidenceRef!,/^structural:v1:sha256:[a-f0-9]{64}$/);assert.deepEqual(result,verify(p,e));
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE-|destination-fixture|game-sample/);
  assert.notEqual(result.evidenceRef,verify(p,e,{...span,actionId:"other-action"}).evidenceRef);
  assert.equal(verify(p,{...e,anchor:"aabb_center",x:6,y:5}).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(p,{...e,x:-1}).status,EnvironmentActionStatus.FAILED); // opposite direction with equal displacement
  assert.equal(verify(p,{...e,x:4,tolerance:0.5}).status,EnvironmentActionStatus.FAILED); // overshot
  assert.equal(verify(p,{...e,x:4,tolerance:1}).status,EnvironmentActionStatus.SUCCEEDED); // explicit boundary
  assert.equal(verify(p,{...e,x:4.2,y:3.8,tolerance:1}).status,EnvironmentActionStatus.FAILED); // Euclidean, not per axis
  assert.equal(verifyStructuralAction(p.before,p.after,{kind:"world_position_changed_2d",elementId:e.elementId,minDistance:3},span).status,EnvironmentActionStatus.SUCCEEDED);
  const approx=await pair(false,[2,3,8],[5.0001,3,14]);
  assert.equal(verify(approx,{...target(approx),tolerance:0.001}).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(approx).status,EnvironmentActionStatus.FAILED);
  unsure(verify(p,{...e,x:3,y:3,tolerance:2}),"already_satisfied");
  assert.equal(verify(p,{...e,x:2,y:3,tolerance:0}).status,EnvironmentActionStatus.FAILED);
});
test("3D world destination uses the reported right-handed world AABB anchor without flattening into 2D",async()=>{
  const p=await pair(true,[-2,0,8],[-2,0,14]),e={...target(p,true),dimension:"3d" as const,x:-2,y:0,z:14};
  assert.equal(verify(p,e).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(p,{...e,anchor:"aabb_center",x:-1,y:2,z:15}).status,EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(p,{...e,z:2}).status,EnvironmentActionStatus.FAILED);
  assert.equal(verify(p,{...e,z:11,tolerance:0.01}).status,EnvironmentActionStatus.FAILED);
  assert.equal(verifyStructuralAction(p.before,p.after,{kind:"world_position_changed",elementId:e.elementId,minDistance:6},span).status,EnvironmentActionStatus.SUCCEEDED);
  unsure(verify(p,target(p,false)),"scope_mismatch");
  const same=await pair(true,[-2,0,14],[-2,0,14]);
  unsure(verify(same,{...target(same,true),x:-2,y:0}),"already_satisfied");
});
test("fresh trusted revision required even with a new observation ID; same tick cannot demonstrate arrival",async()=>{
  const repeated=await pair(false,[5,3,8],[5,3,8],7,7);
  assert.notEqual(repeated.before.observationId,repeated.after.observationId);
  assert.equal(repeated.before.evidence[0].reference,repeated.after.evidence[0].reference);
  unsure(verify(repeated),"already_satisfied");
  unsure(verify(repeated,{...target(repeated),x:6}),"stale_or_unordered_observation");
  const p=await pair();
  const sameRevision={...p.after,metadata:{...p.after.metadata,gameTick:1,sourceRevision:1},evidence:p.after.evidence.map(e=>({...e,reference:p.before.evidence[0].reference}))};
  unsure(verify({...p,after:sameRevision}),"stale_or_unordered_observation");
  const sameRef={...p.after,evidence:p.after.evidence.map(e=>({...e,reference:p.before.evidence[0].reference}))};
  unsure(verify({...p,after:sameRef}),"stale_or_unordered_observation");
  unsure(verify({...p,after:{...p.after,metadata:{...p.after.metadata,gameTick:0,sourceRevision:0}}}),"stale_or_unordered_observation");
});
test("world destination withholds success for wrong evidence/scope/frame, changing extent, missing target or invalid expectations",async()=>{
  const p=await pair(),e=target(p);
  const newWorld=await pair(false,[2,3,8],[5,3,14],1,2,{}, {instanceId:"OTHER-WORLD"}); // element ID scoped to world
  unsure(verify(newWorld,target(newWorld)),"world_changed_or_unknown");
  const forgedSameId={...newWorld.after,elements:[{...newWorld.after.elements[0],elementId:newWorld.before.elements[0].elementId}]};
  unsure(verify({...newWorld,after:forgedSameId},target(newWorld)),"world_changed_or_unknown");
  unsure(verify({...p,after:{...p.after,environmentId:"other"}}),"scope_mismatch");
  unsure(verify({...p,after:{...p.after,adapterId:"game-state-3d"}}),"scope_mismatch");
  unsure(verify({...p,after:{...p.after,observationId:p.before.observationId}}),"stale_or_unordered_observation");
  unsure(verify({...p,after:{...p.after,capturedAt:new Date(at+100).toISOString()}}),"stale_or_unordered_observation");
  unsure(verify({...p,before:{...p.before,capturedAt:new Date(at-60_001).toISOString()}}),"stale_or_unordered_observation");
  unsure(verify(p,e,{...span,completedAtMs:at-1}),"invalid_time_window");
  unsure(verify({...p,after:{...p.after,evidence:[]}}),"structural_evidence_missing");
  unsure(verify({...p,after:{...p.after,elements:[]}}),"target_missing_or_ambiguous");
  unsure(verify({...p,after:{...p.after,elements:[p.after.elements[0],p.after.elements[0]]}}),"target_missing_or_ambiguous");
  unsure(verify({...p,after:{...p.after,elements:[{...p.after.elements[0],role:"object"}]}}),"identity_mismatch");
  unsure(verify({...p,after:{...p.after,elements:[{...p.after.elements[0],bounds:{...p.after.elements[0].bounds!,width:3}}]}}),"world_bounds_changed");
  const resized=await pair(false,[2,3,8],[5,3,14],1,2,{}, {width:51});
  unsure(verify(resized,target(resized)),"frame_changed");
  const p3=await pair(true),e3=target(p3,true);
  unsure(verify({...p3,after:{...p3.after,metadata:{...p3.after.metadata,sourceGameUnit:"block"}}},e3),"frame_changed");
  const changedFrame={...p3.after,elements:[{...p3.after.elements[0],worldGeometry3D:{...p3.after.elements[0].worldGeometry3D!,frameId:"game:"+"c".repeat(64)}}]};
  unsure(verify({...p3,after:changedFrame},e3),"frame_changed");
  for(const patch of [{tolerance:-1},{tolerance:NaN},{tolerance:1001},{tolerance:"0"},{x:Infinity},{x:1e10},{y:NaN},{anchor:"screen"},{z:1},{camera:true},{dimension:"other"},{elementId:"raw-id"}]){
    unsure(verify(p,{...e,...patch} as never),"invalid_input");
  }
  unsure(verify(p3,{...e3,z:undefined} as never),"invalid_input");
});
