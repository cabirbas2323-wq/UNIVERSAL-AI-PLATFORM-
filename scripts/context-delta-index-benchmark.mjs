/** Paired structural projection benchmark with deterministic seeded input.
 * Build baseline and candidate independently; no adapter/browser/AI/network timing. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
const self = fileURLToPath(import.meta.url);
const cases = { "small-stability":{scopes:8,entities:80,targets:2,warm:32,rounds:240}, small:{scopes:8,entities:80,targets:2}, wide:{scopes:50,entities:512,targets:16}, high:{scopes:50,entities:1024,targets:64} };
const stamp = 1_800_000_000_000, warm=8, rounds=24, repetitions=5;
const f2 = { frameId:"viewport",space:"viewport",unit:"pixel",width:4096,height:2048,origin:"top_left",xAxis:"positive_right",yAxis:"positive_down",scaleFactor:1,screenOffsetX:null,screenOffsetY:null };
const f3 = { frameId:"world",space:"game_world",unit:"world",width:4096,height:2048,origin:"center",xAxis:"positive_right",yAxis:"positive_up",scaleFactor:1,screenOffsetX:null,screenOffsetY:null };
function rng(seed){return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};}
function makeFixture(spec, Session, seed){
  const next=rng(seed);
  return Array.from({length:spec.scopes},(_,n)=>{
    const scope={adapterId:"fixture-adapter-"+n,environmentId:"fixture-environment-"+n};
    const base=Array.from({length:spec.entities},(_,i)=>{
      const world=i%7===0;
      return {elementId:"fixture-"+i,role:world?"game_entity":"button",frameId:world?"world":"viewport",visible:true,enabled:i%3!==0,
        bounds:world?null:{x:next()%1000,y:next()%500,width:8,height:6},
        worldGeometry3D:world?{frameId:"world",basis:"right_handed_y_up",unit:"world",bounds:{x:next()%1000,y:1,z:3,width:4,height:5,depth:6}}:null,
        label:"private-label-canary",attributes:{secret:"private-attribute-canary"}};
    });
    return {scope,base,session:new Session(scope),selected:base.slice(0,spec.targets).map(e=>e.elementId)};
  });
}
async function worker(modulePath, name, seed){
  const spec=cases[name],{StructuralContextSession}=await import(pathToFileURL(modulePath).href);
  const scopes=makeFixture(spec,StructuralContextSession,seed);
  const digest=createHash("sha256"),times=[];let bytes=0,changes=0,boundaries=0,missing=0;
  function round(tick,measure){
    for(const {scope,base,session,selected} of scopes){
      // Deliberate bounded world/document switches, frame changes, missing
      // selected element and coverage/window transitions, not uniform no-op data.
      const elements=base.filter((e,i)=>!(i===0&&tick%5===0)).map((e,i)=>{
        if(i>=spec.targets)return e;
        if(e.worldGeometry3D)return {...e,worldGeometry3D:{...e.worldGeometry3D,bounds:{...e.worldGeometry3D.bounds,x:e.worldGeometry3D.bounds.x+tick}}};
        return {...e,bounds:{...e.bounds,x:e.bounds.x+tick},visible:tick%7!==0};
      });
      const observation={...scope,observationId:"fixture-"+tick,capturedAt:new Date(stamp+tick).toISOString(),frames:[{...f2,width:4096-tick%4},f3],elements,
        events:[],evidence:[],metadata:{elementsTruncated:tick%6===0,documentIdentity:tick%11===0?"b".repeat(64):"a".repeat(64),worldIdentity:"c".repeat(64),windowVisible:tick%13!==0,eventCoverage:"sample_only",private:"private-metadata-canary"}};
      const t=performance.now();
      const result=session.accept(observation,selected,selected,selected);
      const elapsed=performance.now()-t;
      assert.equal(result.diagnoses.length,spec.targets);assert.equal(result.geometry.length,spec.targets);
      if(!measure)continue;
      times.push(elapsed);
      const json=JSON.stringify(result); assert.doesNotMatch(json,/private-.*-canary/);
      digest.update(json+"\n"); bytes+=Buffer.byteLength(json); changes+=result.delta?.changes.length??0;
      boundaries+=Number(result.delta?.documentBoundaryChanged===true);
      missing+=result.geometry.filter(x=>x.presence==="not_observed").length;
    }
  }
  const warmRounds=spec.warm??warm, measuredRounds=spec.rounds??rounds;
  for(let tick=1;tick<=warmRounds;tick++)round(tick,false);
  global.gc?.();const rssBefore=process.memoryUsage().rss;const cpuBefore=process.cpuUsage(),t=performance.now();
  for(let tick=warmRounds+1;tick<=measuredRounds+warmRounds;tick++)round(tick,true);
  const wallMs=performance.now()-t,cpu=process.cpuUsage(cpuBefore);times.sort((a,b)=>a-b);
  const prec=n=>Number(n.toFixed(3));
  return {name,seed,...spec,updates:times.length,bytes,changes,boundaries,missing,outputSha256:digest.digest("hex"),
    acceptMs:{p50:prec(times[Math.ceil(times.length*.5)-1]),p95:prec(times[Math.ceil(times.length*.95)-1]),total:prec(times.reduce((a,b)=>a+b,0))},
    wallMs:prec(wallMs),cpuMs:prec((cpu.user+cpu.system)/1000),peakRSSMiB:prec(process.resourceUsage().maxRSS/1024),rssBeforeMiB:prec(rssBefore/1048576)};
}
if(process.argv[2]==="--worker"){
  console.log(JSON.stringify(await worker(resolve(process.argv[3]),process.argv[4],Number(process.argv[5]))));
}else{
  assert.equal(process.argv[2],"--baseline-dir");const before=resolve(process.argv[3],"environment/context.js"),after=fileURLToPath(new URL("../dist/environment/context.js",import.meta.url)); assert.notEqual(before,after);
  const result=[];
  const names=process.argv[4]==="--small-stability"?["small-stability"]:["small","wide","high"];
  for(let rep=1;rep<=repetitions;rep++)for(const name of names){
    const seed=0x5eed1234+rep,order=rep%2?["before","after"]:["after","before"],pair={rep,name,seed,order};
    for(const mode of order)pair[mode]=JSON.parse(execFileSync(process.execPath,["--expose-gc",self,"--worker",mode==="before"?before:after,name,String(seed)],{encoding:"utf8",timeout:120000}));
    for(const key of ["updates","bytes","changes","boundaries","missing","outputSha256"])assert.equal(pair.before[key],pair.after[key],key);
    result.push(pair);
  }
  console.log(JSON.stringify({node:process.version,scope:"synthetic projection-only; no adapter/AI",warm,rounds,repetitions,workloads:names,result},null,2));
}
