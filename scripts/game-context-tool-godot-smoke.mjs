/** Actual installed Godot existing owned disposable 2D fixture -> local
 * stream -> fixed game context function-tool. No external game/AI provider. */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {createLocalGameStream,createGamePublisher,createLocalGameContextTool} from "../dist/environment/sdk.js";
import {godotGameSample} from "../dist/adapters/game-stream/publisher.js";
import {GODOT_STATE_PREFIX} from "../dist/adapters/godot-state-line.js";
assert.equal(process.env.UAP_GAME_CONTEXT_TOOL_FIXTURE,"1","Explicit owned fixture opt-in required.");
const executable=process.env.GODOT_EXECUTABLE;
assert.ok(executable&&isAbsolute(executable),"Trusted absolute Godot executable path required.");
const project=resolve(dirname(fileURLToPath(import.meta.url)),"../integrations/godot");
const scratch=await mkdtemp(join(tmpdir(),"uap-game-context-tool-godot-"));
const scope={environmentId:"godot-demo",instanceId:"world-1",frame:{id:"fixture-world",basis:"x_right_y_down",unit:"world",width:100,height:100}};
const actor="fixture-owner",ids=new Set(["player","wall","rotated"]);
let permitted=true,reads=0;
const stream=createLocalGameStream({scope,canPublish:b=>permitted&&b.environmentId===scope.environmentId&&b.instanceId===scope.instanceId,
  canObserve:a=>permitted&&a===actor,canShareEntity:id=>ids.has(id)});
const publisher=createGamePublisher(scope,stream.attach());
const counted={descriptor:stream.adapter.descriptor,async observe(request){reads++;assert.equal(request.environmentId,scope.environmentId);assert.equal(request.requestedBy,actor);return stream.adapter.observe(request);}};
const tool=createLocalGameContextTool({adapter:counted,environmentId:scope.environmentId,actorId:actor,
  authorize:binding=>permitted&&binding.actorId===actor&&binding.environmentId===scope.environmentId});
try{
  await assert.rejects(tool.invoke({environmentId:"external"}),{code:"invalid_input"});assert.equal(reads,0);
  const safeEnv=Object.fromEntries(["PATH","LANG","LC_ALL","SYSTEMROOT","SystemRoot","WINDIR","TEMP","TMP","LD_LIBRARY_PATH"]
    .flatMap(key=>typeof process.env[key]==="string"?[[key,process.env[key]]]:[]));
  const {stdout,stderr}=await promisify(execFile)(executable,["--headless","--path",project,"--script","res://demo/fixture.gd"],{
    timeout:12000,maxBuffer:512*1024,cwd:project,windowsHide:true,
    env:{...safeEnv,HOME:scratch,USERPROFILE:scratch,XDG_DATA_HOME:join(scratch,"data"),XDG_CACHE_HOME:join(scratch,"cache"),XDG_CONFIG_HOME:join(scratch,"config")}
  });
  assert.doesNotMatch(stderr,/SCRIPT ERROR|Parse Error|ERROR:/);
  const lines=stdout.split(/\r?\n/).filter(line=>line.startsWith(GODOT_STATE_PREFIX));
  assert.equal(lines.length,7);
  const results=[];let selectedId;
  for(const line of lines){
    const sample=godotGameSample(line,scope);
    assert.ok(sample.entities.every(e=>ids.has(e.id)));
    assert.ok(publisher.publish(sample));
    const result=await tool.invoke({catalogLimit:8,selectedEntityIds:selectedId?[selectedId]:[]});
    assert.equal(result.gameState.tick,sample.tick);assert.deepEqual(result.observation,result.gameState.observation);
    assert.equal(result.gameState.world.sourceUnit,"world");assert.equal(result.gameState.dimension,"2d");
    assert.equal(result.gameState.screenProjectionAvailable,false);assert.equal(result.eventSummary.sourceContinuity,"initial");
    assert.ok(!("delta" in result));
    selectedId??=result.elementCatalog.entries.find(e=>e.role==="player")?.elementId;
    assert.ok(selectedId);results.push(result);
  }
  assert.equal(reads,7);
  assert.equal(results[1].geometry[0].local2D.bounds.x,14);
  assert.equal(results[3].gameState.paused,true);assert.equal(results[5].gameState.paused,false);
  assert.equal(results[6].gameState.entitiesTruncated,true);
  assert.equal(results[6].gameState.observedEntityCount,2);
  assert.doesNotMatch(JSON.stringify(results),/private_(player|input)|world-1|fixture-world|sourceGameFrame|actorId|"payload":/);
  permitted=false;await assert.rejects(tool.invoke({}),{code:"denied"});assert.equal(reads,7);
  console.log(stdout.split(/\r?\n/).find(line=>line.startsWith("Godot Engine"))??"Godot version unreported");
  console.log(JSON.stringify({passed:true,realEngine:"Godot",fixtureOnly:true,hostFunctionTool:true,providerCalled:false,
    exactAuthorizedReads:reads,rejectedBeforeRead:true,movementX:14,pauseResume:true,retainedBaseline:false,rawPrivateDataExcluded:true}));
}finally{tool.close();publisher.close();stream.close();await rm(scratch,{recursive:true,force:true});}
