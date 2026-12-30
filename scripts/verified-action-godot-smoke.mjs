/** Actual runner + persistent owned synthetic Godot fixture. No production executor, provider or user scene. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {cp,mkdir,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {GameStateAdapter,runVerifiedStructuralAction,structuralActionResourceId,
  STRUCTURAL_ACTION_RESOURCE_TYPE} from "../dist/environment/sdk.js";
import {GODOT_STATE_PREFIX,parseGodotStateLine} from "../dist/adapters/godot-state-line.js";
import {InMemoryPlatformStore} from "../dist/platform/store.js";
import {ActionPolicy,ActionStatus,PrincipalType} from "../dist/platform/security.js";

assert.equal(process.env.UAP_GODOT_ACTION_FIXTURE,"1","Explicit owned fixture opt-in required.");
const executable=process.env.GODOT_EXECUTABLE;
assert.ok(executable&&isAbsolute(executable),"Trusted absolute executable required");
const source=resolve(dirname(fileURLToPath(import.meta.url)),"../integrations/godot");
const scratch=await mkdtemp(join(tmpdir(),"uap-godot-action-fixture-"));
const project=join(scratch,"project");
const environmentId="fixture-destination",actor="fixture-owner";
let child,exit,capture=null,terminal=false,buffer="",stderr="",engineVersion="";
const commands=new Set(["READ","MOVE_EXACT","MOVE_SHORT","MOVE_REVOKED","QUIT"]);
// A deliberately bounded single-use response waiter; pipe-only, no network,
// raw input forwarding, general Godot commands or process capability export.
function waitResponse(expected, timeout=3000){
  assert.equal(capture,null);
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{capture=null;reject(Error("Fixture response timed out"));},timeout);
    capture={expected,resolve:line=>{clearTimeout(timer);capture=null;resolve(line);},
      reject:()=>{clearTimeout(timer);capture=null;reject(Error("Fixture pipe closed or malformed"));}};
  });
}
async function command(name,signal){
  assert.ok(commands.has(name)&&!terminal&&child?.stdin.writable&&!signal?.aborted);
  const result=waitResponse(name==="READ"?GODOT_STATE_PREFIX:"UAP_FIXTURE_ACK");
  child.stdin.write(name+"\n",err=>{if(err)capture?.reject();});
  return result;
}
try {
  await mkdir(join(project,"demo"),{recursive:true});
  await Promise.all(["project.godot","uap_state_publisher.gd","demo/destination_dispatch_fixture.gd"].map(file=>cp(join(source,file),join(project,file))));
  for(const folder of ["data","cache","config"])await mkdir(join(scratch,folder));
  const safeEnv=Object.fromEntries(["PATH","LANG","LC_ALL","SYSTEMROOT","SystemRoot","WINDIR","TEMP","TMP","LD_LIBRARY_PATH"]
    .flatMap(key=>typeof process.env[key]==="string"?[[key,process.env[key]]]:[]));
  child=spawn(executable,["--headless","--path",project,"--script","res://demo/destination_dispatch_fixture.gd"],{
    cwd:project,windowsHide:true,stdio:["pipe","pipe","pipe"],
    env:{...safeEnv,HOME:scratch,USERPROFILE:scratch,XDG_DATA_HOME:join(scratch,"data"),XDG_CACHE_HOME:join(scratch,"cache"),XDG_CONFIG_HOME:join(scratch,"config")}
  });
  exit=new Promise(resolve=>{
    child.once("error",()=>{terminal=true;capture?.reject();resolve(-1);});
    child.once("close",code=>{terminal=true;capture?.reject();resolve(code);});
  });
  child.stdin.on("error",()=>capture?.reject());
  child.stderr.setEncoding("utf8").on("data",chunk=>{
    stderr+=chunk;
    if(stderr.length>16384){capture?.reject();child.kill();}
  });
  child.stdout.setEncoding("utf8").on("data",chunk=>{
    buffer+=chunk;
    if(buffer.length>32768){capture?.reject();child.kill();return;}
    for(let end;(end=buffer.indexOf("\n"))>=0;){
      const line=buffer.slice(0,end).replace(/\r$/,"");buffer=buffer.slice(end+1);
      if(!line)continue;
      if(line.startsWith("Godot Engine ")&&!engineVersion){engineVersion=line;continue;}
      const pending=capture;
      if(!pending||!(pending.expected===GODOT_STATE_PREFIX?line.startsWith(pending.expected):line===pending.expected)){
        pending?.reject();child.kill();return;
      }
      pending.resolve(line);
    }
  });
  await waitResponse("UAP_FIXTURE_READY",7000);
  let wireReads=0,wireDispatches=0;
  const game=new GameStateAdapter({environmentId,authorize:id=>id===actor,readState:async()=>{
    wireReads++;
    return parseGodotStateLine(await command("READ"));
  }});
  // Separate, authorized one-time discovery of the host's single synthetic object.
  const discovery=await game.observe({environmentId,requestedBy:actor});
  assert.equal(discovery.elements.length,1);
  assert.deepEqual(discovery.elements[0].bounds,{x:10,y:10,width:4,height:4});
  const elementId=discovery.elements[0].elementId;
  const store=new InMemoryPlatformStore(),workspace=store.createWorkspace("Owned disposable fixture",actor);
  const room=store.createRoom(workspace.workspaceId,actor,"Fixture");
  const policy=new ActionPolicy(store);
  function fixtureCase(operation,x,y,literal,revoke=false){
    const input={roomId:room.roomId,actorUserId:actor,principalType:PrincipalType.USER,principalId:actor,
      adapterId:game.descriptor.adapterId,environmentId,operation,idempotencyKey:operation,
      expectation:{kind:"game_world_destination",elementId,dimension:"2d",anchor:"aabb_min",x,y,tolerance:0},timeoutMs:10000};
    let grant;
    const captures=[];
    let dispatches=0;
    const adapter={adapterId:game.descriptor.adapterId,async observe(request,signal){
      assert.deepEqual(request,{environmentId,requestedBy:actor,includeLabels:false,includePageTitle:false,includeVisualEvidence:false});
      assert.equal(signal.aborted,false);await delay(5);
      const observed=await game.observe(request);
      await delay(5);
      assert.equal(observed.elements.length,1);
      assert.equal(observed.elements[0].elementId,elementId);
      assert.equal(observed.metadata.screenProjectionAvailable,false);
      captures.push(observed);return observed;
    },async dispatch(target,signal){
      assert.equal(signal.aborted,false);assert.ok(Object.isFrozen(target)&&Object.isFrozen(target.expectation));
      assert.deepEqual(target.expectation,input.expectation);
      assert.equal(target.operation,operation);assert.equal(target.environmentId,environmentId);
      assert.equal(structuralActionResourceId(target),structuralActionResourceId(input));
      dispatches++;wireDispatches++;
      // No target-derived string ever enters the child pipe. Literal host operation only.
      assert.equal(await command(literal,signal),"UAP_FIXTURE_ACK");
      await delay(5);
      if(revoke)policy.revokeActionPermission(grant.grantId,actor);
    }};
    return {input,captures,dispatches:()=>dispatches,grant(){
      grant=policy.grantActionPermission({...input,resourceType:STRUCTURAL_ACTION_RESOURCE_TYPE,resourceId:structuralActionResourceId(input)});
    },async run(changed=input){const result=await runVerifiedStructuralAction(policy,adapter,changed);
      assert.equal(policy.exportSnapshot().actions.find(a=>a.actionId===result.action.actionId)?.status,result.action.status);
      assert.doesNotMatch(JSON.stringify(result),/private-fixture-node|private-dispatch-world|game-sample:/);
      return result;
    }};
  }
  const success=fixtureCase("fixture.exact",20,30,"MOVE_EXACT");
  const denied=await success.run({...success.input,idempotencyKey:"denied"});
  assert.equal(denied.action.status,ActionStatus.DENIED);assert.equal(denied.dispatchAttempted,false);
  success.grant();
  const wrong=await success.run({...success.input,idempotencyKey:"wrong-expectation",expectation:{...success.input.expectation,x:21}});
  assert.equal(wrong.action.status,ActionStatus.DENIED);assert.equal(wrong.dispatchAttempted,false);
  for(const change of [{environmentId:"foreign-environment"},{operation:"fixture.foreign"},{expectation:{...success.input.expectation,elementId:"game:"+"a".repeat(64)}}]){
    const other=await success.run({...success.input,...change,idempotencyKey:"wrong-scope-"+Object.keys(change)[0]});
    assert.equal(other.action.status,ActionStatus.DENIED);assert.equal(other.dispatchAttempted,false);
  }
  assert.equal(wireReads,1);assert.equal(wireDispatches,0);assert.equal(success.captures.length,0);
  const result=await success.run();
  assert.equal(result.action.status,ActionStatus.SUCCEEDED);assert.equal(result.dispatchAttempted,true);
  assert.match(result.action.evidenceRef,/^structural:v1:sha256:[0-9a-f]{64}$/);
  assert.equal(success.dispatches(),1);assert.equal(success.captures.length,2);
  const [before,after]=success.captures;
  assert.deepEqual(before.elements[0].bounds,{x:10,y:10,width:4,height:4});
  assert.deepEqual(after.elements[0].bounds,{x:20,y:30,width:4,height:4});
  assert.ok(Date.parse(after.capturedAt)>Date.parse(before.capturedAt));
  assert.ok(after.metadata.gameTick>before.metadata.gameTick);
  assert.equal(after.metadata.worldIdentity,before.metadata.worldIdentity);
  const replay=await success.run();
  assert.equal(replay.replayed,true);assert.equal(replay.dispatchAttempted,false);
  assert.equal(wireReads,3);assert.equal(wireDispatches,1);
  const short=fixtureCase("fixture.short",30,40,"MOVE_SHORT");short.grant();
  const failed=await short.run();
  assert.equal(failed.action.status,ActionStatus.FAILED);assert.equal(failed.dispatchAttempted,true);
  assert.match(failed.action.evidenceRef,/^structural:v1:sha256:[0-9a-f]{64}$/);
  assert.deepEqual(short.captures[0].elements[0].bounds,{x:20,y:30,width:4,height:4});
  assert.deepEqual(short.captures[1].elements[0].bounds,{x:24,y:34,width:4,height:4});
  assert.equal(wireReads,5);assert.equal(wireDispatches,2);
  const revoke=fixtureCase("fixture.revoked",40,50,"MOVE_REVOKED",true);revoke.grant();
  const unknown=await revoke.run();
  assert.equal(unknown.action.status,ActionStatus.UNVERIFIED);assert.equal(unknown.dispatchAttempted,true);
  assert.equal(unknown.action.errorCode,"structural_verification_denied");assert.equal(unknown.action.evidenceRef,null);
  assert.equal(revoke.captures.length,1);assert.equal(wireReads,6);assert.equal(wireDispatches,3);
  assert.doesNotMatch(JSON.stringify(policy.exportSnapshot()),/private-fixture-node|private-dispatch-world|private_synthetic_fixture_node|game-sample:/);
  // No unauthorized readback following revocation. Termination only.
  child.stdin.end("QUIT\n");
  assert.equal(await Promise.race([exit,delay(4000,-2,{ref:false})]),0);
  assert.doesNotMatch(stderr,/SCRIPT ERROR|Parse Error|ERROR:/);
  console.log(engineVersion);
  console.log(JSON.stringify({passed:true,fixtureOnly:true,persistentOwnedGodot:true,initialDiscoveryReads:1,
    deniedAndWrongScope:{reads:0,dispatches:0},success:{status:result.action.status,from:[10,10],actual:[20,30],captures:2,dispatches:1},
    replay:{additionalReads:0,additionalDispatches:0},wrongActual:{status:failed.action.status,expected:[30,40],actual:[24,34]},
    revoked:{status:unknown.action.status,afterReads:0},wireReads,wireDispatches,privateRawEvidenceExcluded:true}));
} finally {
  if(child&&!terminal){child.kill("SIGKILL");await Promise.race([exit,delay(4000,-1,{ref:false})]);}
  await rm(scratch,{recursive:true,force:true});
}
