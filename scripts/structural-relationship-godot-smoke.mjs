/** Actual installed Godot viewport helper + pure relationship, disposable owned fixture. */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {cp,mkdir,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {GodotViewport2DReader,deriveStructuralRelationship} from "../dist/environment/sdk.js";
assert.equal(process.env.UAP_GODOT_RELATIONSHIP_FIXTURE,"1","Explicit owned fixture opt-in required");
const executable=process.env.GODOT_EXECUTABLE;
assert.ok(executable&&isAbsolute(executable),"Trusted absolute Godot executable required");
const source=resolve(dirname(fileURLToPath(import.meta.url)),"../integrations/godot");
const scratch=await mkdtemp(join(tmpdir(),"uap-owned-relationship-"));
const project=join(scratch,"project");
try{
  await mkdir(join(project,"demo"),{recursive:true});
  await Promise.all(["project.godot","uap_viewport_projection_2d.gd","demo/relationship_projection_fixture.gd"].map(file=>cp(join(source,file),join(project,file))));
  for(const folder of ["data","cache","config"])await mkdir(join(scratch,folder));
  const safeEnv=Object.fromEntries(["PATH","LANG","LC_ALL","SYSTEMROOT","SystemRoot","WINDIR","TEMP","TMP","LD_LIBRARY_PATH"]
    .flatMap(key=>typeof process.env[key]==="string"?[[key,process.env[key]]]:[]));
  const {stdout,stderr}=await promisify(execFile)(executable,["--headless","--path",project,"--script","res://demo/relationship_projection_fixture.gd"],{
    cwd:project,timeout:12000,maxBuffer:128*1024,windowsHide:true,
    env:{...safeEnv,HOME:scratch,USERPROFILE:scratch,XDG_DATA_HOME:join(scratch,"data"),XDG_CACHE_HOME:join(scratch,"cache"),XDG_CONFIG_HOME:join(scratch,"config")}
  });
  assert.doesNotMatch(stderr,/SCRIPT ERROR|Parse Error|ERROR:/);
  const output=stdout.split(/\r?\n/),prefix="UAP_RELATION_VIEWPORT ";
  const samples=output.filter(line=>line.startsWith(prefix)).map(line=>JSON.parse(line.slice(prefix.length)));
  assert.equal(samples.length,3);
  const binding={actorId:"fixture-owner",environmentId:"fixture-relationship-viewport",instanceId:"fixture-world"};
  const adapterId="fixture-relationship-reader";let reads=0;
  const reader=new GodotViewport2DReader({...binding,adapterId,selectedIds:["reference","target","offscreen"],permissionRevision:()=>1,
    readSample:r=>{reads++;return {...samples[r.sequence-1],schemaVersion:1,request:r};}});
  const read=sequence=>reader.readProjection({...binding,sequence,permissionRevision:1});
  const before=await read(1),ids=before.elements.map(e=>e.elementId);
  const scope={adapterId,environmentId:binding.environmentId,referenceElementId:ids[0],targetElementId:ids[1]};
  const first=deriveStructuralRelationship(before,{...scope,nowMs:Date.now()});
  assert.equal(first.status,"derived");
  assert.deepEqual(first.relationship.centerDelta,{x:50,y:30});
  assert.deepEqual(first.relationship.axisGap,{x:30,y:10});
  assert.equal(first.relationship.intersection,"disjoint");
  const outside=deriveStructuralRelationship(before,{...scope,targetElementId:ids[2],nowMs:Date.now()});
  assert.equal(outside.status,"unknown");assert.equal(outside.reason,"clipped_or_outside");assert.equal(reads,1);
  const zoomed=await read(2);
  const second=deriveStructuralRelationship(zoomed,{...scope,nowMs:Date.now()});
  assert.equal(second.status,"derived");
  assert.deepEqual(second.relationship.centerDelta,{x:100,y:60});
  assert.deepEqual(second.relationship.axisGap,{x:60,y:20});
  const clipped=await read(3);
  const third=deriveStructuralRelationship(clipped,{...scope,nowMs:Date.now()});
  assert.equal(third.status,"unknown");assert.equal(third.reason,"clipped_or_outside");
  assert.equal(reads,3);
  assert.doesNotMatch(JSON.stringify([first,second,third]),/private_|fixture-owner|fixture-world|selected|occlusion|visibility/);
  console.log(output.find(line=>line.startsWith("Godot Engine"))??"Godot version unavailable");
  console.log(JSON.stringify({passed:true,fixtureOnly:true,realGodotViewport:true,worldUnchanged:true,hostReads:reads,
    before:first.relationship.centerDelta,afterCameraZoom:second.relationship.centerDelta,
    offscreenUnknown:true,partialUnknown:true,noAdditionalHostRead:true,visibilityClaim:false}));
}finally{await rm(scratch,{recursive:true,force:true});}
