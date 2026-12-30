/** Explicit disposable Blender background process, no opened user scene. */
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {isAbsolute} from "node:path";
import {fileURLToPath} from "node:url";
import {HostScene3DAdapter,StructuralContextSession,guideStructuralContext,projectStructuralGameState} from "../dist/environment/sdk.js";
const executable=process.env.BLENDER_EXECUTABLE_PATH;
assert.ok(executable&&isAbsolute(executable)&&process.env.UAP_BLENDER_FIXTURE==="1","Explicit Blender fixture opt-in and absolute trusted executable required.");
const fixture=fileURLToPath(new URL("./fixtures/blender-scene-fixture.py",import.meta.url));
const run=spawnSync(executable,["--background","--factory-startup","--disable-autoexec","--python-exit-code","1","-t","1","--python",fixture],
  {encoding:"utf8",timeout:30_000,maxBuffer:512*1024});
assert.equal(run.status,0,"Disposable Blender fixture failed");
const lines=run.stdout.split(/\r?\n/);
const version=lines.find(line=>/^Blender \d+\.\d+/.test(line));
assert.ok(version);
const payloads=lines.filter(line=>line.startsWith("UAP_SCENE_FIXTURE ")).map(line=>JSON.parse(line.slice("UAP_SCENE_FIXTURE ".length)));
assert.equal(payloads.length,2);
let reads=0,revision=1;
const adapter=new HostScene3DAdapter({environmentId:"fixture-blender",actorId:"fixture-owner",instanceId:payloads[0].instanceId,
  readState:async()=>payloads[reads++],authorizationRevision:binding=>binding.actorId==="fixture-owner"?revision:null});
const request={environmentId:"fixture-blender",requestedBy:"fixture-owner"};
await assert.rejects(adapter.observe({...request,requestedBy:"guest"}),{statusCode:403});assert.equal(reads,0);
const a=await adapter.observe(request);
assert.equal(a.elements.length,2);assert.deepEqual(a.frames,[]);assert.equal(a.metadata.sourceSceneUnit,"blender_unit");
assert.equal(projectStructuralGameState(a),null);assert.equal(a.metadata.gamePaused,undefined);assert.equal(a.metadata.gameTick,undefined);
const primary=a.elements.find(e=>e.worldGeometry3D.bounds.width>4);
assert.ok(primary);
const selected=primary.elementId;
const scope={environmentId:request.environmentId,adapterId:"scene-state-3d"};
const session=new StructuralContextSession(scope);
const first=session.accept(a,[selected],[selected],[selected],32);
assert.equal(first.elementCatalog.coverage,"bounded_or_unknown");
const b=await adapter.observe(request);
const second=session.accept(b,[selected],[selected],[selected],32);
assert.deepEqual(second.delta.changes,[{subject:"element",id:selected,kind:"changed",fields:["worldGeometry3D"]}]);
assert.equal(second.geometry[0].world3D.frameId,first.geometry[0].world3D.frameId);
assert.equal(second.geometry[0].local2D,null);
const {bounds}=second.geometry[0].world3D;
assert.ok(Math.abs(bounds.x-first.geometry[0].world3D.bounds.x-4)<1e-5);
assert.ok(Math.abs(bounds.y-first.geometry[0].world3D.bounds.y-2)<1e-5);
assert.equal(guideStructuralContext(second,[{elementId:selected,goal:"world_geometry"}],{nowMs:Date.now()}).targets[0].reason,"world_3d_reported");
assert.doesNotMatch(JSON.stringify([a,b,first,second]),/PRIVATE|gamePaused|gameTick|sourceUnit":"world|\.blend/);
revision=null;await assert.rejects(adapter.observe(request),{statusCode:403});assert.equal(reads,2);
console.log(JSON.stringify({passed:true,realBlender:version,disposableSyntheticScene:true,
  rotationAndNonuniformAabb:true,allCorners:true,canonicalYUp:true,sourceUnit:"blender_unit",
  sameSceneObjectDelta:true,emptyMeshRejected:true,duplicateBindingRejected:true,unselectedMeshExcluded:true,gameStateNotInvented:true,unauthorizedNoRead:true,
  exactObservations:reads,rawNamesAndPathsExcluded:true}));
