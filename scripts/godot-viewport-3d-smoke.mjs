/** Actual owned synthetic Camera3D perspective projection, not user game or screen. */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {cp,mkdir,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {GodotViewport3DReader, StructuralContextSession, CoordinateSpace} from "../dist/environment/sdk.js";
assert.equal(process.env.UAP_GODOT_VIEWPORT_3D_FIXTURE,"1","Explicit disposable fixture opt-in required");
const executable=process.env.GODOT_EXECUTABLE;
assert.ok(executable&&isAbsolute(executable),"Trusted absolute Godot executable required");
const source=resolve(dirname(fileURLToPath(import.meta.url)),"../integrations/godot");
const scratch=await mkdtemp(join(tmpdir(),"uap-owned-viewport3d-"));
const project=join(scratch,"project");
// Independently calculate expected synthetic fixture extrema from known world corners,
// simple axis-aligned perspective camera with KEEP_HEIGHT, and viewport dimensions.
// The fixture implementation uses the real Godot camera API, not this formula.
function expected(width,height,fov,cameraX,cameraY){
  const lens=height/2/Math.tan(fov*Math.PI/360);
  const xs=[],ys=[];
  // Node rotated +90° around Z, scale [2,3,4], translation [2,1,-20].
  // World X = 2-3*localY, Y=1+2*localX, Z=-20+4*localZ.
  for(const x of [-7,-4])for(const y of [3,7])for(const z of [-20,-16]){
    xs.push(width/2+lens*(x-cameraX)/(-z));
    ys.push(height/2-lens*(y-cameraY)/(-z));
  }
  const left=Math.min(...xs), top=Math.min(...ys);
  return {x:left,y:top,width:Math.max(...xs)-left,height:Math.max(...ys)-top};
}
function near(actual,want){
  for(const k of ["x","y","width","height"])assert.ok(Math.abs(actual[k]-want[k])<0.002,`${k}: ${actual[k]} != ${want[k]}`);
}
try{
  await mkdir(join(project,"demo"),{recursive:true});
  await Promise.all(["project.godot","uap_viewport_projection_3d.gd","demo/viewport_projection_3d_fixture.gd"].map(file=>cp(join(source,file),join(project,file))));
  for(const folder of ["data","cache","config"])await mkdir(join(scratch,folder));
  const safeEnv=Object.fromEntries(["PATH","LANG","LC_ALL","SYSTEMROOT","SystemRoot","WINDIR","TEMP","TMP","LD_LIBRARY_PATH"]
    .flatMap(key=>typeof process.env[key]==="string"?[[key,process.env[key]]]:[]));
  const {stdout,stderr}=await promisify(execFile)(executable,["--headless","--path",project,"--script","res://demo/viewport_projection_3d_fixture.gd"],{
    timeout:12000,maxBuffer:128*1024,cwd:project,windowsHide:true,
    env:{...safeEnv,HOME:scratch,USERPROFILE:scratch,XDG_DATA_HOME:join(scratch,"data"),XDG_CACHE_HOME:join(scratch,"cache"),XDG_CONFIG_HOME:join(scratch,"config")}
  });
  assert.doesNotMatch(stderr,/SCRIPT ERROR|Parse Error|ERROR:/);
  const output=stdout.split(/\r?\n/),prefix="UAP_GODOT_VIEWPORT_3D_FIXTURE ";
  const samples=output.filter(line=>line.startsWith(prefix)).map(line=>JSON.parse(line.slice(prefix.length)));
  assert.equal(samples.length,3);assert.ok(output.includes("UAP_GODOT_VIEWPORT_3D_NEGATIVES_PASS"));
  const binding={actorId:"fixture-owner",environmentId:"fixture-3d-viewport",instanceId:"fixture-3d-epoch"};
  let reads=0,revision=1;
  const reader=new GodotViewport3DReader({...binding,adapterId:"fixture-3d-projection-reader",selectedIds:["selected-3d-a","selected-3d-b"],
    permissionRevision:()=>revision,readSample:r=>{reads++;return {...samples[r.sequence-1],schemaVersion:1,request:r};}});
  const req=sequence=>({...binding,sequence,permissionRevision:1});
  await assert.rejects(reader.readProjection({...req(1),instanceId:"foreign"}),{statusCode:400});
  assert.equal(reads,0);
  const context=new StructuralContextSession({adapterId:"fixture-3d-projection-reader",environmentId:binding.environmentId});
  const first=await reader.readProjection(req(1));const ids=first.elements.map(e=>e.elementId);
  near(first.elements[0].bounds,expected(320,240,75,0,0));
  const initial=context.accept(first,ids,ids);
  assert.ok(initial.diagnoses[0].findings.some(f=>f.code==="inside_frame"));
  assert.ok(initial.diagnoses[1].findings.some(f=>f.code==="outside_frame"));
  await assert.rejects(reader.readProjection(req(1)),{statusCode:409});
  assert.equal(reads,1);
  const second=await reader.readProjection(req(2));
  near(second.elements[0].bounds,expected(320,240,45,1,2));
  const changed=context.accept(second,ids,ids);
  assert.equal(changed.delta.changes.length,2);
  assert.ok(changed.delta.changes.every(c=>c.subject==="element"&&c.fields.length===1&&c.fields[0]==="bounds"));
  const third=await reader.readProjection(req(3));
  near(third.elements[0].bounds,expected(640,480,45,1,2));
  const update=context.accept(third,ids,ids,undefined,undefined,undefined,undefined,{includeGameState:true});
  const {frame,bounds}=update.geometry[0].local2D;
  assert.equal(frame.space,CoordinateSpace.VIEWPORT);
  assert.equal(frame.width,640);assert.equal(frame.height,480);
  assert.equal(frame.screenOffsetX,null);assert.equal(frame.screenOffsetY,null);
  assert.throws(()=>third.frames[0].toScreenPoint({x:bounds.x,y:bounds.y}),/mapping is unavailable/);
  const centerRelative={x:bounds.x+bounds.width/2-frame.width/2,y:bounds.y+bounds.height/2-frame.height/2};
  assert.ok(update.delta.changes.some(c=>c.subject==="frame"&&c.fields.includes("width")&&c.fields.includes("height")));
  assert.ok(update.geometry.every(g=>g.world3D===null));assert.equal(update.gameState,null);
  assert.ok([first,second,third].every(o=>o.metadata.projection==="godot_3d_viewport_aabb"&&o.elements.every(e=>e.visible===null&&e.enabled===null)));
  revision=null;await assert.rejects(reader.readProjection(req(4)),{statusCode:403});assert.equal(reads,3);
  context.reset();
  assert.doesNotMatch(JSON.stringify([first,second,third]),/private_3d_node_name|selected-3d-[ab]|fixture-owner|fixture-3d-epoch|res:\/\//);
  console.log(output.find(line=>line.startsWith("Godot Engine"))??"Godot version unavailable");
  console.log(JSON.stringify({passed:true,fixtureOnly:true,headless:true,perspectiveOnly:true,selectedReads:reads,
    staleDeniedBeforeRead:true,foreignViewportWorldCameraRejected:true,retiredBindingRejected:true,
    nearBehindFarRejected:true,worldTransformUnchanged:true,actualCameraMoveFov:true,rotatedNonuniformScale:true,
    logicalViewportResize:true,eightCornerIndependentNumericProof:true,offscreenGeometryOnly:true,centerRelative,
    physicalScreenMapping:false,visibilityClaim:false}));
}finally{await rm(scratch,{recursive:true,force:true});}
