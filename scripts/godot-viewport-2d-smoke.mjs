/** Real installed Godot engine, owned disposable selected 2D fixture only. */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {cp,mkdir,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {GodotViewport2DReader, StructuralContextSession, CoordinateSpace} from "../dist/environment/sdk.js";

assert.equal(process.env.UAP_GODOT_VIEWPORT_FIXTURE,"1","Explicit owned fixture opt-in required.");
const executable=process.env.GODOT_EXECUTABLE;
assert.ok(executable&&isAbsolute(executable),"Trusted absolute Godot executable required.");
const source=resolve(dirname(fileURLToPath(import.meta.url)),"../integrations/godot");
const scratch=await mkdtemp(join(tmpdir(),"uap-owned-viewport-"));
const project=join(scratch,"project");
try {
  await mkdir(join(project,"demo"),{recursive:true});
  await Promise.all(["project.godot","uap_viewport_projection_2d.gd","demo/viewport_projection_fixture.gd"].map(file=>cp(join(source,file),join(project,file))));
  for(const folder of ["data","cache","config"])await mkdir(join(scratch,folder));
  const safeEnv=Object.fromEntries(["PATH","LANG","LC_ALL","SYSTEMROOT","SystemRoot","WINDIR","TEMP","TMP","LD_LIBRARY_PATH"]
    .flatMap(key=>typeof process.env[key]==="string"?[[key,process.env[key]]]:[]));
  const {stdout,stderr}=await promisify(execFile)(executable,["--headless","--path",project,"--script","res://demo/viewport_projection_fixture.gd"],{
    timeout:12000,maxBuffer:128*1024,cwd:project,windowsHide:true,
    env:{...safeEnv,HOME:scratch,USERPROFILE:scratch,XDG_DATA_HOME:join(scratch,"data"),XDG_CACHE_HOME:join(scratch,"cache"),XDG_CONFIG_HOME:join(scratch,"config")}
  });
  assert.doesNotMatch(stderr,/SCRIPT ERROR|Parse Error|ERROR:/);
  const prefix="UAP_GODOT_VIEWPORT_FIXTURE ";
  const output=stdout.split(/\r?\n/);
  const samples=output.filter(line=>line.startsWith(prefix)).map(line=>JSON.parse(line.slice(prefix.length)));
  assert.equal(samples.length,3);
  assert.ok(output.includes("UAP_GODOT_VIEWPORT_NEGATIVES_PASS"));
  const binding={actorId:"fixture-owner",environmentId:"fixture-godot-viewport",instanceId:"fixture-viewport-1"};
  let reads=0,revision=1;
  const reader=new GodotViewport2DReader({...binding,adapterId:"fixture-viewport-reader",selectedIds:["selected-a","selected-b"],
    permissionRevision:()=>revision,readSample:r=>{reads++;return {...samples[r.sequence-1],schemaVersion:1,request:r};}});
  const req=sequence=>({...binding,sequence,permissionRevision:1});
  await assert.rejects(reader.readProjection({...req(1),instanceId:"foreign"}),{statusCode:400});
  assert.equal(reads,0);
  const context=new StructuralContextSession({adapterId:"fixture-viewport-reader",environmentId:binding.environmentId});
  const first=await reader.readProjection(req(1));
  const ids=first.elements.map(e=>e.elementId);
  const initial=context.accept(first,ids,ids);
  assert.deepEqual(first.elements[0].bounds,{x:192,y:182,width:12,height:20});
  assert.ok(initial.diagnoses[0].findings.some(f=>f.code==="inside_frame"));
  assert.ok(initial.diagnoses[1].findings.some(f=>f.code==="outside_frame"));
  await assert.rejects(reader.readProjection(req(1)),{statusCode:409});
  assert.equal(reads,1);
  const second=await reader.readProjection(req(2));
  assert.deepEqual(second.elements[0].bounds,{x:184,y:184,width:24,height:40});
  const changed=context.accept(second,ids,ids);
  assert.ok(changed.delta.changes.every(c=>c.subject==="element"&&c.fields.length===1&&c.fields[0]==="bounds"));
  const third=await reader.readProjection(req(3));
  const resized=context.accept(third,ids,ids);
  const {frame,bounds}=resized.geometry[0].local2D;
  assert.deepEqual(bounds,{x:344,y:304,width:24,height:40});
  assert.equal(frame.space,CoordinateSpace.VIEWPORT);
  assert.equal(frame.width,640);assert.equal(frame.height,480);
  assert.equal(frame.screenOffsetX,null);assert.equal(frame.screenOffsetY,null);
  assert.throws(()=>third.frames[0].toScreenPoint({x:bounds.x,y:bounds.y}),/mapping is unavailable/);
  const centerRelative={x:bounds.x+bounds.width/2-frame.width/2,y:bounds.y+bounds.height/2-frame.height/2};
  assert.deepEqual(centerRelative,{x:36,y:84});
  assert.ok(resized.delta.changes.some(c=>c.subject==="frame"&&c.fields.includes("width")&&c.fields.includes("height")));
  assert.ok(resized.geometry.every(g=>g.world3D===null));
  assert.equal(resized.gameState,undefined);
  assert.ok(third.elements.every(e=>e.visible===null&&e.enabled===null));
  revision=null;await assert.rejects(reader.readProjection(req(4)),{statusCode:403});
  assert.equal(reads,3);
  context.reset();
  assert.doesNotMatch(JSON.stringify([first,second,third]),/private_node_name|selected-[ab]|fixture-owner|fixture-viewport-1|res:\/\//);
  console.log(output.find(line=>line.startsWith("Godot Engine"))??"Godot version not reported");
  console.log(JSON.stringify({passed:true,fixtureOnly:true,headless:true,selectedReads:reads,staleDeniedBeforeRead:true,
    foreignViewportCanvasRejected:true,worldTransformUnchanged:true,cameraMoveZoom:true,rotatedNonuniformScale:true,
    logicalViewportResize:true,offscreenGeometryOnly:true,centerRelative,physicalScreenMapping:false,visibilityClaim:false}));
} finally {await rm(scratch,{recursive:true,force:true});}
