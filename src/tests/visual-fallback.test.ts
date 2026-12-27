import assert from "node:assert/strict";
import {test} from "node:test";
import {VisualFallbackSession,type VisualPixelSample} from "../environment/visual-fallback.js";
import {CoordinateFrame,CoordinateSpace} from "../environment/coordinates.js";
import type {EnvironmentObservation} from "../environment/models.js";
const start=Date.parse("2026-12-27T00:00:00.000Z");
function structural(now:number,visible?:boolean):EnvironmentObservation{
  return {observationId:"observation-"+now,environmentId:"demo",adapterId:"fixture",capturedAt:new Date(now).toISOString(),frames:[new CoordinateFrame({frameId:"viewport",space:CoordinateSpace.VIEWPORT,width:64,height:64})],
    elements:visible===undefined?[]:[{elementId:"target",role:"button",frameId:"viewport",bounds:{x:2,y:2,width:3,height:3},visible}],events:[],evidence:[],metadata:{elementsTruncated:false}};
}
const owner="owner";
function pixels(color=0,tile=false){const rgba=new Uint8Array(64*64*4);for(let y=0;y<64;y++)for(let x=0;x<64;x++){const i=(y*64+x)*4;const v=tile&&x<8&&y<8?255:color;rgba[i]=rgba[i+1]=rgba[i+2]=v;rgba[i+3]=255;}return rgba;}
function setup(){
 let now=start,allowed=true,count=0,rgba:Uint8Array=pixels(),surface="window-1",patch:Partial<VisualPixelSample>={};
 const session=new VisualFallbackSession({ownerId:owner,environmentId:"demo",structuralAdapterId:"fixture",now:()=>now,authorize:()=>allowed,
  capture:async()=>{count++;return {environmentId:"demo",surfaceIdentity:surface,capturedAt:new Date(now).toISOString(),width:64,height:64,rgba,...patch}}});
 const request=(visible?:boolean)=>({requestedBy:owner,includeVisualEvidence:true,structural:structural(now,visible),elementId:"target"});
 return {session,request,count:()=>count,next:()=>{now+=100},set:(p:Uint8Array)=>{rgba=p},surface:(s:string)=>{surface=s},patch:(p:Partial<VisualPixelSample>)=>{patch=p},revoke:()=>{allowed=false}};
}
test("visual fallback requires owner permission and explicit opt-in; no capture for resolved structure",async()=>{
 const f=setup();
 await assert.rejects(()=>f.session.sample({...f.request(),requestedBy:"guest"}),/authorized/);
 await assert.rejects(()=>f.session.sample({...f.request(),includeVisualEvidence:false}),/opt-in/);
 assert.equal((await f.session.sample(f.request(true))).status,"not_needed");
 assert.equal((await f.session.sample(f.request(false))).status,"not_needed");
 assert.equal(f.count(),0);
});
test("visual delta reports coarse changed cells without sharing pixels or identities",async()=>{
 const f=setup();assert.equal((await f.session.sample(f.request())).relation,"initial");
 f.next();f.set(pixels(0,true));const update=await f.session.sample(f.request());
 assert.equal(update.relation,"comparable");assert.deepEqual(update.changedCells,[{column:0,row:0}]);
 assert.doesNotMatch(JSON.stringify(update),/window-1|rgba|means/);
 f.next();assert.deepEqual((await f.session.sample(f.request())).changedCells,[]);
});
test("visual baseline is detached, resets on surface change and explicit reset",async()=>{
 const f=setup();const p=pixels();f.set(p);await f.session.sample(f.request());
 for(let i=0;i<p.length;i+=4)p[i]=255;
 f.next();assert.equal((await f.session.sample(f.request())).changedCells.length,64);
 f.next();f.surface("window-2");const result=await f.session.sample(f.request());
 assert.equal(result.relation,"surface_changed");assert.deepEqual(result.changedCells,[]);
 f.session.reset();f.next();assert.equal((await f.session.sample(f.request())).relation,"initial");
});
test("rejects unbounded, stale, wrong-scope or transparent frame inputs",async()=>{
 const f=setup();
 for(const patch of [{width:100000},{rgba:new Uint8Array(2)},{capturedAt:new Date(start-1).toISOString()},{environmentId:"other"},{rgba:new Uint8Array(64*64*4)}]){
   f.patch(patch);await assert.rejects(()=>f.session.sample(f.request()));
 }
 f.patch({});await f.session.sample(f.request());
 await assert.rejects(()=>f.session.sample(f.request()),/ordering/);
 f.next();f.revoke();await assert.rejects(()=>f.session.sample(f.request()),/authorized/);
});
test("concurrent capture and reset/revocation never expose late visual state",async()=>{
 let resolve:(x:VisualPixelSample)=>void=()=>{},authorized=true;
 const session=new VisualFallbackSession({ownerId:owner,environmentId:"demo",structuralAdapterId:"fixture",now:()=>start,authorize:()=>authorized,capture:()=>new Promise(r=>{resolve=r})});
 const req={requestedBy:owner,includeVisualEvidence:true,structural:structural(start),elementId:"target"};
 const pending=session.sample(req);await assert.rejects(()=>session.sample(req),/progress/);
 session.reset();authorized=false;resolve({environmentId:"demo",surfaceIdentity:"s",width:64,height:64,capturedAt:new Date(start).toISOString(),rgba:pixels()});
 await assert.rejects(()=>pending,/permission|session changed/);
});
