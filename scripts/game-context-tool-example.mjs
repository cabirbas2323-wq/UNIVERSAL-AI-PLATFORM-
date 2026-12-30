/** Disposable in-process tutorial. Register definition with your trusted
 * local tool host and forward parsed function arguments to invoke; no model,
 * provider login, HTTP/MCP listener or game input is performed. */
import assert from "node:assert/strict";
import {createLocalGameStream,createGamePublisher,createLocalGameContextTool} from "../dist/environment/sdk.js";
assert.equal(process.env.UAP_GAME_CONTEXT_TOOL_EXAMPLE,"1","Opt in to this synthetic local tutorial.");
const scope={environmentId:"demo-game-tool",instanceId:"demo-world",frame:{id:"demo-frame",basis:"right_handed_y_up",unit:"world"}};
const actor="demo-ai",allowedIds=new Set(["fixture-player","fixture-obstacle"]);
let allowed=true;
const stream=createLocalGameStream({scope,canPublish:()=>allowed,canObserve:a=>allowed&&a===actor,canShareEntity:id=>allowedIds.has(id)});
const publisher=createGamePublisher(scope,stream.attach());
const tool=createLocalGameContextTool({adapter:stream.adapter,environmentId:scope.environmentId,actorId:actor,
  authorize:binding=>allowed&&binding.actorId===actor&&binding.environmentId===scope.environmentId});
try{
  console.log(JSON.stringify({kind:"tool_definition",fixtureOnly:true,definition:tool.definition}));
  const timestamp=Date.now();
  function publish(tick,playerX){
    const capturedAt=new Date(Math.max(Date.now(),timestamp+tick)).toISOString();
    assert.ok(publisher.publish({tick,capturedAt,paused:false,truncated:false,events:[],
      entities:[{id:"fixture-player",role:"player",x:playerX,y:1,z:0,width:1,height:2,depth:1},
      {id:"fixture-obstacle",role:"obstacle",x:12,y:0,z:0,width:2,height:2,depth:2}]}));
  }
  publish(1,2);
  const initialArgs={catalogLimit:8};
  const initial=await tool.invoke(initialArgs);
  console.log(JSON.stringify({kind:"tool_result",arguments:initialArgs,result:initial}));
  // Deterministic tutorial caller, not an AI model or automatic task planner.
  const player=initial.elementCatalog.entries.find(e=>e.role==="player");
  assert.ok(player);
  publish(2,5);
  const selectedArgs={catalogLimit:8,selectedEntityIds:[player.elementId]};
  const selected=await tool.invoke(selectedArgs);
  assert.equal(selected.geometry[0].world3D.bounds.x,5);
  console.log(JSON.stringify({kind:"tool_result",arguments:selectedArgs,result:selected}));
  await assert.rejects(tool.invoke({actorId:"other"}),{code:"invalid_input"});
  allowed=false;
  await assert.rejects(tool.invoke({}),{code:"denied"});
  console.log(JSON.stringify({kind:"fixture_complete",syntheticOnly:true,providerCalled:false,deniedAfterPolicyChange:true}));
}finally{tool.close();publisher.close();stream.close();}
