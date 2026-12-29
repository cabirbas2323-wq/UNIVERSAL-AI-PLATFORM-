import assert from "node:assert/strict";
import {test} from "node:test";
import {GameStateAdapter} from "../adapters/game-state.js";
import {StructuralContextSession} from "../environment/context.js";
import {CoordinateSpace,CoordinateUnit} from "../environment/coordinates.js";
const t=Date.parse("2026-12-27T00:00:00.000Z");
function state(overrides:Record<string,unknown>={}){
  return {schemaVersion:1,environmentId:"demo",instanceId:"arena",tick:1,width:30,height:20,paused:false,truncated:false,
    capturedAt:new Date(t).toISOString(),entities:[{id:"p1",role:"player",x:2,y:4,width:1,height:1,privateName:"secret",raw:{account:"secret"}}],
    events:[],...overrides};
}
const req={environmentId:"demo",requestedBy:"owner"};
function fixture(initial=state()){
  let current:unknown=initial,allowed=true,now=t;
  const adapter=new GameStateAdapter({environmentId:"demo",readState:async()=>current,authorize:(actor,env)=>allowed&&actor==="owner"&&env==="demo",now:()=>now});
  return {adapter,set:(value:unknown)=>{current=value;},revoke:()=>{allowed=false;},advance:(n:number)=>{now=t+n;}};
}
test("bounded game state is world-local and contains no raw personal attributes",async()=>{
  const {adapter}=fixture();
  const result=await adapter.observe(req);
  assert.equal(result.frames[0].space,CoordinateSpace.GAME_WORLD); assert.equal(result.frames[0].unit,CoordinateUnit.WORLD);
  assert.equal(result.frames[0].screenOffsetX,null); assert.throws(()=>result.frames[0].toScreenPoint({x:2,y:4}));
  assert.deepEqual(result.elements[0].bounds,{x:2,y:4,width:1,height:1});
  assert.equal(result.elements[0].visible,undefined);
  assert.doesNotMatch(JSON.stringify(result),/secret|p1|arena/);
});
test("moving game entity produces geometry delta; events are count-only and scope-bound",async()=>{
  const f=fixture();const first=await f.adapter.observe(req);
  const context=new StructuralContextSession({adapterId:f.adapter.descriptor.adapterId,environmentId:"demo"});
  context.accept(first);f.advance(1000);
  f.set(state({tick:2,capturedAt:new Date(t+1000).toISOString(),entities:[{id:"p1",role:"player",x:3,y:4,width:1,height:1}],
    events:[{id:"move1",kind:"entity_moved",tick:2,occurredAt:new Date(t+999).toISOString(),payload:{raw:"secret"}}]}));
  const second=await f.adapter.observe(req);assert.equal(second.elements[0].elementId,first.elements[0].elementId);
  const update=context.accept(second,[second.elements[0].elementId]);
  assert.deepEqual(update.delta?.changes,[{subject:"element",id:second.elements[0].elementId,kind:"changed",fields:["bounds"]}]);
  assert.deepEqual(update.eventSummary.counts,[{kind:"entity_moved",count:1}]);
  assert.deepEqual(second.events[0].payload,{});
  assert.ok(update.diagnoses[0].findings.some(f=>f.code==="geometry_unavailable"));
  assert.doesNotMatch(JSON.stringify(update),/move1|secret/);
});
test("new world identity ends continuity and old world cannot replay",async()=>{
  const f=fixture();const first=await f.adapter.observe(req);
  const context=new StructuralContextSession({adapterId:f.adapter.descriptor.adapterId,environmentId:"demo"});
  context.accept(first); f.advance(1000); f.set(state({instanceId:"new-world",tick:0,capturedAt:new Date(t+1000).toISOString()}));
  const newWorld=await f.adapter.observe(req);const next=context.accept(newWorld);
  assert.notEqual(first.elements[0].elementId,newWorld.elements[0].elementId);
  assert.equal(next.delta?.worldBoundaryChanged,true);
  assert.equal(next.delta?.changes.some(c=>c.subject==="element"),false);
  f.set(state({capturedAt:new Date(t+1000).toISOString()}));
  await assert.rejects(()=>f.adapter.observe(req),/Retired/);
});
test("rejects invalid, stale, forged scope, duplicate, oversized and future game snapshots",async()=>{
  const f=fixture();
  for(const bad of [state({environmentId:"other"}),state({tick:-1}),state({capturedAt:new Date(t-5001).toISOString()}),state({capturedAt:new Date(t+1001).toISOString()}),state({capturedAt:"2026-02-30T00:00:00.000Z"}),state({entities:Array(513).fill({})}),state({entities:[{id:"a",role:"player",x:NaN,y:0,width:1,height:1}]}),state({entities:[{id:"a",role:"player",x:0,y:0,width:-1,height:1}]}),state({events:[{id:"a",kind:"unknown",tick:1,occurredAt:new Date(t).toISOString()}]}),state({entities:Array(2).fill({id:"a",role:"npc",x:0,y:0,width:1,height:1})})]){
    f.set(bad);await assert.rejects(()=>f.adapter.observe(req));
  }
  f.set(state());await f.adapter.observe(req);
  f.set(state({tick:0}));await assert.rejects(()=>f.adapter.observe(req),/tick moved backwards/);
  f.set(state({paused:true}));await assert.rejects(()=>f.adapter.observe(req),/changed without a new tick/);
});
test("only authorized caller may sample and revocation during read prevents result",async()=>{
  let allowed=true,release:(s:unknown)=>void=()=>{};
  const adapter=new GameStateAdapter({environmentId:"demo",now:()=>t,authorize:(actor)=>allowed&&actor==="owner",
    readState:()=>new Promise(resolve=>{release=resolve;})});
  await assert.rejects(()=>adapter.observe({...req,requestedBy:"guest"}),/not authorized/);
  await assert.rejects(()=>adapter.observe({...req,includeVisualEvidence:true}),/structural/);
  const pending=adapter.observe(req);
  await assert.rejects(()=>adapter.observe(req),/in flight/);allowed=false;release(state());
  await assert.rejects(()=>pending,/authorization changed/);
});

test("same-tick game evidence accepts event reordering and rejects changed events", async () => {
  const f = fixture();
  const event = { id: "event-a", kind: "game_paused", tick: 1, occurredAt: new Date(t).toISOString() };
  const move = { ...event, id: "event-b", kind: "entity_moved" };
  f.set(state({ events: [event, move] }));
  const first = await f.adapter.observe(req);
  f.set(state({ events: [move, event] }));
  const reordered = await f.adapter.observe(req);
  assert.equal(reordered.evidence[0].reference, first.evidence[0].reference);
  f.set(state({ events: [move, { ...event, kind: "game_resumed" }] }));
  await assert.rejects(f.adapter.observe(req), /changed without a new tick/);
});
