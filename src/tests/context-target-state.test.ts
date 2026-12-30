import assert from "node:assert/strict";
import test from "node:test";
import {setTimeout as wait} from "node:timers/promises";
import express, {type Request,type Response,type NextFunction} from "express";
import {TouchpointDesktopAdapter} from "../adapters/touchpoint-desktop.js";
import {AxisDirection,CoordinateFrame,CoordinateOrigin,CoordinateSpace,CoordinateUnit} from "../environment/coordinates.js";
import {EvidenceSource,type EnvironmentObservation,type ReadOnlyEnvironmentAdapter} from "../environment/models.js";
import {StructuralContextSession} from "../environment/context.js";
import {projectStructuralTargetState} from "../environment/context-target-state.js";
import {registerStructuralContextRoutes} from "../environment/context-api.js";
import {createStructuralContextClient} from "../environment/context-client.js";
import {contextResponse} from "../environment/context-client-validation.js";
import {createContextWatch} from "../environment/context-watch.js";
import {PlatformError,NotFoundError} from "../platform/models.js";

const browserScope={adapterId:"chromium-cdp-browser",environmentId:"fixture-tab"};
function sample(index=1,width=800,scale:unknown=1):EnvironmentObservation {
  const capturedAt=new Date(1_700_000_000_000+index).toISOString();
  const frameId="viewport:"+browserScope.environmentId;
  return {...browserScope,observationId:"browser-"+index,capturedAt,
    frames:[new CoordinateFrame({frameId,space:CoordinateSpace.VIEWPORT,unit:CoordinateUnit.PIXEL,
      origin:CoordinateOrigin.TOP_LEFT,xAxis:AxisDirection.POSITIVE_RIGHT,yAxis:AxisDirection.POSITIVE_DOWN,
      width,height:600,scaleFactor:1,screenOffsetX:null,screenOffsetY:null})],
    elements:[{elementId:"node",role:"button",frameId,bounds:{x:10,y:10,width:50,height:20},label:"private label"}],events:[],
    evidence:[{source:EvidenceSource.STRUCTURAL,capturedAt,reference:browserScope.environmentId,description:"private evidence"}],
    metadata:{source:"chrome-devtools-protocol",viewportUnits:"css_pixels",viewportSampleKind:"cssVisualViewport",viewportScale:scale,
      pageOrigin:"https://private.fixture.invalid",documentIdentity:"a".repeat(64),pageTitle:"private title"}};
}
function clone<T>(x:T):T {return structuredClone(x);}

test("target-state projection is explicit, bounded and tied to the current structural sample",()=>{
  const b=sample();
  const target=projectStructuralTargetState({...b,elements:[]});
  assert.deepEqual(target,{kind:"browser_visual_viewport",adapterId:browserScope.adapterId,environmentId:browserScope.environmentId,
    observation:{observationId:b.observationId,capturedAt:b.capturedAt},frameId:b.frames[0].frameId,width:800,height:600,unit:"css_pixel",visualScale:1});
  assert.doesNotMatch(JSON.stringify(target),/private|pageOrigin|documentIdentity/);
  for(const malformed of [
    {...b,adapterId:"other"}, {...b,evidence:[]}, {...b,evidence:[...b.evidence,...b.evidence]},
    {...b,evidence:b.evidence.map(e=>({...e,reference:"wrong"}))},
    {...b,metadata:{...b.metadata,viewportScale:null}},
    {...b,metadata:{...b.metadata,viewportSampleKind:"cssLayoutViewport"}},
    {...b,frames:[...b.frames,...b.frames]},
  ]) assert.equal(projectStructuralTargetState(malformed),null);
  const session=new StructuralContextSession(browserScope);
  assert.equal(session.accept(b).targetState,undefined);
  assert.equal(session.accept(sample(2),[],[],[],undefined,false).targetState,undefined);
  const next=session.accept(sample(3),[],[],[],undefined,true);
  assert.equal(next.targetState?.observation.observationId,"browser-3");
  const unknown=session.accept(sample(4,800,null),[],[],[],undefined,true);
  assert.equal(unknown.targetState,null);
});

test("client rejects unrequested, missing, contradictory, malformed or wrong-scope target-state response",()=>{
  const s=new StructuralContextSession(browserScope);
  const b=s.accept(sample(),[],["node"],[],undefined,true);
  const request={...browserScope,geometryElementIds:["node"],deltaElementIds:[],includeTargetState:true};
  assert.ok(contextResponse({context:b},request));
  assert.equal(contextResponse({context:b},{...request,includeTargetState:undefined}),undefined);
  assert.equal(contextResponse({context:b},{...request,includeTargetState:false}),undefined);
  const miss=clone(b);delete (miss as {targetState?:unknown}).targetState;
  assert.equal(contextResponse({context:miss},request),undefined);
  const unknown={...b,targetState:null};assert.deepEqual(contextResponse({context:unknown},request),unknown);
  for(const wrong of [
    {environmentId:"other"},{adapterId:"touchpoint-native-desktop"},{frameId:"viewport:other"},
    {observation:{observationId:"other",capturedAt:b.observation.capturedAt}},
    {observation:{observationId:b.observation.observationId,capturedAt:new Date().toISOString()}},
    {width:801},{height:1},{width:100001},{height:0},{visualScale:101},{visualScale:"1"},
    {unit:"backend_window_unit"},{rawLabel:"private"},{screenOffsetX:0},
  ]) assert.equal(contextResponse({context:{...b,targetState:{...b.targetState,...wrong}}},request),undefined);
  const badGeometry={...b,geometry:b.geometry?.map(item=>({...item,local2D:item.local2D&&{...item.local2D,frame:{...item.local2D.frame,origin:CoordinateOrigin.CENTER}}}))};
  assert.equal(contextResponse({context:badGeometry},request),undefined);
});

