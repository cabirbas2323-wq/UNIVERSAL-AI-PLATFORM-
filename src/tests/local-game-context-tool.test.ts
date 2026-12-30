import assert from "node:assert/strict";
import test from "node:test";
import {GameStateAdapter,createLocalGameContextTool,createLocalGameStream,createGamePublisher,
  type ReadOnlyEnvironmentAdapter,type EnvironmentObservation,type LocalGameToolBinding} from "../environment/sdk.js";
import {PlatformError} from "../platform/models.js";
import type {GameScope} from "../adapters/game-stream/protocol.js";
const scope:GameScope={environmentId:"fixture-tool",instanceId:"private-instance",frame:{id:"private-frame",basis:"right_handed_y_up",unit:"block"}};
const actor="fixture-owner";
const entity={id:"private-player",role:"player" as const,x:1,y:2,z:3,width:1,height:2,depth:1};
const wall={id:"private-wall",role:"obstacle" as const,x:12,y:2,z:3,width:1,height:2,depth:1};
const missing="game:"+"0".repeat(64);
function deferred<T>(){let resolve!:(v:T)=>void,reject!:(e:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function rawState(){return {schemaVersion:2,environmentId:scope.environmentId,instanceId:scope.instanceId,basis:"right_handed_y_up",
  tick:1,capturedAt:new Date(1_800_000_000_000).toISOString(),paused:false,truncated:false,entities:[entity],events:[]};}
async function fixedSample():Promise<EnvironmentObservation>{
  const a=new GameStateAdapter({dimension:"3d",environmentId:scope.environmentId,readState:async()=>rawState(),authorize:x=>x===actor,now:()=>1_800_000_000_000});
  return a.observe({environmentId:scope.environmentId,requestedBy:actor});
}
function configured(sample:EnvironmentObservation,read:()=>Promise<EnvironmentObservation>,check:(b:LocalGameToolBinding)=>boolean=()=>true,timeoutMs?:number){
  let calls=0;
  const adapter:ReadOnlyEnvironmentAdapter={descriptor:{adapterId:sample.adapterId,displayName:"Fixture game",version:"1",supportedSpaces:[],capabilities:[],metadata:{}},
    async observe(req){calls++;assert.equal(req.environmentId,scope.environmentId);assert.equal(req.requestedBy,actor);assert.equal(req.includeLabels,false);assert.equal(req.includePageTitle,false);assert.equal(req.includeVisualEvidence,false);return read();}};
  return {tool:createLocalGameContextTool({adapter,environmentId:scope.environmentId,actorId:actor,authorize:check,timeoutMs}),calls:()=>calls,adapter};
}

test("fixed host game function-tool returns one authorized disposable stream sample; no raw data or prior baseline",async()=>{
  let now=1_800_000_000_000,reads=0,allowed=true,shareWall=true;
  const stream=createLocalGameStream({scope,canPublish:()=>true,canObserve:a=>allowed&&a===actor,
    canShareEntity:id=>id!==wall.id||shareWall,now:()=>now});
  const publisher=createGamePublisher(scope,stream.attach());
  const counted={descriptor:stream.adapter.descriptor,async observe(req:Parameters<typeof stream.adapter.observe>[0]){
    reads++;assert.equal(req.requestedBy,actor);assert.equal(req.environmentId,scope.environmentId);return stream.adapter.observe(req);}};
  const tool=createLocalGameContextTool({adapter:counted,environmentId:scope.environmentId,actorId:actor,authorize:b=>{
    assert.deepEqual(b,{adapterId:"game-state-3d",environmentId:scope.environmentId,actorId:actor});assert.ok(Object.isFrozen(b));return allowed;}});
  function publish(tick:number,entities:[typeof entity|typeof wall,...(typeof entity|typeof wall)[]],paused=false){
    const capturedAt=new Date(now).toISOString();
    assert.equal(publisher.publish({tick,capturedAt,paused,truncated:false,entities,
      events:tick===2?[{kind:"game_paused",tick,occurredAt:capturedAt}]:[]}),true);
  }
  try{
    assert.equal(tool.definition.name,"uap_read_local_game_context");
    assert.equal(tool.definition.inputSchema.additionalProperties,false);assert.ok(Object.isFrozen(tool.definition));assert.equal(reads,0);
    publish(1,[entity,wall]);const first=await tool.invoke({});
    assert.equal(reads,1);assert.equal(first.gameState.tick,1);assert.equal(first.gameState.paused,false);assert.equal(first.gameState.world.sourceUnit,"block");
    assert.equal(first.elementCatalog.entries.length,2);assert.deepEqual(first.geometry,[]);
    assert.deepEqual(first.observation,first.gameState.observation);assert.deepEqual(first.observation,first.elementCatalog.observation);
    assert.ok(!("delta" in first));assert.equal(first.eventSummary.sourceContinuity,"initial");
    const player=first.elementCatalog.entries.find(e=>e.role==="player")!.elementId;
    const oldWall=first.elementCatalog.entries.find(e=>e.role==="obstacle")!.elementId;
    now+=100;publish(2,[{...entity,z:7},wall],true);
    const second=await tool.invoke({catalogLimit:1,selectedEntityIds:[player,missing]});
    assert.equal(reads,2);assert.equal(second.gameState.paused,true);assert.equal(second.gameState.tick,2);
    assert.equal(second.elementCatalog.entries.length,1);assert.equal(second.elementCatalog.outputTruncated,true);
    assert.equal(second.geometry[0].world3D?.bounds.z,7);assert.equal(second.geometry[1].presence,"not_observed");
    assert.deepEqual(second.eventSummary.counts,[{kind:"game_paused",count:1}]);
    assert.equal(second.eventSummary.sourceContinuity,"initial"); // no retained cross-read baseline
    assert.doesNotMatch(JSON.stringify([first,second]),/private-(instance|frame|player|wall)|actorId|sourceGameFrame|"payload":/);
    // Explicit new sharing policy: old entity is withheld by the producer;
    // neither a stale result nor previous IDs escape the tool.
    shareWall=false;now+=100;publish(3,[entity]);
    const third=await tool.invoke({selectedEntityIds:[player]});
    assert.equal(reads,3);assert.equal(third.elementCatalog.observedCount,1);
    assert.doesNotMatch(JSON.stringify(third),new RegExp(oldWall));
    allowed=false;
    await assert.rejects(tool.invoke({}),{code:"denied"});assert.equal(reads,3);
  }finally{tool.close();publisher.close();stream.close();}
});
test("malformed or arbitrary tool args fail before touching fixed game scope; getters and raw errors are not exposed",async()=>{
  const sample=await fixedSample(),f=configured(sample,async()=>sample);
  let got=0;
  const getter=Object.defineProperty({},"catalogLimit",{enumerable:true,get:()=>{got++;return 1;}});
  const arrayGetter=Object.defineProperty([],"0",{enumerable:true,get:()=>{got++;return sample.elements[0].elementId;}});
  for(const args of [null,[], {actorId:"other"},{environmentId:"other"},{adapterId:"other"},{path:"private-path"},{command:"private-command"},
    {catalogLimit:0},{catalogLimit:65},{catalogLimit:"1"},{catalogLimit:NaN},{selectedEntityIds:null},{selectedEntityIds:["raw-id"]},
    {selectedEntityIds:[missing,missing]},{selectedEntityIds:Array(17).fill(missing)},{selectedEntityIds:Array(1)},
    getter,{selectedEntityIds:arrayGetter}]){
    await assert.rejects(f.tool.invoke(args),{code:"invalid_input"});
  }
  assert.equal(got,0);assert.equal(f.calls(),0);
  const out=await f.tool.invoke({});assert.ok(out.gameState);assert.equal(f.calls(),1);
  f.tool.close();await assert.rejects(f.tool.invoke({}),{code:"closed"});
  for(const failure of [new Error("PRIVATE-RAW-GAME-ERROR"),new PlatformError("PRIVATE-DENIED",403)]){
    const failed=configured(sample,async()=>{throw failure;});
    await assert.rejects(failed.tool.invoke({}),error=>{
      assert.equal((error as {code:string}).code,failure instanceof PlatformError?"denied":"unavailable");
      assert.doesNotMatch(String(error),/PRIVATE/);return true;
    });
  }
});
test("after-await authorization, final delivery fence, close, timeout and one in-flight slot fail closed",async()=>{
  const sample=await fixedSample();
  const copyRead=deferred<EnvironmentObservation>(),copy=configured(sample,()=>copyRead.promise);
  const ids=[sample.elements[0].elementId];
  const copied=copy.tool.invoke({selectedEntityIds:ids});
  ids[0]=missing;copyRead.resolve(sample);
  assert.equal((await copied).geometry[0].elementId,sample.elements[0].elementId);
  copy.tool.close();
  let allowed=true,read=deferred<EnvironmentObservation>();
  const f=configured(sample,()=>read.promise,()=>allowed);
  const pending=f.tool.invoke({selectedEntityIds:[sample.elements[0].elementId]});
  await assert.rejects(f.tool.invoke({}),{code:"busy"});assert.equal(f.calls(),1);
  allowed=false;read.resolve(sample);await assert.rejects(pending,{code:"denied"});assert.equal(f.calls(),1);
  allowed=true;read=deferred<EnvironmentObservation>();const closing=f.tool.invoke({});
  f.tool.close();await assert.rejects(closing,{code:"closed"});read.resolve(sample);
  await assert.rejects(f.tool.invoke({}),{code:"closed"});
  let checks=0;
  const delivery=configured(sample,async()=>sample,()=>++checks<4);
  await assert.rejects(delivery.tool.invoke({}),{code:"denied"});assert.equal(delivery.calls(),1);
  const delayed=deferred<EnvironmentObservation>();
  let current=delayed.promise;
  const timed=configured(sample,()=>current,()=>true,500);
  await assert.rejects(timed.tool.invoke({}),{code:"timeout"});assert.equal(timed.calls(),1);
  await assert.rejects(timed.tool.invoke({}),{code:"busy"});assert.equal(timed.calls(),1);
  delayed.resolve(sample);await new Promise(resolve=>setImmediate(resolve));
  current=Promise.resolve(sample);
  assert.ok((await timed.tool.invoke({})).gameState);assert.equal(timed.calls(),2);
  timed.tool.close();
});
test("tool rejects wrong sample scope or unknown game evidence without returning a partial or stale result",async()=>{
  const sample=await fixedSample();
  for(const bad of [{...sample,environmentId:"other"}, {...sample,adapterId:"game-state-2d"},
    {...sample,evidence:[]},{...sample,metadata:{...sample.metadata,gamePaused:"false"}}]){
    const f=configured(sample,async()=>bad);
    await assert.rejects(f.tool.invoke({}),{code:"unavailable"});assert.equal(f.calls(),1);f.tool.close();
  }
  const f=configured(sample,async()=>sample);
  (f.adapter.descriptor as {adapterId:string}).adapterId="game-state-2d";
  await assert.rejects(f.tool.invoke({}),{code:"unavailable"});assert.equal(f.calls(),0);
});
