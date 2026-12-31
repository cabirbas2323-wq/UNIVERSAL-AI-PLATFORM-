/** Measurement-only local dashboard controls/render fixture. No provider work. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
const idleMs=Number(process.env.UAP_PERF_IDLE_MS||30000),output=process.env.UAP_PERF_OUTPUT;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1"||
  !Number.isFinite(idleMs)||idleMs<30000||(output&&!isAbsolute(output)))throw Error("Explicit loopback fixture, absolute Chromium paths, and >=30s idle required.");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const scenarios=[{rooms:1,sessions:1},{rooms:10,sessions:25},{rooms:25,sessions:50}];
for(let i=0;i<scenarios.length;i++){
  const item=scenarios[i],actor="controls_perf_owner_"+i;
  const ws=store.createWorkspace("Controls benchmark "+i,actor),roomIds=[];
  for(let n=0;n<item.rooms;n++)roomIds.push(store.createRoom(ws.workspaceId,actor,"Synthetic room "+n).roomId);
  for(let n=0;n<item.sessions;n++)store.createAgentSession(roomIds[n%roomIds.length],actor,"gemini","Synthetic session "+n);
  item.actor=actor;item.workspaceId=ws.workspaceId;
}
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
let browser;const results=[];
const percentile=(values,p)=>{const sorted=[...values].sort((a,b)=>a-b);return Math.round(sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*p)-1)]*1000)/1000;};
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  for(const scenario of scenarios){
    const context=await browser.newContext({viewport:{width:1280,height:850},serviceWorkers:"block"});
    let requestCount=0,abortCount=0,externalCount=0,nonGetCount=0;
    const page=await context.newPage();page.setDefaultTimeout(10000);
    await context.route("**/*",route=>{
      const req=route.request();
      if(new URL(req.url()).origin!==origin){externalCount++;return route.abort();}
      if(req.method()!=="GET"){nonGetCount++;return route.abort();}
      return route.continue();
    });
    page.on("request",req=>{if(new URL(req.url()).origin===origin)requestCount++;});
    page.on("requestfailed",req=>{if(new URL(req.url()).origin===origin&&/aborted/i.test(req.failure()?.errorText||""))abortCount++;});
    await page.goto(origin+"/");await page.locator("#settings").click();
    await page.locator("#actor").fill(scenario.actor);await page.locator("#connect").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    await page.locator("#home").click();await page.waitForFunction(()=>document.body.dataset.view==="home");
    await page.waitForTimeout(1000);
    const controlVisible=await page.evaluate(()=>typeof window.controls==="function");
    assert.equal(controlVisible,true,"controls() must be reachable in the browser fixture for isolated measurement");
    await page.evaluate(()=>{
      window.__controlsMeasure={identityRecords:0,screenRecords:0,barRecords:0};
      window.__controlsIdentityObserver=new MutationObserver(records=>window.__controlsMeasure.identityRecords+=records.length);
      window.__controlsScreenObserver=new MutationObserver(records=>window.__controlsMeasure.screenRecords+=records.length);
      window.__controlsBarObserver=new MutationObserver(records=>window.__controlsMeasure.barRecords+=records.length);
      window.__controlsIdentityObserver.observe(document.querySelector("#identity-detail"),{childList:true});
      window.__controlsScreenObserver.observe(document.querySelector("#screen"),{childList:true});
      window.__controlsBarObserver.observe(document.querySelector("#bar"),{childList:true});
    });
    const beforeIdle={requests:requestCount,aborts:abortCount};
    await page.waitForTimeout(idleMs);
    const idle=await page.evaluate(()=>({...window.__controlsMeasure}));
    const idleRequests=requestCount-beforeIdle.requests,idleAborts=abortCount-beforeIdle.aborts;
    await page.evaluate(()=>{window.__controlsMeasure.identityRecords=0;window.__controlsMeasure.screenRecords=0;window.__controlsMeasure.barRecords=0;});
    const durations=[];const beforeControlled={requests:requestCount,aborts:abortCount};
    for(let n=0;n<10;n++){
      durations.push(await page.evaluate(()=>{const start=performance.now();window.controls();return performance.now()-start;}));
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }
    await page.waitForTimeout(800);
    const controlled=await page.evaluate(()=>({...window.__controlsMeasure}));
    const controlledRequests=requestCount-beforeControlled.requests,controlledAborts=abortCount-beforeControlled.aborts;
    await page.locator("#settings").click();
    await page.evaluate(()=>{window.__controlsMeasure.identityRecords=0;window.__controlsMeasure.screenRecords=0;window.__controlsMeasure.barRecords=0;});
    const beforeBusy={requests:requestCount,aborts:abortCount};
    await page.locator("#refresh-scope").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan, oda, oturum ve yetkiler yenilendi"));
    await page.waitForTimeout(300);
    const transitioned=await page.evaluate(()=>({...window.__controlsMeasure}));
    const row={rooms:scenario.rooms,sessions:scenario.sessions,idleMs,
      idle:{identityMutationRecords:idle.identityRecords,screenMutationRecords:idle.screenRecords,barMutationRecords:idle.barRecords,requests:idleRequests,aborts:idleAborts},
      tenControls:{identityMutationRecords:controlled.identityRecords,screenMutationRecords:controlled.screenRecords,barMutationRecords:controlled.barRecords,
        requests:controlledRequests,aborts:controlledAborts,
        controlsCallMs:{p50:percentile(durations,.5),p95:percentile(durations,.95),samples:durations}},
      busyScopeRefresh:{identityMutationRecords:transitioned.identityRecords,screenMutationRecords:transitioned.screenRecords,barMutationRecords:transitioned.barRecords,
        requests:requestCount-beforeBusy.requests,aborts:abortCount-beforeBusy.aborts},
      externalRequests:externalCount,nonGetRequests:nonGetCount};
    results.push(row);console.log(JSON.stringify(row));
    assert.equal(externalCount,0);assert.equal(nonGetCount,0);
    if(process.env.UAP_PERF_EXPECT_NOOP==="1"){
      assert.equal(row.tenControls.identityMutationRecords,0,"identical idle control state must not rewrite identity text");
      assert.equal(row.tenControls.barMutationRecords,0,"identical idle control state must not rerender the shell");
      assert.equal(row.tenControls.requests,0,"identical idle control state must not restart local reads");
      assert.ok(row.busyScopeRefresh.identityMutationRecords>0&&row.busyScopeRefresh.barMutationRecords>0,
        "a real busy-state transition must still trigger the shell render");
      assert.ok(row.busyScopeRefresh.requests>0,"an explicit scope refresh must still perform its local reads");
    }
    await context.close();
  }
  const payload={browser:await browser.version(),origin:"127.0.0.1 loopback",idleMs,scenarios:results};
  console.log("SUMMARY "+JSON.stringify(payload));
  if(output)await writeFile(output,JSON.stringify(payload,null,2)+"\n");
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
