import assert from "node:assert/strict";
import test from "node:test";
import {GameStateAdapter,verifyGamePauseState,EnvironmentActionStatus,type EnvironmentObservation,type ActionVerificationWindow} from "../environment/sdk.js";
const at=Date.parse("2026-12-30T00:00:10.000Z");
const span:ActionVerificationWindow={actionId:"fixture-pause",startedAtMs:at,completedAtMs:at+100,verifiedAtMs:at+200};
const environmentId="pause-fixture";
function raw(before:boolean,paused:boolean,tick:number,three=false,empty=false){
  return {schemaVersion:three?2:1,environmentId,instanceId:"PRIVATE-WORLD",paused,tick,truncated:false,
    capturedAt:new Date(before?at-100:at+150).toISOString(),
    ...(three?{basis:"right_handed_y_up"}:{width:50,height:40}),
    entities:empty?[]:[{id:"PRIVATE-ENTITY",role:"player",x:3,y:4,width:1,height:1,...(three?{z:5,depth:2}:{}),privateName:"PRIVATE-NAME"}],events:[]};
}
async function pair(beforePaused=false,afterPaused=true,firstTick=1,secondTick=2,three=false,empty=false,afterPatch:Record<string,unknown>={}){
  let payload:unknown=raw(true,beforePaused,firstTick,three,empty);
  const adapter=new GameStateAdapter({environmentId,dimension:three?"3d":"2d",readState:async()=>payload,
    authorize:actor=>actor==="owner",now:()=>span.verifiedAtMs});
  const request={environmentId,requestedBy:"owner"};
  const before=await adapter.observe(request);
  payload={...raw(false,afterPaused,secondTick,three,empty),...afterPatch};
  const after=await adapter.observe(request);
  return {before,after};
}
function unsure(result:ReturnType<typeof verifyGamePauseState>,reason:string){
  assert.deepEqual(result,{status:EnvironmentActionStatus.UNVERIFIED,reason,evidenceRef:null});
}
const verify=(pair:{before:EnvironmentObservation;after:EnvironmentObservation},expected=true,window=span)=>verifyGamePauseState(pair.before,pair.after,expected,window);

test("same-world trusted local game API tick progression proves explicit pause/resume transition, not a command send",async()=>{
  for(const dimension of [false,true]){
    const p=await pair(false,true,1,2,dimension),r=verify(p);
    assert.equal(r.status,EnvironmentActionStatus.SUCCEEDED);assert.equal(r.reason,"transition_observed");
    assert.match(r.evidenceRef!,/^structural:v1:sha256:[a-f0-9]{64}$/);assert.deepEqual(r,verify(p));
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE|pause-fixture|game-sample/);
    assert.notEqual(verify(p,true,{...span,actionId:"different-action"}).evidenceRef,r.evidenceRef);
    const contrary=verify(p,false);
    assert.equal(contrary.status,EnvironmentActionStatus.FAILED);assert.equal(contrary.reason,"postcondition_not_met");
    const resume=await pair(true,false,3,4,dimension);
    assert.equal(verify(resume,false).status,EnvironmentActionStatus.SUCCEEDED);
    assert.equal(verify(resume,true).status,EnvironmentActionStatus.FAILED);
    const unchanged=await pair(false,false,1,2,dimension);
    assert.equal(verify(unchanged).status,EnvironmentActionStatus.FAILED);
    unsure(verify(unchanged,false),"already_satisfied");
  }
  const empty3d=await pair(false,true,1,2,true,true);
  assert.equal(verify(empty3d).status,EnvironmentActionStatus.SUCCEEDED); // world identity, no fabricated entity geometry
});
test("repeated or contradictory producer tick/evidence never verifies a new pause transition",async()=>{
  const paused=await pair(true,true,7,7);
  assert.notEqual(paused.before.observationId,paused.after.observationId);
  assert.notEqual(paused.before.capturedAt,paused.after.capturedAt);
  assert.equal(paused.before.evidence[0].reference,paused.after.evidence[0].reference);
  unsure(verify(paused,true),"already_satisfied");
  unsure(verify(paused,false),"stale_or_unordered_observation");
  const running=await pair(false,false,7,7);
  unsure(verify(running,true),"stale_or_unordered_observation");
  unsure(verify(running,false),"already_satisfied");
  const contradictory={...running.after,metadata:{...running.after.metadata,gamePaused:true}};
  unsure(verify({...running,after:contradictory}),"stale_or_unordered_observation");
  const equalTickDifferentRef={...paused.after,evidence:paused.after.evidence.map(e=>({...e,reference:"game-sample:"+"a".repeat(64)}))};
  unsure(verify({...paused,after:equalTickDifferentRef}),"stale_or_unordered_observation");
  const p=await pair();
  const replayRef={...p.after,evidence:p.after.evidence.map(e=>({...e,reference:p.before.evidence[0].reference}))};
  unsure(verify({...p,after:replayRef}),"stale_or_unordered_observation");
  const backwards={...p.after,metadata:{...p.after.metadata,gameTick:0,sourceRevision:0}};
  unsure(verify({...p,after:backwards}),"stale_or_unordered_observation");
});
test("pause verification refuses wrong scope/world/coordinate context, malformed or absent evidence, and stale time windows",async()=>{
  const p=await pair();
  const newWorld=await pair(false,true,1,2,false,false,{instanceId:"OTHER-WORLD"});
  unsure(verify(newWorld),"world_changed_or_unknown");
  const resized=await pair(false,true,1,2,false,false,{width:51});
  unsure(verify(resized),"frame_changed");
  const p3=await pair(false,true,1,2,true);
  const sourceChanged={...p3.after,metadata:{...p3.after.metadata,sourceGameUnit:"block"}};
  unsure(verify({...p3,after:sourceChanged}),"frame_changed");
  const g=p3.after.elements[0].worldGeometry3D!;
  const changedFrame={...p3.after,elements:[{...p3.after.elements[0],worldGeometry3D:{...g,frameId:"game:"+"a".repeat(64)}}]};
  unsure(verify({...p3,after:changedFrame}),"frame_changed");
  unsure(verify({...p,after:{...p.after,adapterId:"game-state-3d"}}),"scope_mismatch");
  unsure(verify({...p,after:{...p.after,environmentId:"other"}}),"scope_mismatch");
  for(const after of [
    {...p.after,metadata:{...p.after.metadata,gamePaused:undefined}},
    {...p.after,evidence:[]},
    {...p.after,evidence:[...p.after.evidence,...p.after.evidence]},
    {...p.after,metadata:{...p.after.metadata,screenProjectionAvailable:true}},
  ]) unsure(verify({...p,after}),"state_unreported");
  unsure(verify({...p,after:{...p.after,observationId:p.before.observationId}}),"stale_or_unordered_observation");
  unsure(verify({...p,after:{...p.after,capturedAt:new Date(at+100).toISOString()}}),"stale_or_unordered_observation");
  unsure(verify({...p,before:{...p.before,capturedAt:new Date(at-60_001).toISOString()}}),"stale_or_unordered_observation");
  unsure(verify({...p,after:{...p.after,capturedAt:"bad"}}),"stale_or_unordered_observation");
  unsure(verify(p,true,{...span,completedAtMs:at-1}),"invalid_time_window");
  unsure(verify(p,true,{...span,verifiedAtMs:at+60_101}),"invalid_time_window");
  unsure(verify(p,"false" as never),"invalid_input");
});
