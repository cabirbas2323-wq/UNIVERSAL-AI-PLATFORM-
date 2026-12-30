import assert from "node:assert/strict";
import test from "node:test";
import {randomUUID} from "node:crypto";
import {HostScene3DAdapter,StructuralContextSession,projectStructuralGameState,guideStructuralContext,
  type HostSceneBinding} from "../environment/sdk.js";
const at=Date.parse("2026-12-30T12:00:00.000Z");
const instanceId=randomUUID().replaceAll("-",""),objectId=randomUUID().replaceAll("-","");
const config={environmentId:"fixture-scene",actorId:"owner",instanceId};
const request={environmentId:config.environmentId,requestedBy:config.actorId};
const fixture=(sequence=1,x=3)=>({schemaVersion:1,environmentId:config.environmentId,instanceId,
  sequence,capturedAt:new Date(at).toISOString(),basis:"right_handed_y_up",sourceUnit:"blender_unit",
  objects:[{id:objectId,x,y:4,z:-5,width:1,height:2,depth:3}]});
function setup(){
  let reads=0,revision:number|null=1,raw:unknown=fixture();
  const adapter=new HostScene3DAdapter({...config,readState:async()=>{reads++;return raw;},
    authorizationRevision:(binding:HostSceneBinding)=>{assert.ok(Object.isFrozen(binding));
      assert.deepEqual(binding,{adapterId:"scene-state-3d",...config});return revision;},now:()=>at});
  return {adapter,reads:()=>reads,setRaw:(v:unknown)=>{raw=v;},setRevision:(v:number|null)=>{revision=v;}};
}
test("scene authorization is exact actor/environment, no raw private fields, no game or screen projection",async()=>{
  const s=setup();
  for(const req of [{...request,requestedBy:"guest"},{...request,environmentId:"other"}])
    await assert.rejects(s.adapter.observe(req),{statusCode:403});
  await assert.rejects(s.adapter.observe({...request,includeLabels:true}));
  s.setRevision(null);await assert.rejects(s.adapter.observe(request),{statusCode:403});assert.equal(s.reads(),0);
  s.setRevision(2);const result=await s.adapter.observe(request);
  assert.equal(result.adapterId,"scene-state-3d");assert.equal(result.elements.length,1);
  assert.equal(result.metadata.sourceSceneUnit,"blender_unit");
  assert.equal(projectStructuralGameState(result),null);assert.deepEqual(result.frames,[]);
  assert.equal(result.metadata.gamePaused,undefined);assert.equal(result.metadata.gameTick,undefined);
  assert.equal(result.metadata.eventCoverage,"unknown");assert.ok(result.metadata.elementsTruncated);
  assert.match(result.elements[0].elementId,/^scene:[a-f0-9]{64}$/);
  assert.match(result.evidence[0].reference!,/^scene-sample:[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(result),new RegExp(instanceId+"|"+objectId+"|gamePaused|name|filepath"));
});
test("same authorized scene identity and newer sequence yield selected world geometry delta, even equal millisecond timestamps",async()=>{
  const s=setup();const before=await s.adapter.observe(request);
  const id=before.elements[0].elementId;
  const scope={adapterId:"scene-state-3d",environmentId:config.environmentId};
  const context=new StructuralContextSession(scope);
  const first=context.accept(before,[id],[id],[id],32);
  assert.equal(first.elementCatalog?.coverage,"bounded_or_unknown");
  assert.equal(first.geometry?.[0].local2D,null);
  s.setRaw(fixture(2,9));const after=await s.adapter.observe(request);
  const second=context.accept(after,[id],[id],[id],32);
  assert.equal(second.geometry?.[0].world3D?.bounds.x,9);
  assert.equal(second.geometry?.[0].world3D?.frameId,first.geometry?.[0].world3D?.frameId);
  assert.deepEqual(second.delta?.changes,[{subject:"element",id,kind:"changed",fields:["worldGeometry3D"]}]);
  assert.equal(guideStructuralContext(second,[{elementId:id,goal:"world_geometry"}],{nowMs:at}).targets[0].reason,"world_3d_reported");
  await assert.rejects(s.adapter.observe(request),/Invalid, stale/);
  s.setRaw(fixture(1,99));await assert.rejects(s.adapter.observe(request),/Invalid, stale/);
  const replacement=setup();const owned=await replacement.adapter.observe(request);
  assert.notEqual(owned.elements[0].elementId,id);
  assert.equal(context.accept(owned,[id],[id],[id],32).delta?.worldBoundaryChanged,true);
});
test("strict bounded scene contract rejects duplicate, private extra fields, invalid extents, replay and wrong unit/scope",async()=>{
  const s=setup(),valid=fixture(),obj=valid.objects[0];
  const malformed=[
    {...valid,instanceId:"other"}, {...valid,environmentId:"other"}, {...valid,sourceUnit:"world"},
    {...valid,basis:"right_handed_z_up"}, {...valid,paused:false}, {...valid,sequence:0},
    {...valid,capturedAt:new Date(at+1).toISOString()}, {...valid,capturedAt:new Date(at-5001).toISOString()},
    {...valid,objects:[obj,obj]}, {...valid,objects:Array.from({length:513},()=>obj)},
    {...valid,objects:[{...obj,id:"PRIVATE-NAME"}]}, {...valid,objects:[{...obj,name:"PRIVATE-NAME"}]},
    {...valid,objects:[{...obj,width:-1}]}, {...valid,objects:[{...obj,x:Infinity}]},
    {...valid,objects:[{...obj,x:1e9,width:1}]}, {...valid,objects:[{...obj,z:NaN}]},
    {...valid,objects:[Object.defineProperty({...obj},"x",{enumerable:true,get(){throw Error("PRIVATE");}})]},
  ];
  for(const bad of malformed){s.setRaw(bad);await assert.rejects(s.adapter.observe(request),/Invalid, stale or unsupported local scene sample/);}
  s.setRaw(valid);assert.equal((await s.adapter.observe(request)).elements.length,1);
});
test("in-flight observation is exclusive and transient policy revoke/regrant suppresses sample without consuming its sequence",async()=>{
  let resolve!:(v:unknown)=>void,revision=1,reads=0;
  const adapter=new HostScene3DAdapter({...config,
    readState:()=>{reads++;return new Promise(r=>{resolve=r;});},authorizationRevision:()=>revision,now:()=>at});
  const pending=adapter.observe(request);
  await assert.rejects(adapter.observe(request),{statusCode:409});
  revision=2;revision=3;resolve(fixture());
  await assert.rejects(pending,{statusCode:403});assert.equal(reads,1);
  const allowed=adapter.observe(request);resolve(fixture());
  assert.equal((await allowed).elements.length,1);assert.equal(reads,2);
});
