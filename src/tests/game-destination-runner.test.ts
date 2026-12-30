import assert from "node:assert/strict";
import test from "node:test";
import {setTimeout as sleep} from "node:timers/promises";
import {createHash} from "node:crypto";
import {ActionPolicy,ActionStatus,PrincipalType} from "../platform/security.js";
import {InMemoryPlatformStore} from "../platform/store.js";
import {GameStateAdapter,runVerifiedStructuralAction,structuralActionResourceId,STRUCTURAL_ACTION_RESOURCE_TYPE,
  type HostStructuralActionInput,type HostStructuralAdapter,type HostStructuralExpectation,
  type EnvironmentObservation} from "../environment/sdk.js";

async function fixture(three=false){
  const store=new InMemoryPlatformStore(),workspace=store.createWorkspace("local","alice");
  const room=store.createRoom(workspace.workspaceId,"alice","disposable");
  const policy=new ActionPolicy(store),environmentId="fixture-destination";
  let x=2,y=3,z=8,tick=1,reads=0,dispatches=0,frameWidth=100;
  const raw=()=>({schemaVersion:three?2:1,environmentId,instanceId:"PRIVATE-WORLD",tick,paused:false,truncated:false,
    capturedAt:new Date().toISOString(),...(three?{basis:"right_handed_y_up"}:{width:frameWidth,height:80}),
    entities:[{id:"PRIVATE-ENTITY",role:"player",x,y,width:2,height:4,...(three?{z,depth:2}:{})},
      {id:"PRIVATE-OTHER",role:"object",x:0,y:0,width:1,height:1,...(three?{z:1,depth:1}:{})}],events:[]});
  const game=new GameStateAdapter({environmentId,dimension:three?"3d":"2d",authorize:actor=>actor==="alice",readState:async()=>raw()});
  const discovery=await game.observe({environmentId,requestedBy:"alice"});
  const elementId=discovery.elements.find(e=>e.role==="player")!.elementId;
  const expectation:HostStructuralExpectation=three
    ?{kind:"game_world_destination",elementId,dimension:"3d",anchor:"aabb_min",x:5,y:3,z:14,tolerance:0}
    :{kind:"game_world_destination",elementId,dimension:"2d",anchor:"aabb_min",x:5,y:3,tolerance:0};
  const input:HostStructuralActionInput={roomId:room.roomId,actorUserId:"alice",principalType:PrincipalType.USER,principalId:"alice",
    operation:"fixture.arrive",adapterId:discovery.adapterId,environmentId,idempotencyKey:"arrival",expectation};
  const grant=()=>policy.grantActionPermission({...input,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,resourceId:structuralActionResourceId(input)});
  const adapter:HostStructuralAdapter={adapterId:discovery.adapterId,async observe(req){
    reads++;
    assert.equal(req.requestedBy,"alice");assert.equal(req.includeLabels,false);assert.equal(req.includeVisualEvidence,false);
    await sleep(4);
    const o=await game.observe(req);
    await sleep(4);return o;
  },async dispatch(target){
    dispatches++;assert.deepEqual(target.expectation,expectation);
    assert.ok(Object.isFrozen(target)&&Object.isFrozen(target.expectation));
    await sleep(4);x=5;z=14;tick++;
  }};
  return {policy,input,adapter,grant,counts:()=>[reads,dispatches],setPosition:(next:number)=>{x=next;tick++;},resize:()=>{frameWidth++;}};
}
test("destination grants bind every field and operation, preserve legacy v1 hash and do not dispatch on denied/malformed targets",async()=>{
  const s=await fixture(true),e=s.input.expectation;
  assert.equal(e.kind,"game_world_destination");if(e.kind!=="game_world_destination")throw Error();
  const old={...s.input,expectation:{kind:"world_position_changed",elementId:e.elementId,minDistance:3} as const};
  const oldHash="structural:v1:"+createHash("sha256").update(JSON.stringify([old.adapterId,old.environmentId,e.elementId,"world_position_changed",3])).digest("hex");
  assert.equal(structuralActionResourceId(old),oldHash);assert.notEqual(structuralActionResourceId(s.input),oldHash);
  assert.equal((await runVerifiedStructuralAction(s.policy,s.adapter,s.input)).action.status,ActionStatus.DENIED);
  s.grant();
  for(const [i,patch] of [{x:6},{y:4},{z:15},{anchor:"aabb_center"},{tolerance:1},{elementId:"game:"+"a".repeat(64)}].entries()){
    const changed:HostStructuralActionInput={...s.input,idempotencyKey:"denied-"+i,expectation:{...e,...patch} as HostStructuralExpectation};
    assert.notEqual(structuralActionResourceId(changed),structuralActionResourceId(s.input));
    assert.equal((await runVerifiedStructuralAction(s.policy,s.adapter,changed)).action.status,ActionStatus.DENIED);
  }
  assert.equal((await runVerifiedStructuralAction(s.policy,s.adapter,{...s.input,idempotencyKey:"other-op",operation:"fixture.other"})).action.status,ActionStatus.DENIED);
  for(const patch of [{dimension:"2d"},{z:undefined},{tolerance:1001},{x:NaN},{extra:"private"},{anchor:"screen"}]){
    await assert.rejects(runVerifiedStructuralAction(s.policy,s.adapter,{...s.input,expectation:{...e,...patch} as HostStructuralExpectation}));
  }
  assert.deepEqual(s.counts(),[0,0]);
});
test("2D/3D authorized same-world fresh arrival with one dispatch, concurrent replay and immutable callback target",async()=>{
  for(const three of [false,true]){
    const s=await fixture(three);s.grant();
    const mutable={...s.input,expectation:{...s.input.expectation}};
    const pending=runVerifiedStructuralAction(s.policy,s.adapter,mutable);
    const replay=await runVerifiedStructuralAction(s.policy,s.adapter,s.input);
    assert.equal(replay.replayed,true);assert.equal(replay.dispatchAttempted,false);
    if(mutable.expectation.kind==="game_world_destination")mutable.expectation={...mutable.expectation,x:123};
    await assert.rejects(runVerifiedStructuralAction(s.policy,s.adapter,mutable));
    const result=await pending;
    assert.equal(result.action.status,ActionStatus.SUCCEEDED);assert.equal(result.dispatchAttempted,true);
    assert.match(result.action.evidenceRef!,/^structural:v1:sha256:[a-f0-9]{64}$/);
    assert.deepEqual(s.counts(),[2,1]);
    assert.equal((await runVerifiedStructuralAction(s.policy,s.adapter,s.input)).replayed,true);
    assert.deepEqual(s.counts(),[2,1]);
    assert.doesNotMatch(JSON.stringify(s.policy.exportSnapshot()),/PRIVATE-|game-sample:/);
  }
});
test("already-target and invalid full sample fail before dispatch; overshoot and wrong frame do not claim arrival",async()=>{
  const already=await fixture();already.grant();already.setPosition(5);
  const a=await runVerifiedStructuralAction(already.policy,already.adapter,already.input);
  assert.equal(a.action.status,ActionStatus.CANCELLED);assert.equal(a.action.errorCode,"structural_already_satisfied");
  assert.deepEqual(already.counts(),[1,0]);
  const invalid=await fixture();invalid.grant();const old=invalid.adapter.observe;
  invalid.adapter.observe=async(req,signal)=>{
    const o=await old(req,signal);return {...o,elements:[...o.elements,o.elements[1]]};
  };
  assert.equal((await runVerifiedStructuralAction(invalid.policy,invalid.adapter,invalid.input)).action.status,ActionStatus.FAILED);
  assert.deepEqual(invalid.counts(),[1,0]);
  for(const frame of [false,true]){
    const s=await fixture();s.grant();const dispatch=s.adapter.dispatch;
    s.adapter.dispatch=async(target,signal)=>{await dispatch(target,signal);if(frame)s.resize();else s.setPosition(8);};
    const result=await runVerifiedStructuralAction(s.policy,s.adapter,s.input);
    assert.equal(result.action.status,frame?ActionStatus.UNVERIFIED:ActionStatus.FAILED);
    assert.equal(result.action.evidenceRef===null,frame);assert.deepEqual(s.counts(),[2,1]);
  }
});
test("revocation/regrant fences pre-read, dispatch and post-read; stale or invalid post evidence suppresses success",async()=>{
  for(const phase of ["before","dispatch","after","stale","missing"]){
    const s=await fixture();const g=s.grant();const observe=s.adapter.observe,dispatch=s.adapter.dispatch;let before:EnvironmentObservation;
    const revoke=()=>{s.policy.revokeActionPermission(g.grantId,"alice");s.grant();};
    s.adapter.observe=async(req,signal)=>{
      const o=await observe(req,signal);
      if(s.counts()[0]===1){before=o;if(phase==="before")revoke();}
      else if(phase==="after")revoke();
      else if(phase==="stale")return {...o,metadata:before.metadata,evidence:before.evidence.map(e=>({...e,capturedAt:o.capturedAt}))};
      else if(phase==="missing")return {...o,evidence:[]};
      return o;
    };
    s.adapter.dispatch=async(target,signal)=>{await dispatch(target,signal);if(phase==="dispatch")revoke();};
    const result=await runVerifiedStructuralAction(s.policy,s.adapter,s.input);
    assert.equal(result.action.status,phase==="before"?ActionStatus.CANCELLED:ActionStatus.UNVERIFIED);
    assert.equal(result.action.evidenceRef,null);
    assert.deepEqual(s.counts(),phase==="before"?[1,0]:phase==="dispatch"?[1,1]:[2,1]);
  }
});