async function httpFixture(adapter:ReadOnlyEnvironmentAdapter){
  const app=express();app.use(express.json());
  const control=registerStructuralContextRoutes(app,{authorizeOwner(req){if(req.header("x-actor-user-id")!=="owner")throw new PlatformError("Owner required",403);return "owner";},
    resolveAdapter(id){if(id!==adapter.descriptor.adapterId)throw new NotFoundError("Unknown adapter");return adapter;}});
  app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>res.status(error instanceof PlatformError?error.statusCode:400).json({error:"Fixture failed"}));
  const server=app.listen(0,"127.0.0.1");await new Promise<void>((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
  const address=server.address();if(!address||typeof address==="string")throw Error("No local listener");
  const origin="http://127.0.0.1:"+address.port;
  return {origin,client:createStructuralContextClient({origin,auth:{kind:"development",actorId:"owner"}}),
    guest:createStructuralContextClient({origin,auth:{kind:"development",actorId:"guest"}}),async close(){control.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}

test("owner-only real loopback HTTP supports explicit desktop target-only demand watch and no implicit reads",async()=>{
  let active=false,width=800,reads=0;
  const scope={adapterId:"touchpoint-native-desktop",environmentId:"fixture-window"};
  const adapter=new TouchpointDesktopAdapter({runner:async req=>{
    reads++;assert.equal(req.operation,"observe");assert.equal(req.environmentId,scope.environmentId);assert.equal(req.includeLabels,false);
    return {ok:true,windows:[{id:scope.environmentId,size:[width,600],position:[-50,20],is_active:active,is_visible:true,title:"private fixture title",app:"private app"}],elements:[]};
  }});
  const f=await httpFixture(adapter);
  try{
    const request={...scope,includeTargetState:true,deltaElementIds:[]};
    await assert.rejects(f.guest.observe(request),{code:"http_error",status:403});assert.equal(reads,0);
    for(const invalid of [null,1,"true"]){
      await assert.rejects(f.client.observe({...request,includeTargetState:invalid} as never),{code:"invalid_input"});
      const invalidResponse=await fetch(f.origin+"/api/environment/context/observe",{method:"POST",headers:{"content-type":"application/json","x-actor-user-id":"owner"},body:JSON.stringify({...request,includeTargetState:invalid})});
      assert.equal(invalidResponse.status,400);
    }
    assert.equal(reads,0);
    const invalidReset=await fetch(f.origin+"/api/environment/context/reset",{method:"POST",headers:{"content-type":"application/json","x-actor-user-id":"owner"},body:JSON.stringify({...scope,includeTargetState:true})});
    assert.equal(invalidReset.status,400);assert.equal(reads,0);
    const before=await f.client.observe({...scope,deltaElementIds:[]});assert.equal(before.targetState,undefined);assert.equal(reads,1);
    const explicit=await f.client.observe(request);assert.equal(reads,2);
    assert.deepEqual(explicit.targetState,{kind:"desktop_window",adapterId:scope.adapterId,environmentId:scope.environmentId,
      observation:explicit.observation,frameId:"window:"+scope.environmentId,width:800,height:600,unit:"backend_window_unit",
      screenOffsetX:-50,screenOffsetY:20,windowActive:false,windowVisible:true});
    assert.doesNotMatch(JSON.stringify(explicit),/private|title|app/);
    assert.deepEqual(explicit.diagnoses,[]);assert.equal(explicit.geometry,undefined);
    await f.client.reset(scope);assert.equal(reads,2);
    assert.throws(()=>f.client.watch(scope,{elementIds:[],maxSamples:2,maxDurationMs:3000}),/Invalid structural/);
    const watcher=f.client.watch(scope,{elementIds:[],includeTargetState:true,minIntervalMs:250,maxIntervalMs:250,maxSamples:3,maxDurationMs:5000});
    assert.equal(reads,2);
    const first=(await watcher.next()).value;
    assert.equal(first?.kind,"initial");if(first?.kind!=="initial")assert.fail();
    assert.equal(first.context.targetState?.kind,"desktop_window");assert.equal(reads,3);
    await wait(300);assert.equal(reads,3); // demand driven, even after interval elapsed
    active=true;width=900;
    const second=(await watcher.next()).value;
    if(second?.kind!=="update")assert.fail();
    assert.ok(second.reasons.includes("target_state_changed"));assert.equal(second.context.targetState?.width,900);
    assert.equal(second.context.delta?.changes.length,0); // no unrelated element selection
    assert.equal(reads,4);
    const third=(await watcher.next()).value;assert.equal(third?.kind,"checkpoint");assert.equal(reads,5);
    assert.equal((await watcher.next()).done,true);
  }finally{await f.close();}
});

test("target-only watch emits known-to-unknown state instead of silently coalescing or guessing",async()=>{
  const s=new StructuralContextSession(browserScope);let reads=0;
  const watch=createContextWatch(async req=>{
    reads++;assert.deepEqual(req.deltaElementIds,[]);assert.deepEqual(req.diagnoseElementIds,[]);assert.equal(req.includeTargetState,true);
    return s.accept(sample(reads,800,reads===1?1:null),[],[],[],undefined,true);
  },browserScope,{elementIds:[],includeTargetState:true,minIntervalMs:250,maxIntervalMs:250,maxSamples:2,maxDurationMs:3000});
  const first=(await watch.next()).value;assert.equal(first?.kind,"initial");
  const second=(await watch.next()).value;if(second?.kind!=="update")assert.fail();
  assert.ok(second.reasons.includes("target_state_changed"));assert.equal(second.context.targetState,null);
  assert.equal(second.context.delta?.changes.length,0);assert.equal(reads,2);assert.equal((await watch.next()).done,true);
});
