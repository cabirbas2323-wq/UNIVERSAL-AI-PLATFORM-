/** Real local headless Godot engine + opt-in exporter + compiled UAP adapter.
 * No external game, network, real inputs or user data. */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {GameStateAdapter} from "../dist/adapters/game-state.js";
import {GODOT_STATE_3D_PREFIX,parseGodotStateLine} from "../dist/adapters/godot-state-line.js";
import {StructuralContextSession} from "../dist/environment/context.js";
import {verifyStructuralAction} from "../dist/environment/action-verification.js";
import {verifyGamePauseState} from "../dist/environment/game-pause-verification.js";
import {verifyGameWorldDestination} from "../dist/environment/game-destination-verification.js";

const executable=process.env.GODOT_EXECUTABLE??"godot";
if(executable!=="godot" && !isAbsolute(executable)) throw new Error("GODOT_EXECUTABLE must be an absolute trusted path");
const project=resolve(dirname(fileURLToPath(import.meta.url)),"../integrations/godot");
const scratch=await mkdtemp(join(tmpdir(),"uap-godot-smoke-"));
try{
 const safeEnv=Object.fromEntries(["PATH","LANG","LC_ALL","SYSTEMROOT","SystemRoot","WINDIR","TEMP","TMP","LD_LIBRARY_PATH"].flatMap(key=>typeof process.env[key]==="string"?[[key,process.env[key]]]:[]));
 const {stdout,stderr}=await promisify(execFile)(executable,["--headless","--path",project,"--script","res://demo/fixture_3d.gd"],{
   timeout:12000,maxBuffer:512*1024,cwd:project,windowsHide:true,
   env:{...safeEnv,HOME:scratch,USERPROFILE:scratch,XDG_DATA_HOME:join(scratch,"data"),XDG_CACHE_HOME:join(scratch,"cache"),XDG_CONFIG_HOME:join(scratch,"config")}
 });
 assert.doesNotMatch(stderr,/SCRIPT ERROR|Parse Error|ERROR:/);
 const lines=stdout.split(/\r?\n/).filter(line=>line.startsWith(GODOT_STATE_3D_PREFIX));
 assert.equal(lines.length,7);
 let payload;
 const adapter=new GameStateAdapter({dimension:"3d",environmentId:"godot-3d-demo",readState:async()=>payload,authorize:actor=>actor==="fixture-owner"});
 const context=new StructuralContextSession({adapterId:adapter.descriptor.adapterId,environmentId:"godot-3d-demo"});
 const samples=[];
 for(const line of lines){
   payload=parseGodotStateLine(line,"3d");
   const sample=await adapter.observe({environmentId:"godot-3d-demo",requestedBy:"fixture-owner"});
   const target=sample.elements.find(e=>e.role==="player");
   assert.ok(target);
   samples.push({sample,update:context.accept(sample,[],[target.elementId],undefined,undefined,undefined,undefined,{includeGameState:true})});
 }
 // Host-only current game state from the very same authorized API sample.
 for(const {sample,update} of samples){
   const game=update.gameState;assert.ok(game);
   assert.deepEqual(game.observation,update.observation);
   assert.equal(game.tick,sample.metadata.gameTick);
   assert.equal(game.paused,sample.metadata.gamePaused);
   assert.equal(game.worldIdentity,sample.metadata.worldIdentity);
   assert.equal(game.sampleEvidenceRef,sample.evidence[0].reference);
   assert.equal(game.screenProjectionAvailable,false);
   assert.equal(game.observedEntityCount,sample.elements.length);
   assert.equal(game.entitiesTruncated,sample.metadata.elementsTruncated);
   assert.equal(game.world.unit,"world");assert.equal(game.world.sourceUnit,null);
   assert.equal(game.dimension,"3d");assert.equal(game.world.basis,"right_handed_y_up");
   assert.equal(game.world.frameId,sample.elements[0]?.worldGeometry3D?.frameId??null);
   assert.ok(!("width" in game.world)&&!("height" in game.world));
 }
 assert.equal(samples[3].update.gameState.paused,true);
 assert.equal(samples[4].update.gameState.paused,true);
 assert.equal(samples[5].update.gameState.paused,false);
 console.log("PASS host-only game target state: seven evidence-bound tick/dimension/pause samples, no screen projection");
 // Actual fixture SceneTree pause and resume timing, not a generic executor.
 for(const [label,beforeIndex,afterIndex,expected] of [["PAUSE",2,3,true],["RESUME",4,5,false]]){
   const timing=stdout.split(/\r?\n/).find(line=>line.startsWith("UAP_FIXTURE_"+label+"_WINDOW "));
   assert.ok(timing);
   const [,startText,endText]=timing.split(" ");
   const actionWindow={actionId:"synthetic-godot-"+label,startedAtMs:Number(startText),completedAtMs:Number(endText),verifiedAtMs:Date.now()};
   const result=verifyGamePauseState(samples[beforeIndex].sample,samples[afterIndex].sample,expected,actionWindow);
   assert.equal(result.status,"succeeded");assert.match(result.evidenceRef,/^structural:v1:sha256:[a-f0-9]{64}$/);
   assert.equal(verifyGamePauseState(samples[beforeIndex].sample,samples[afterIndex].sample,!expected,actionWindow).status,"failed");
 }
 console.log("PASS real fixture SceneTree pause/resume before-after postconditions; opposite expected states fail");
 const player=(i)=>samples[i].sample.elements.find(e=>e.role==="player");
 const obj=samples[0].sample.elements.find(e=>e.role==="object");
 const counts=(i)=>samples[i].update.eventSummary.counts;
 const b=obj.worldGeometry3D.bounds;
 assert.ok([b.x-50,b.y-20,b.z+38,b.width-2,b.height-3,b.depth-8].every(n=>Math.abs(n)<1e-4),JSON.stringify(b));
 assert.equal(obj.bounds,undefined); assert.equal(obj.frameId,undefined);
 assert.equal(obj.worldGeometry3D.basis,"right_handed_y_up");
 assert.equal(player(0).worldGeometry3D.bounds.z,8);
 assert.equal(player(1).worldGeometry3D.bounds.z,14);
 for(const [i,expectedZ] of [[0,8],[1,14]]){
   const selected=samples[i].update.geometry;
   assert.equal(selected.length,1);
   assert.equal(selected[0].elementId,player(i).elementId);
   assert.equal(selected[0].local2D,null);
   assert.equal(selected[0].world3D.bounds.z,expectedZ);
 }
 assert.ok(samples[1].update.delta.changes.some(c=>c.id===player(1).elementId&&c.fields.includes("worldGeometry3D")));
 assert.deepEqual(counts(1),[{kind:"entity_moved",count:1}]);
 const timing=stdout.split(/\r?\n/).find(line=>line.startsWith("UAP_FIXTURE_MOVE_WINDOW "));
 assert.ok(timing);
 const [,startText,endText]=timing.split(" ");
 const window={actionId:"synthetic-godot-fixture-move",startedAtMs:Number(startText),completedAtMs:Number(endText),verifiedAtMs:Date.now()};
 const expectation={kind:"world_position_changed",elementId:player(0).elementId,minDistance:5};
 assert.equal(verifyStructuralAction(samples[0].sample,samples[1].sample,expectation,window).status,"succeeded");
 assert.equal(verifyStructuralAction(samples[0].sample,samples[1].sample,{...expectation,minDistance:7},window).status,"failed");
 const destination={dimension:"3d",elementId:player(0).elementId,anchor:"aabb_min",x:-2,y:0,z:14,tolerance:0.001};
 const arrived=verifyGameWorldDestination(samples[0].sample,samples[1].sample,destination,window);
 assert.equal(arrived.status,"succeeded");assert.match(arrived.evidenceRef,/^structural:v1:sha256:[a-f0-9]{64}$/);
 assert.equal(verifyGameWorldDestination(samples[0].sample,samples[1].sample,{...destination,anchor:"aabb_center",x:0,y:2,z:16},window).status,"succeeded");
 assert.equal(verifyGameWorldDestination(samples[0].sample,samples[1].sample,{...destination,z:2},window).status,"failed"); // wrong direction
 assert.equal(verifyGameWorldDestination(samples[0].sample,samples[1].sample,{...destination,z:11},window).status,"failed"); // overshoot
 console.log("PASS real 3D destination readback: explicit AABB min/center anchors, wrong-direction and overshoot rejected");
 assert.ok(player(2).worldGeometry3D.bounds.z>player(1).worldGeometry3D.bounds.z&&player(2).worldGeometry3D.bounds.z+player(2).worldGeometry3D.bounds.depth<=28);
 assert.deepEqual(counts(2),[{kind:"collision_reported",count:1}]);
 assert.equal(samples[3].sample.metadata.gamePaused,true);
 assert.deepEqual(counts(3),[{kind:"game_paused",count:1}]);
 assert.deepEqual(player(3).worldGeometry3D.bounds,player(4).worldGeometry3D.bounds);
 assert.equal(samples[5].sample.metadata.gamePaused,false);
 assert.deepEqual(counts(5),[{kind:"game_resumed",count:1}]);
 assert.equal(samples[6].sample.metadata.elementsTruncated,true);
 assert.ok(samples[6].update.delta.changes.some(c=>c.id===obj.elementId&&c.kind==="no_longer_observed"));
 assert.equal(samples[0].sample.frames.length,0); assert.equal(samples[0].sample.metadata.screenProjectionAvailable,false);
 assert.doesNotMatch(JSON.stringify(samples),/private_player_name_not_exported/);
 console.log(stdout.split(/\r?\n/).find(line=>line.startsWith("Godot Engine"))??"Godot version unreported");
 console.log("PASS 7 fresh real Godot 3D samples: eight-corner transformed world AABB, movement, engine collision, pause/resume, removed-node incomplete coverage; context event counts, selected 3D coordinates, recorded fixture movement window (5/7-unit positive/negative checks) and no screen projection");
}finally{await rm(scratch,{recursive:true,force:true});}
