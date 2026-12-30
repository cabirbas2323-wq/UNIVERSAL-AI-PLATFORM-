import assert from "node:assert/strict";
import test from "node:test";
import {GodotViewport2DReader,GodotViewport3DReader,CoordinateSpace,type GodotViewport3DRequest,
  StructuralContextSession} from "../environment/sdk.js";
const binding={actorId:"fixture-owner",environmentId:"fixture-camera",instanceId:"camera-secret"};
const adapterId="fixture-camera-adapter";
const now=Date.parse("2026-12-30T10:00:00.000Z");
const req=(sequence:number,permissionRevision=1):GodotViewport3DRequest=>({...binding,sequence,permissionRevision});
function sample(request:GodotViewport3DRequest,x=40){
  return {schemaVersion:1,projection:"godot_3d_viewport_aabb",request,capturedAt:new Date(now).toISOString(),viewport:{width:320,height:240},
    bounds:[{id:"selected",bounds:{x,y:15,width:10,height:20}}]};
}
test("3D projection distinct typed marker, no game/world/screen or raw identity inference",async()=>{
  const reader=new GodotViewport3DReader({...binding,adapterId,selectedIds:["selected"],permissionRevision:()=>1,now:()=>now,
    readSample:r=>sample(r,r.sequence*40)});
  const first=await reader.readProjection(req(1));
  const second=await reader.readProjection(req(2));
  assert.equal(first.metadata.projection,"godot_3d_viewport_aabb");
  assert.equal(first.metadata.gameDimension,undefined);
  assert.equal(first.metadata.worldIdentity,undefined);
  assert.equal(first.frames[0].space,CoordinateSpace.VIEWPORT);
  assert.equal(first.frames[0].screenOffsetX,null);
  assert.throws(()=>first.frames[0].toScreenPoint({x:1,y:1}));
  assert.equal(first.elements[0].visible,null);assert.equal(first.elements[0].worldGeometry3D,undefined);
  const session=new StructuralContextSession({adapterId,environmentId:binding.environmentId});
  session.accept(first);const ids=first.elements.map(e=>e.elementId);
  const changed=session.accept(second,ids,ids,undefined,undefined,undefined,undefined,{includeGameState:true});
  assert.deepEqual(changed.delta?.changes.map(c=>c.fields),[["bounds"]]);
  assert.equal(changed.geometry?.[0].local2D?.bounds.x,80);assert.equal(changed.geometry?.[0].world3D,null);
  assert.equal(changed.gameState,null);
  assert.doesNotMatch(JSON.stringify(first),/camera-secret|fixture-owner|"id":"selected"/);
});
test("3D reader rejects old 2D or wrong sample marker; 2D reader rejects 3D sample and preserves legacy contract",async()=>{
  const missing=(r:GodotViewport3DRequest)=>{const {projection,...raw}=sample(r);return raw;};
  for(const produce of [missing,(r:GodotViewport3DRequest)=>({...sample(r),projection:"godot_2d_viewport_aabb"}),(r:GodotViewport3DRequest)=>({...sample(r),projection:"world_3d"})]){
    const reader=new GodotViewport3DReader({...binding,adapterId,selectedIds:["selected"],permissionRevision:()=>1,now:()=>now,readSample:produce});
    await assert.rejects(reader.readProjection(req(1)),{statusCode:400});
  }
  const old=new GodotViewport2DReader({...binding,adapterId,selectedIds:["selected"],permissionRevision:()=>1,now:()=>now,readSample:r=>r.sequence===1?sample(r):missing(r)});
  await assert.rejects(old.readProjection(req(1)),{statusCode:400});
  const result=await old.readProjection(req(2));
  assert.equal(result.metadata.projection,"godot_2d_viewport_aabb");
  assert.match(result.evidence[0].description,/Godot 2D/);
});
test("3D shares strict stale/revoked before-read policy and in-flight revocation; invalid sample cannot replay",async()=>{
  let revision:number|null=1,reads=0;
  let resolve!: (value:unknown)=>void;
  const reader=new GodotViewport3DReader({...binding,adapterId,selectedIds:["selected"],permissionRevision:()=>revision,now:()=>now,
    readSample:()=>{reads++;return new Promise(done=>{resolve=done;});}});
  await assert.rejects(reader.readProjection({...req(1),instanceId:"foreign"}),{statusCode:400});
  revision=null;await assert.rejects(reader.readProjection(req(1)),{statusCode:403});
  assert.equal(reads,0);
  revision=1;const pending=reader.readProjection(req(1));
  revision=2;resolve(sample(req(1)));
  await assert.rejects(pending,{statusCode:403});
  await assert.rejects(reader.readProjection(req(1,2)),{statusCode:409});
  assert.equal(reads,1);
  const invalid=reader.readProjection(req(2,2));resolve({});
  await assert.rejects(invalid,{statusCode:400});
  await assert.rejects(reader.readProjection(req(2,2)),{statusCode:409});
  assert.equal(reads,2);
});
