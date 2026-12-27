import assert from "node:assert/strict";
import {test} from "node:test";
import {GameStateAdapter} from "../adapters/game-state.js";
import {GODOT_STATE_PREFIX,GODOT_STATE_3D_PREFIX,parseGodotStateLine} from "../adapters/godot-state-line.js";
import {StructuralContextSession} from "../environment/context.js";
const t=Date.parse("2026-12-27T00:00:00.000Z");
const request={environmentId:"demo",requestedBy:"owner"};
const entity={id:"private-id",role:"player",x:-4,y:1,z:0,width:2,height:3,depth:4,raw:"private-name"};
function state(overrides:Record<string,unknown>={}){
  return {schemaVersion:2,basis:"right_handed_y_up",environmentId:"demo",instanceId:"arena",tick:1,paused:false,truncated:false,capturedAt:new Date(t).toISOString(),
    entities:[entity],events:[],...overrides};
}
function setup(){
  let payload:unknown=state(),allowed=true,now=t;
  const adapter=new GameStateAdapter({dimension:"3d",environmentId:"demo",authorize:actor=>actor==="owner"&&allowed,readState:async()=>payload,now:()=>now});
  return {adapter,set:(v:unknown)=>{payload=v;},advance:(ms:number)=>{now=t+ms;},revoke:()=>{allowed=false;}};
}
test("3D world geometry never enters a 2D rectangle or screen frame",async()=>{
  const {adapter}=setup();const o=await adapter.observe(request);
  assert.equal(o.adapterId,"game-state-3d");assert.equal(o.frames.length,0);assert.equal(o.metadata.screenProjectionAvailable,false);
  const e=o.elements[0];assert.equal(e.bounds,undefined);assert.equal(e.frameId,undefined);
  assert.deepEqual(e.worldGeometry3D?.bounds,{x:-4,y:1,z:0,width:2,height:3,depth:4});
  assert.equal(e.worldGeometry3D?.basis,"right_handed_y_up");assert.equal(e.worldGeometry3D?.unit,"world");
  assert.doesNotMatch(JSON.stringify(o),/private-id|private-name|arena/);
});
test("pure Z movement is detected; mutation of earlier returned world geometry cannot alter stored baseline",async()=>{
  const f=setup();const first=await f.adapter.observe(request);
  const ctx=new StructuralContextSession({adapterId:first.adapterId,environmentId:"demo"});
  ctx.accept(first);
  Object.assign(first.elements[0].worldGeometry3D!.bounds,{z:12});
  f.advance(500);f.set(state({tick:2,capturedAt:new Date(t+500).toISOString(),entities:[{...entity,z:12}]}));
  const second=await f.adapter.observe(request),update=ctx.accept(second,[second.elements[0].elementId]);
  assert.deepEqual(update.delta?.changes,[{subject:"element",id:second.elements[0].elementId,kind:"changed",fields:["worldGeometry3D"]}]);
  assert.ok(update.diagnoses[0].findings.some(x=>x.code==="geometry_unavailable"));
});
test("invalid basis, geometry, scope, dimension and missing Z or depth fail closed",async()=>{
  const f=setup();
  for(const bad of [state({basis:"left_handed_y_up"}),state({schemaVersion:1}),state({environmentId:"other"}),state({entities:[{...entity,z:undefined}]}),state({entities:[{...entity,depth:-1}]}),state({entities:[{...entity,z:Infinity}]}),state({entities:[{...entity,depth:1e10}]}),state({entities:[entity,entity]}),state({entities:Array(513).fill(entity)})]){
    f.set(bad);await assert.rejects(()=>f.adapter.observe(request));
  }
  f.set(state());await f.adapter.observe(request);f.set(state({entities:[{...entity,z:4}]}));
  await assert.rejects(()=>f.adapter.observe(request),/changed without a new tick/);
});
test("3D host transport parser requires explicit opt-in prefix",()=>{
  assert.deepEqual(parseGodotStateLine(GODOT_STATE_3D_PREFIX+'{"schemaVersion":2}',"3d"),{schemaVersion:2});
  assert.throws(()=>parseGodotStateLine(GODOT_STATE_3D_PREFIX+"{}"),/Invalid/);
  assert.throws(()=>parseGodotStateLine(GODOT_STATE_PREFIX+"{}","3d"),/Invalid/);
});
test("3D world boundary prevents entity continuity and revocation denies further reads",async()=>{
  const f=setup();const first=await f.adapter.observe(request);
  const ctx=new StructuralContextSession({adapterId:first.adapterId,environmentId:"demo"});ctx.accept(first);
  f.advance(1000);f.set(state({instanceId:"replacement",tick:0,capturedAt:new Date(t+1000).toISOString()}));
  const next=await f.adapter.observe(request),update=ctx.accept(next);
  assert.equal(update.delta?.worldBoundaryChanged,true);
  assert.equal(update.delta?.changes.some(c=>c.subject==="element"),false);
  assert.notEqual(first.elements[0].worldGeometry3D?.frameId,next.elements[0].worldGeometry3D?.frameId);
  f.revoke();await assert.rejects(()=>f.adapter.observe(request),/not authorized/);
});
