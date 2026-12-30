import assert from "node:assert/strict";
import test from "node:test";
import { GodotViewport2DReader, type GodotViewport2DRequest, CoordinateOrigin, CoordinateSpace, CoordinateUnit,
  StructuralContextSession } from "../environment/sdk.js";

const binding={actorId:"fixture-actor",environmentId:"fixture-viewport",instanceId:"fixture-epoch"};
const scope={adapterId:"fixture-adapter",environmentId:binding.environmentId};
const now=Date.parse("2026-12-30T10:00:00.000Z");
const request=(sequence:number,permissionRevision=1):GodotViewport2DRequest=>({...binding,sequence,permissionRevision});
function sample(r:GodotViewport2DRequest,x=20) {
  return {schemaVersion:1,request:r,capturedAt:new Date(now).toISOString(),viewport:{width:320,height:240},
    bounds:[{id:"a",bounds:{x,y:12,width:10,height:20}},{id:"b",bounds:{x:900,y:900,width:1,height:1}}]};
}
function fixture(read?:(r:GodotViewport2DRequest)=>unknown){
  let revision:number|null=1,reads=0;
  const reader=new GodotViewport2DReader({...binding,adapterId:scope.adapterId,selectedIds:["a","b"],now:()=>now,
    permissionRevision:()=>revision,readSample:r=>{reads++;return read?read(r):sample(r);}});
  return {reader,get reads(){return reads;},set revision(next:number|null){revision=next;}};
}

test("viewport projection consumes exact fixed scope, geometry changes, never screen or world identity",async()=>{
  const f=fixture(r=>sample(r,r.sequence*20));
  const first=await f.reader.readProjection(request(1));
  assert.equal(first.frames[0].space,CoordinateSpace.VIEWPORT);
  assert.equal(first.frames[0].unit,CoordinateUnit.PIXEL);
  assert.equal(first.frames[0].origin,CoordinateOrigin.TOP_LEFT);
  assert.equal(first.frames[0].screenOffsetX,null);
  assert.equal(first.frames[0].screenOffsetY,null);
  assert.throws(()=>first.frames[0].toScreenPoint({x:10,y:10}),/mapping is unavailable/);
  assert.ok(first.elements.every(e=>e.visible===null&&e.enabled===null&&e.label===undefined&&e.worldGeometry3D===undefined));
  assert.doesNotMatch(JSON.stringify(first),/fixture-actor|fixture-epoch|"id":"[ab]"/);
  const ids=first.elements.map(e=>e.elementId);
  const ctx=new StructuralContextSession(scope);
  ctx.accept(first);
  const second=await f.reader.readProjection(request(2));
  const result=ctx.accept(second,ids,ids);
  assert.equal(result.geometry?.[0].local2D?.bounds.x,40);
  assert.equal(result.geometry?.[0].world3D,null);
  assert.ok(result.diagnoses[0].findings.some(f=>f.code==="inside_frame"));
  assert.ok(result.diagnoses[1].findings.some(f=>f.code==="outside_frame"));
  assert.deepEqual(result.delta?.changes.map(c=>c.fields),[["bounds"]]);
  assert.equal(result.gameState,undefined);
  assert.equal(result.eventSummary.coverage,"unknown");
  f.revision=2;
  const third=await f.reader.readProjection(request(3,2));
  assert.notEqual(third.elements[0].elementId,ids[0]);
  assert.notEqual(third.frames[0].frameId,first.frames[0].frameId);
});

test("malformed/foreign or stale calls deny before host read, including observed higher permission rollback",async()=>{
  const f=fixture();
  await assert.rejects(f.reader.readProjection({...request(1),actorId:"other"}),{statusCode:400});
  await assert.rejects(f.reader.readProjection({...request(1),instanceId:"other"}),{statusCode:400});
  await assert.rejects(f.reader.readProjection({...request(1),environmentId:"other"}),{statusCode:400});
  await assert.rejects(f.reader.readProjection({...request(1),url:"not-allowed"} as GodotViewport2DRequest),{statusCode:400});
  f.revision=null;
  await assert.rejects(f.reader.readProjection(request(1)),{statusCode:403});
  assert.equal(f.reads,0);
  f.revision=1;
  await f.reader.readProjection(request(1));
  await assert.rejects(f.reader.readProjection(request(1)),{statusCode:409});
  f.revision=2;
  await assert.rejects(f.reader.readProjection(request(2)),{statusCode:403});
  f.revision=1;
  await assert.rejects(f.reader.readProjection(request(2)),{statusCode:403});
  assert.equal(f.reads,1);
});

test("one in-flight read and live revocation fence, caller request immutable",async()=>{
  let finish!:(value:unknown)=>void;
  let frozen=false;
  const f=fixture(r=>{frozen=Object.isFrozen(r);return new Promise(resolve=>{finish=resolve;});});
  const r=request(1);
  const pending=f.reader.readProjection(r);
  assert.equal(frozen,true);
  await assert.rejects(f.reader.readProjection(request(2)),{statusCode:409});
  f.revision=2;
  finish(sample(r));
  await assert.rejects(pending,{statusCode:403});
  await assert.rejects(f.reader.readProjection(request(1,2)),{statusCode:409});
  assert.equal(f.reads,1);
});

test("malformed, stale, unexpected or mismatched snapshots reject whole sample, no automatic retry",async()=>{
  const variants:((r:GodotViewport2DRequest)=>unknown)[]=[
    r=>({...sample(r),request:request(r.sequence+1)}),
    r=>({...sample(r),capturedAt:new Date(now-6000).toISOString()}),
    r=>({...sample(r),viewport:{width:0,height:240}}),
    r=>({...sample(r),viewport:{width:320,height:240,screenOffsetX:10}}),
    r=>({...sample(r),bounds:[sample(r).bounds[0]]}),
    r=>({...sample(r),bounds:[sample(r).bounds[0],sample(r).bounds[0]]}),
    r=>({...sample(r),bounds:[sample(r).bounds[0],{...sample(r).bounds[1],id:"foreign"}]}),
    r=>({...sample(r),bounds:[sample(r).bounds[0],{id:"b",bounds:{x:Infinity,y:0,width:0,height:1}}]}),
    r=>({...sample(r),bounds:[sample(r).bounds[0],{id:"b",bounds:{x:0,y:0,width:-1,height:1}}]}),
    r=>({...sample(r),bounds:[sample(r).bounds[0],{...sample(r).bounds[1],name:"private"}]}),
  ];
  for(const bad of variants){
    const f=fixture(bad);
    await assert.rejects(f.reader.readProjection(request(1)),{statusCode:400});
    await assert.rejects(f.reader.readProjection(request(1)),{statusCode:409});
    assert.equal(f.reads,1);
  }
});
test("fixed host selection bounded and host failure sanitized",async()=>{
  const make=(selectedIds:string[])=>new GodotViewport2DReader({...binding,adapterId:scope.adapterId,selectedIds,
    permissionRevision:()=>1,readSample:()=>null});
  assert.throws(()=>make([]));assert.throws(()=>make(["a","a"]));assert.throws(()=>make(Array.from({length:65},(_,i)=>"n"+i)));
  const f=fixture(()=>{throw new Error("private node name and coordinates");});
  await assert.rejects(f.reader.readProjection(request(1)),{statusCode:502,message:"Godot viewport reader failed"});
  assert.equal(f.reads,1);
});
