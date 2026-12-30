/** Paired real local Chromium geometry lookup; synthetic loopback fixture only. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';
import { ChromiumCdpBrowserAdapter } from '../dist/adapters/chromium-cdp.js';
const executable=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!executable||!isAbsolute(executable)||process.env.UAP_RTC_LOOPBACK!=='1')throw Error('Explicit isolated loopback fixture and trusted Chromium path required');
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));});
const close=server=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const reservation=createServer();const debugPort=await listen(reservation);await close(reservation);
const pageServer=createServer((req,res)=>{
  if(req.method!=='GET'||req.url!=='/'){res.writeHead(404).end();return;}
  res.setHeader('content-type','text/html; charset=utf-8');res.end(`<!doctype html><title>Private fixture title</title><style>body{margin:0}button{position:absolute;width:80px;height:30px;box-sizing:border-box}</style><div id="container"></div><script>const parent=document.getElementById('container'); for(let i=0;i<48;i++){let b=document.createElement('button');b.textContent='Private fixture '+i;b.style.left=(20+(i%8)*100)+'px';b.style.top=(20+Math.floor(i/8)*60)+'px';parent.append(b);}window.fixtureRound=n=>{for(let i=0;i<48;i++)parent.children[i].style.left=(20+(i%8)*100+(n%2)*11)+'px';return parent.children.length};</script>`);
});
const origin='http://127.0.0.1:'+await listen(pageServer), profile=await mkdtemp(join(tmpdir(),'uap-geometry-paired-'));
const browser=spawn(executable,['--headless=new',...(process.env.UAP_ISOLATED_CHROMIUM==='1'?['--no-sandbox']:[]),'--disable-gpu','--no-first-run','--disable-background-networking','--disable-component-update','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--remote-debugging-address=127.0.0.1',`--remote-debugging-port=${debugPort}`,'--window-size=900,700',`--user-data-dir=${profile}`,origin],{stdio:'ignore'});
let socket;
try {
  const adapter=new ChromiumCdpBrowserAdapter({endpoint:'http://127.0.0.1:'+debugPort});let target;
  for(let i=0;i<80&&!target;i++){try{target=(await adapter.listTargets()).find(t=>t.pageOrigin===origin);}catch{}if(!target)await delay(100);}
  assert.ok(target,'own synthetic browser target not found');assert.match(target.environmentId,/^[A-Za-z0-9_-]+$/);
  const request={environmentId:target.environmentId,requestedBy:'fixture-owner',includeLabels:false,includePageTitle:false,includeVisualEvidence:false};
  const baseline=await adapter.observe(request);assert.equal(baseline.elements.length,48);assert.equal(baseline.elements.filter(e=>e.bounds).length,48);
  const selected=[baseline.elements[0].elementId,baseline.elements[20].elementId,baseline.elements[47].elementId];
  // Fixture-only mutation transport, not the platform adapter or exported API.
  socket=new WebSocket(`ws://127.0.0.1:${debugPort}/devtools/page/${target.environmentId}`);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  let serial=0;const mutate=round=>new Promise((resolve,reject)=>{
    const id=++serial;const timer=setTimeout(()=>{socket.removeEventListener('message',onMessage);reject(Error('fixture mutation timed out'));},3000);
    const onMessage=e=>{const data=JSON.parse(e.data.toString());if(data.id!==id)return;clearTimeout(timer);socket.removeEventListener('message',onMessage);if(data.error||data.result?.result?.value!==48)return reject(Error('fixture mutation failed'));resolve();};
    socket.addEventListener('message',onMessage);socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression:`window.fixtureRound(${round})`,returnByValue:true}}));
  });
  const measured=async req=>{const now=performance.now();const observation=await adapter.observe(req);return {observation,ms:performance.now()-now};};
  const project=(observation)=>selected.map(id=>observation.elements.find(e=>e.elementId===id)?.bounds??null);
  const rows=[];
  for(let i=0;i<20;i++){
    await mutate(i);let full,narrow;
    if(i%2===0){full=await measured(request);narrow=await measured({...request,geometryTargetIds:selected});}
    else{narrow=await measured({...request,geometryTargetIds:selected});full=await measured(request);}
    assert.deepEqual(project(full.observation),project(narrow.observation));assert.ok(project(narrow.observation).every(Boolean));
    assert.equal(full.observation.elements.length,48);assert.equal(narrow.observation.elements.length,48);
    assert.equal(full.observation.elements.filter(e=>e.bounds).length,48);assert.equal(narrow.observation.elements.filter(e=>e.bounds).length,3);
    assert.equal(narrow.observation.metadata.geometryCoverage,'bounded_or_unknown');assert.equal(narrow.observation.metadata.geometryWithheldCount,45);
    assert.doesNotMatch(JSON.stringify(narrow.observation.elements),/Private fixture/);
    if(i>=4)rows.push({order:i%2===0?'broad-first':'selected-first',broadMs:Math.round(full.ms*1000)/1000,selectedMs:Math.round(narrow.ms*1000)/1000,semanticCount:48,broadGeometryCount:48,selectedGeometryCount:3,exactSelectedEvidence:true});
  }
  const stats=key=>{const values=rows.map(row=>row[key]).sort((a,b)=>a-b);const p=q=>values[Math.ceil(q*values.length)-1];return {mean:values.reduce((a,b)=>a+b,0)/values.length,p50:p(.5),p95:p(.95)};};
  console.log(JSON.stringify({fixtureOnly:true,realChromium:true,runtime:process.version,sourceTree:execFileSync('git',['rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim(),sourceClean:execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim()==='',pairCount:rows.length,exactSelectedPairs:rows.length,expectedBroadBoxReadsPerCapture:96,expectedSelectedBoxReadsPerCapture:6,semanticRecords:48,broad:stats('broadMs'),selected:stats('selectedMs'),rows,limitations:'Single isolated fixture; expected box-read counts derive from stable nodes and two rounds (not packet instrumentation); not general model or task performance, no atomicity or WAN claim.'},null,2));
}finally{
  if(socket)socket.close();browser.kill('SIGTERM');
  await new Promise(resolve=>{if(browser.exitCode!==null||browser.signalCode!==null)return resolve();const timer=setTimeout(()=>browser.kill('SIGKILL'),3000);browser.once('exit',()=>{clearTimeout(timer);resolve();});});
  await close(pageServer);await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:50});
}
