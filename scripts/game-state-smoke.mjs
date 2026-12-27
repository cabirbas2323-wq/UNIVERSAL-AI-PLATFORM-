/** Standalone miniature 2D grid fixture. Not an engine, game client or external API. */
import assert from "node:assert/strict";
import {GameStateAdapter} from "../dist/adapters/game-state.js";
import {StructuralContextSession} from "../dist/environment/context.js";
let now=Date.now(),tick=0,x=0,paused=false,events=[];
const environmentId="grid-fixture";
function step(kind){
  now+=10; tick++;
  events=[];
  if(kind==="pause"){paused=true;events.push("game_paused");}
  else if(kind==="resume"){paused=false;events.push("game_resumed");}
  else if(!paused){if(x+1===2) events.push("collision_reported");else {x++;events.push("entity_moved");}}
}
const adapter=new GameStateAdapter({environmentId,authorize:a=>a==="fixture-owner",now:()=>now,readState:async()=>({
  schemaVersion:1,environmentId,instanceId:"fixture-run",tick,capturedAt:new Date(now).toISOString(),
  width:5,height:5,paused,truncated:false,
  entities:[{id:"player",role:"player",x,y:0,width:1,height:1},{id:"wall",role:"obstacle",x:2,y:0,width:1,height:1}],
  events:events.map((kind,index)=>({id:`e:${tick}:${index}`,kind,tick,occurredAt:new Date(now).toISOString()}))
})});
const context=new StructuralContextSession({adapterId:adapter.descriptor.adapterId,environmentId});
const sample=async()=>{const o=await adapter.observe({environmentId,requestedBy:"fixture-owner"});return {o,update:context.accept(o)}};
await sample();step("move");const moved=await sample();
assert.equal(moved.o.elements[0].bounds.x,1);
assert.ok(moved.update.delta.changes.some(c=>c.fields.includes("bounds")));
step("move");const collision=await sample();assert.equal(collision.o.elements[0].bounds.x,1);assert.deepEqual(collision.update.eventSummary.counts,[{kind:"collision_reported",count:1}]);
step("pause");const pause=await sample();assert.equal(pause.o.metadata.gamePaused,true);
step("move");const blocked=await sample();assert.equal(blocked.o.elements[0].bounds.x,1);assert.deepEqual(blocked.update.eventSummary.counts,[]);
step("resume");const resume=await sample();assert.equal(resume.o.metadata.gamePaused,false);
assert.throws(()=>resume.o.frames[0].toScreenPoint({x:1,y:0}));
console.log("PASS local grid fixture: movement delta, collision report, pause/resume, no physical screen projection");
