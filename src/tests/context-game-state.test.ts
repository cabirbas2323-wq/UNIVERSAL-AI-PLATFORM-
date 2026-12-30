import assert from "node:assert/strict";
import test from "node:test";
import {GameStateAdapter,StructuralContextSession,projectStructuralGameState,type EnvironmentObservation,
  CoordinateSpace,CoordinateUnit,EvidenceSource} from "../environment/sdk.js";
import {createLocalGameStream} from "../adapters/game-stream/local.js";
import {createGamePublisher} from "../adapters/game-stream/publisher.js";
import {contextResponse} from "../environment/context-client-validation.js";
import type {GameScope} from "../adapters/game-stream/protocol.js";
const start=Date.parse("2026-12-30T00:00:00.000Z");
const env="game-fixture",actor="fixture-owner";
function raw(index=1,paused=false,three=false){
  return {schemaVersion:three?2:1,environmentId:env,instanceId:"PRIVATE-INSTANCE",
    tick:index,capturedAt:new Date(start+index*100).toISOString(),paused,truncated:false,
    ...(three?{basis:"right_handed_y_up"}:{width:50,height:40}),
    entities:[{id:"PRIVATE-ENTITY",role:"player",x:2,y:3,width:1,height:1,...(three?{z:5,depth:2}:{}),privateName:"PRIVATE-NAME"}],
    events:[]};
}
function harness(three=false){
  let current:unknown=raw(1,false,three),allowed=true,reads=0;
  const adapter=new GameStateAdapter({environmentId:env,dimension:three?"3d":"2d",
    readState:async()=>{reads++;return current;},authorize:a=>allowed&&a===actor,now:()=>start+1000});
  return {adapter,request:{environmentId:env,requestedBy:actor},reads:()=>reads,
    set(v:unknown){current=v;},revoke(){allowed=false;}};
}
const include={includeGameState:true};
function accept(s:StructuralContextSession,o:EnvironmentObservation,options=include){
  return s.accept(o,[],[],[],undefined,undefined,undefined,options);
}
test("explicit local host-only 2D game state projects bound pause/tick/world quantities without extra reads",async()=>{
  const f=harness();
  await assert.rejects(f.adapter.observe({...f.request,requestedBy:"guest"}),{statusCode:403});
  assert.equal(f.reads(),0);
  const s=new StructuralContextSession({adapterId:f.adapter.descriptor.adapterId,environmentId:env});
  const first=await f.adapter.observe(f.request);
  assert.equal(s.accept(first).gameState,undefined);assert.equal(f.reads(),1);
  const direct=projectStructuralGameState(first);
  assert.equal(direct?.dimension,"2d");assert.deepEqual(direct?.observation,{observationId:first.observationId,capturedAt:first.capturedAt});
  assert.deepEqual(direct?.world,{frameId:first.frames[0].frameId,basis:"x_right_y_down",unit:"world",sourceUnit:null,width:50,height:40});
  assert.equal(direct?.sampleEvidenceRef,first.evidence[0].reference);assert.equal(direct?.paused,false);assert.equal(direct?.tick,1);
  assert.equal(direct?.screenProjectionAvailable,false);assert.equal(f.reads(),1);
  f.set({...raw(2,true),events:[{id:"PRIVATE-PAUSE-EVENT",kind:"game_paused",tick:2,occurredAt:new Date(start+200).toISOString(),payload:{private:"secret"}}]});
  const second=await f.adapter.observe(f.request),update=accept(s,second);
  assert.deepEqual(update.gameState,projectStructuralGameState(second));
  assert.equal(update.gameState?.tick,2);assert.equal(update.gameState?.paused,true);
  assert.equal(update.gameState?.observedEntityCount,1);assert.equal(update.gameState?.entitiesTruncated,false);
  assert.deepEqual(update.eventSummary.counts,[{kind:"game_paused",count:1}]);assert.equal(f.reads(),2);
  // The HTTP client wire deliberately cannot consume this host-only field.
  assert.equal(contextResponse({context:update},{adapterId:f.adapter.descriptor.adapterId,environmentId:env,deltaElementIds:[]}),undefined);
  assert.doesNotMatch(JSON.stringify(update),/PRIVATE-|sourceGameFrame|secret/);
  f.set(raw(3,false));const third=await f.adapter.observe(f.request);
  assert.equal(accept(s,third,{includeGameState:false}).gameState,undefined);
  f.revoke();await assert.rejects(f.adapter.observe(f.request),{statusCode:403});
  assert.equal(f.reads(),3);
});
test("3D state retains world basis without invented 2D extents, even for explicitly empty samples",async()=>{
  const f=harness(true);
  const first=await f.adapter.observe(f.request);
  const state=projectStructuralGameState(first);assert.equal(state?.dimension,"3d");
  assert.deepEqual(state?.world,{frameId:first.elements[0].worldGeometry3D?.frameId,basis:"right_handed_y_up",unit:"world",sourceUnit:null});
  assert.equal(state?.screenProjectionAvailable,false);
  f.set({...raw(2,true,true),entities:[],truncated:true});
  const empty=await f.adapter.observe(f.request);
  assert.deepEqual(projectStructuralGameState(empty)?.world,{frameId:null,basis:"right_handed_y_up",unit:"world",sourceUnit:null});
  assert.equal(projectStructuralGameState(empty)?.observedEntityCount,0);
  assert.equal(projectStructuralGameState(empty)?.paused,true);
  assert.equal(projectStructuralGameState(empty)?.entitiesTruncated,true);
  const s=new StructuralContextSession({adapterId:f.adapter.descriptor.adapterId,environmentId:env});
  accept(s,first);
  f.set({...raw(0,false,true),capturedAt:new Date(start+300).toISOString(),instanceId:"PRIVATE-NEW-WORLD"});
  const newWorld=await f.adapter.observe(f.request),update=accept(s,newWorld);
  assert.equal(update.delta?.worldBoundaryChanged,true);assert.notEqual(update.gameState?.worldIdentity,state?.worldIdentity);
  assert.equal(update.gameState?.tick,0);assert.equal(update.gameState?.paused,false);
});
test("game projection refuses malformed world identity, metadata, API evidence, coordinates and mixed dimensions",async()=>{
  const f=harness(),o=await f.adapter.observe(f.request),m=o.metadata;
  for(const patch of [{gamePaused:"false"},{gamePaused:null},{gameTick:-1},{gameTick:1.5},{gameTick:"1"},
    {gameDimension:"3d"},{worldIdentity:"wrong"},{sourceIdentity:"a".repeat(64)},{sourceRevision:99},
    {sourceRevisionSemantics:"unknown"},{screenProjectionAvailable:true},{screenProjectionAvailable:undefined},
    {elementsTruncated:undefined},{sourceGameUnit:"block"},{sourceGameUnit:"PRIVATE"}]){
    assert.equal(projectStructuralGameState({...o,metadata:{...m,...patch}}),null);
  }
  for(const evidence of [[],[...o.evidence,...o.evidence],o.evidence.map(e=>({...e,reference:"PRIVATE"})),
      o.evidence.map(e=>({...e,capturedAt:new Date(start).toISOString()})),o.evidence.map(e=>({...e,source:EvidenceSource.STRUCTURAL}))]){
    assert.equal(projectStructuralGameState({...o,evidence}),null);
  }
  for(const patch of [{space:CoordinateSpace.VIEWPORT},{unit:CoordinateUnit.PIXEL},{width:1e10},{scaleFactor:2},{screenOffsetX:0,screenOffsetY:0},
    {frameId:"game:"+"b".repeat(64)}]){
    assert.equal(projectStructuralGameState({...o,frames:[{...o.frames[0],...patch}] as typeof o.frames}),null);
  }
  assert.equal(projectStructuralGameState({...o,elements:[o.elements[0],o.elements[0]]}),null);
  assert.equal(projectStructuralGameState({...o,elements:[{...o.elements[0],frameId:"other"}]}),null);
  const f3=harness(true),three=await f3.adapter.observe(f3.request);
  assert.equal(projectStructuralGameState({...three,frames:o.frames}),null);
  assert.equal(projectStructuralGameState({...three,elements:[{...three.elements[0],bounds:{x:0,y:0,width:1,height:1}}]}),null);
  const g=three.elements[0].worldGeometry3D!;
  const another={...three.elements[0],elementId:"game:"+"a".repeat(64),worldGeometry3D:{...g,frameId:"game:"+"c".repeat(64)}};
  assert.equal(projectStructuralGameState({...three,elements:[three.elements[0],another]}),null);
  assert.equal(projectStructuralGameState({...o,adapterId:"chromium-cdp-browser"}),null);
  const s=new StructuralContextSession({adapterId:f.adapter.descriptor.adapterId,environmentId:env});
  for(const option of [{includeGameState:"yes"},{unknown:true},Object.create({includeGameState:true}),null,true]){
    assert.throws(()=>accept(s,o,option as never),/Invalid host structural context options/);
  }
  assert.equal(accept(s,o).sampleSequence,1);
});
test("configured local game stream retains explicit origin unit without exposing producer identity or frame path",async()=>{
  const binding:GameScope={environmentId:env,instanceId:"PRIVATE-INSTANCE",
    frame:{id:"PRIVATE-SOURCE-FRAME",basis:"right_handed_y_up",unit:"block"}};
  let allow=true,now=start+100;
  const stream=createLocalGameStream({scope:binding,canPublish:()=>allow,canObserve:a=>allow&&a===actor,canShareEntity:()=>true,now:()=>now});
  const pub=createGamePublisher(binding,stream.attach());
  const entity={id:"PRIVATE-ENTITY",role:"player" as const,x:1,y:2,z:3,width:1,height:1,depth:1};
  try{
    assert.equal(pub.publish({tick:1,capturedAt:new Date(now).toISOString(),paused:false,truncated:false,entities:[entity],events:[]}),true);
    const first=await stream.adapter.observe({environmentId:env,requestedBy:actor});
    const context=new StructuralContextSession({adapterId:stream.adapter.descriptor.adapterId,environmentId:env});
    const state=accept(context,first).gameState;
    assert.equal(state?.world.sourceUnit,"block");assert.equal(state?.world.unit,"world");assert.equal(state?.tick,1);
    now+=100;
    assert.equal(pub.publish({tick:2,capturedAt:new Date(now).toISOString(),paused:true,truncated:false,entities:[entity],
      events:[{kind:"game_paused",tick:2,occurredAt:new Date(now).toISOString()}]}),true);
    const update=accept(context,await stream.adapter.observe({environmentId:env,requestedBy:actor}));
    assert.equal(update.gameState?.paused,true);assert.equal(update.gameState?.tick,2);
    assert.deepEqual(update.eventSummary.counts,[{kind:"game_paused",count:1}]);
    assert.doesNotMatch(JSON.stringify(update),/PRIVATE-|sourceGameFrame/);
    allow=false;await assert.rejects(stream.adapter.observe({environmentId:env,requestedBy:actor}),{statusCode:403});
  }finally{stream.close();}
});
