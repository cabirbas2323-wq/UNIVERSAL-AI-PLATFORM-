/** Paired real local Chromium comparison. Fixture-only control and read-only UAP observe. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir, platform, arch, availableParallelism } from "node:os";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { ChromiumCdpBrowserAdapter } from "../dist/adapters/chromium-cdp.js";
import { StructuralContextSession } from "../dist/environment/context.js";

const executable = process.env.CHROMIUM_EXECUTABLE_PATH;
assert.ok(executable?.startsWith("/")&&process.env.UAP_RTC_LOOPBACK==="1", "explicit trusted local Chromium executable and isolated loopback fixture required");
const config = { controls: 48, selected: 3, warmupPerRepeat: 4, measuredPerRepeat: 15, repetitions: 3 };
const listen = async server => {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return server.address().port;
};
const close = async server => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
};
const html = `<!doctype html><title>Fixture-private-title</title><style>
body { margin:0; background:white; }
button { position:absolute; width:80px; height:34px; box-sizing:border-box; }
</style><div id="fixture"></div><script>
const node=document.getElementById("fixture");
for(let i=0;i<48;i++){const b=document.createElement("button"); b.textContent="Fixture-private-"+i;
b.style.top=(20+Math.floor(i/8)*60)+"px"; b.style.left=(20+(i%8)*100)+"px"; node.append(b);}
window.fixtureStep=function(n){for(let i=0;i<48;i++){node.children[i].style.left=(20+(i%8)*100+(n%2)*7)+"px";}
document.documentElement.dataset.round=String(n); return node.children.length;};
</script>`;
const reservation = createServer();
const debugPort = await listen(reservation);
await close(reservation);
const pageServer = createServer((_req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8"); res.end(html);
});
const pagePort = await listen(pageServer);
const origin = "http://127.0.0.1:" + pagePort;
const scratch = await mkdtemp(join(tmpdir(), "uap-623-real-context-"));
const browser = spawn(executable, ["--headless=new", ...(process.env.UAP_ISOLATED_CHROMIUM==="1"?["--no-sandbox"]:[]), "--disable-gpu", "--no-first-run",
  "--disable-background-networking", "--disable-component-update", "--disable-sync",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  "--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${debugPort}`,
  "--window-size=900,700", `--user-data-dir=${scratch}`, origin], { stdio: "ignore" });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
try {
  const adapter = new ChromiumCdpBrowserAdapter({ endpoint: "http://127.0.0.1:" + debugPort });
  let target;
  for(let i=0; i<80&&!target;i++) {
    try { target=(await adapter.listTargets()).find(t=>t.pageOrigin===origin); } catch {/* browser starting */}
    if(!target) await delay(100);
  }
  assert.ok(target, "private browser's own synthetic target required");
  assert.match(target.environmentId, /^[A-Za-z0-9_-]+$/);
  const scope = { adapterId: adapter.descriptor.adapterId, environmentId: target.environmentId };
  const request = { environmentId: target.environmentId, requestedBy: "fixture-owner", includeLabels: false, includePageTitle: false, includeVisualEvidence: false };
  // This second connection controls only the synthetic fixture's own deterministic
  // state. It is not the UAP adapter, and mutation timing is not benchmarked.
  socket = new WebSocket("ws://127.0.0.1:" + debugPort + "/devtools/page/" + target.environmentId);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("fixture socket startup timeout")),5000);
    socket.addEventListener("open",()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener("error",()=>{clearTimeout(timer);reject(new Error("fixture socket failed"));},{once:true});
  });
  let nextId=0;
  async function step(revision){
    const id=++nextId;
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);socket.removeEventListener("message",message);};
      const message=e=>{
        const reply=JSON.parse(e.data);
        if(reply.id!==id)return;
        cleanup();
        if(reply.error||reply.result?.exceptionDetails||reply.result?.result?.value!==config.controls)
          reject(new Error("fixture mutation failed: " + JSON.stringify({code:reply.error?.code,exception:reply.result?.exceptionDetails?.exception?.description,value:reply.result?.result?.value})));
        else resolve();
      };
      const timer=setTimeout(()=>{cleanup();reject(new Error("fixture mutation timeout"));},3000);
      socket.addEventListener("message",message);
      socket.send(JSON.stringify({id,method:"Runtime.evaluate",params:{expression:`window.fixtureStep(${revision})`,returnByValue:true}}));
    });
  }
  let ready=false;
  for(let i=0;i<25&&!ready;i++){
    try { await step(0); ready=true; } catch(error) {
      if(i===24)throw error;
      await delay(100);
    }
  }
  await delay(100);
  const baseline = await adapter.observe(request);
  assert.equal(baseline.elements.length,config.controls);
  assert.equal(baseline.metadata.elementsTruncated,false);
  assert.equal(baseline.metadata.accessibilityTreeTruncated,false);
  assert.equal(baseline.metadata.screenshotsCollected,false);
  const selected = [20,120,220].map(x=>{
    const found=baseline.elements.find(e=>e.role==="button"&&e.bounds?.x===x&&e.bounds?.y===20);
    assert.ok(found,"selected fixture button at known position");
    return found.elementId;
  });
  assert.equal(new Set(selected).size,config.selected);
  const selectedSet=new Set(selected);
  const rows=[];
  const digests=createHash("sha256");
  let sequence=0;
  const bytes = value => Buffer.byteLength(JSON.stringify(value),"utf8");
  function timed(fn) {
    const start=performance.now(), value=fn(), elapsedMs=performance.now()-start;
    return {value,elapsedMs};
  }
  function project(session, observation, mode) {
    const start=performance.now();
    const update=session.accept(observation,selected,selected,mode==="selected"?selected:undefined);
    const encoded=bytes({context:update}), elapsedMs=performance.now()-start;
    return {update,encoded,elapsedMs};
  }
  for(let rep=1; rep<=config.repetitions;rep++){
    const full=new StructuralContextSession(scope), narrow=new StructuralContextSession(scope);
    for(let round=1; round<=config.warmupPerRepeat+config.measuredPerRepeat;round++){
      sequence++;
      await step(sequence);
      const captureStart=performance.now();
      const raw=await adapter.observe(request);
      const captureMs=performance.now()-captureStart;
      assert.equal(raw.elements.length,config.controls);
      assert.equal(raw.metadata.elementsTruncated,false);
      assert.equal(raw.metadata.accessibilityTreeTruncated,false);
      assert.equal(raw.metadata.eventCoverage,"sample_only");
      assert.equal(raw.metadata.screenshotsCollected,false);
      const snapshot=timed(()=>bytes({observation:raw}));
      // Alternate order to minimize warmed-cache/serialization order bias.
      let all, chosen;
      if(sequence%2){all=project(full,raw,"full");chosen=project(narrow,raw,"selected");}
      else{chosen=project(narrow,raw,"selected");all=project(full,raw,"full");}
      assert.deepEqual(all.update.geometry,chosen.update.geometry);
      assert.deepEqual(all.update.diagnoses,chosen.update.diagnoses);
      assert.deepEqual(all.update.eventSummary,chosen.update.eventSummary);
      assert.equal(all.update.sampleSequence,chosen.update.sampleSequence);
      for(const [i,geometry] of chosen.update.geometry.entries()){
        assert.equal(geometry.elementId,selected[i]);
        assert.equal(geometry.presence,"observed");
        assert.deepEqual(geometry.local2D.bounds,{x:20+i*100+(sequence%2)*7,y:20,width:80,height:34});
        assert.equal(geometry.local2D.frame.space,"viewport");
        assert.equal(geometry.world3D,null);
        assert.equal(geometry.local2D.frame.screenOffsetX,null);
      }
      if(round===1){assert.equal(all.update.delta,null);assert.equal(chosen.update.delta,null);}
      else{
        assert.equal(all.update.delta.outputTruncated,false);
        assert.equal(chosen.update.delta.outputTruncated,false);
        const scopedFull=all.update.delta.changes.filter(c=>c.subject==="frame"||selectedSet.has(c.id));
        assert.deepEqual(scopedFull,chosen.update.delta.changes);
        assert.equal(all.update.delta.changes.length,config.controls);
        assert.equal(chosen.update.delta.changes.length,config.selected);
        assert.ok(chosen.update.delta.changes.every(c=>c.fields.includes("bounds")));
      }
      assert.doesNotMatch(JSON.stringify([all.update,chosen.update]), /Fixture-private|127\.0\.0\.1|data:image/);
      if(round>config.warmupPerRepeat){
        const equivalent={geometry:chosen.update.geometry,diagnoses:chosen.update.diagnoses,eventSummary:chosen.update.eventSummary,changes:chosen.update.delta.changes};
        digests.update(JSON.stringify(equivalent));
        rows.push({repetition:rep,round:round-config.warmupPerRepeat,order:sequence%2?"full-first":"selected-first",
          rawElements:raw.elements.length,rawEvents:raw.events.length,eventCoverage:raw.metadata.eventCoverage,
          eventSummaryCoverage:chosen.update.eventSummary.coverage,eventSummaryCounts:chosen.update.eventSummary.counts,
          eventSummaryTruncated:chosen.update.eventSummary.truncated,sourceContinuity:chosen.update.eventSummary.sourceContinuity,
          captureMs,snapshotJsonMs:snapshot.elapsedMs,fullProjectionAndJsonMs:all.elapsedMs,selectedProjectionAndJsonMs:chosen.elapsedMs,
          rawSnapshotBytes:snapshot.value,fullContextBytes:all.encoded,selectedContextBytes:chosen.encoded,
          rawEventArrayBytes:bytes(raw.events),eventSummaryBytes:bytes(chosen.update.eventSummary),
          fullChangeCount:all.update.delta.changes.length,selectedChangeCount:chosen.update.delta.changes.length,
          exactSelectedGeometryEvidence:true});
      }
    }
  }
  const round=x=>Number(x.toFixed(3));
  const stats=values=>{
    const sorted=values.slice().sort((a,b)=>a-b);
    return {mean:round(values.reduce((a,b)=>a+b,0)/values.length),p50:round(sorted[Math.ceil(values.length*.5)-1]),p95:round(sorted[Math.ceil(values.length*.95)-1]),max:round(sorted.at(-1))};
  };
  const fields=["captureMs","snapshotJsonMs","fullProjectionAndJsonMs","selectedProjectionAndJsonMs",
    "rawSnapshotBytes","fullContextBytes","selectedContextBytes","rawEventArrayBytes","eventSummaryBytes"];
  const summarize=data=>Object.fromEntries(fields.map(field=>[field,stats(data.map(r=>r[field]))]));
  let sourceTree=null,commit=null,sourceClean=null;
  try {
    const cwd=fileURLToPath(new URL("../",import.meta.url));
    const git=(args)=>execFileSync("git",args,{cwd,encoding:"utf8",timeout:3000,stdio:["ignore","pipe","ignore"]}).trim();
    sourceTree=git(["rev-parse","HEAD^{tree}"]);commit=git(["rev-parse","HEAD"]);
    sourceClean=git(["status","--porcelain"])==="";
  } catch { /* Extracted source ZIP may have no Git metadata. */ }
  const report={sourceTree,commit,sourceClean,
    runtime:process.version,platform:platform(),arch:arch(),availableParallelism:availableParallelism(),config,
    observationCount:rows.length,selectedGeometryEvidenceDigest:digests.digest("hex"),
    equivalentSelectedPairs:rows.filter(r=>r.exactSelectedGeometryEvidence).length,
    eventSamplesWithEvents:rows.filter(r=>r.rawEvents>0).length,actualEventCount:rows.reduce((sum,r)=>sum+r.rawEvents,0),
    perRepetition:Array.from({length:config.repetitions},(_,i)=>({repetition:i+1,...summarize(rows.filter(r=>r.repetition===i+1))})),
    summary:summarize(rows),rows};
  console.log(JSON.stringify(report,null,2));
}finally{
  socket?.close();
  if(browser.exitCode===null){const exited=once(browser,"exit");browser.kill("SIGTERM");await exited.catch(()=>{});}
  await close(pageServer);
  await rm(scratch,{recursive:true,force:true});
}
