/** Synthetic local Chromium render benchmark for Dashboard populate().
 * Usage: node scripts/dashboard-render-benchmark.mjs
 * For an exact prior-source comparison set UAP_DASHBOARD_JS_SOURCE to a local
 * dashboard.js snapshot. Only disposable in-memory loopback data is used. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFile, mkdir, writeFile } from "node:fs/promises";
const modulePath=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
const sourcePath=process.env.UAP_DASHBOARD_JS_SOURCE, output=process.env.UAP_DASHBOARD_BENCH_OUTPUT;
const roomCount=Number(process.env.UAP_BENCH_ROOM_COUNT||25);
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||
   process.env.UAP_RTC_LOOPBACK!=="1"||![25,200,1000].includes(roomCount)||(sourcePath&&!isAbsolute(sourcePath))||(output&&!isAbsolute(output)))
  throw Error("Explicit isolated loopback Chromium and absolute optional paths required");
const {chromium}=await import(pathToFileURL(modulePath).href);
const source=await readFile(sourcePath||new URL("../public/dashboard.js",import.meta.url),"utf8");
const sourceStart='    function populate(data, overviewState = "loading") {';
const sourceEnd='    }\n    populate(new Map(),ws?"loading":"idle");';
if(!source.includes(sourceStart)||!source.includes(sourceEnd))throw Error("Dashboard populate instrumentation anchors changed");
const dashboardSource=source.replace(sourceStart,sourceStart+`\n      window.__uapPopulateMetrics ||= [];\n      const __uapPopulateStart=performance.now(), __uapPopulateElements=window.__uapCreateCount||0;`)
  .replace(sourceEnd,`      window.__uapPopulateMetrics.push({state:overviewState,view:document.body.dataset.view,rooms:items.length,ms:performance.now()-__uapPopulateStart,elements:(window.__uapCreateCount||0)-__uapPopulateElements});\n    }\n    populate(new Map(),ws?"loading":"idle");`);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store}=await import("../dist/server.js");
const actor="dashboard_render_fixture_owner";
const workspace=store.createWorkspace("Render Fixture",actor),rooms=[];
for(let i=0;i<roomCount;i++){
  const room=store.createRoom(workspace.workspaceId,actor,`Fixture ${String(i).padStart(4,"0")}`,{roomId:`bench_${String(i).padStart(4,"0")}`});
  rooms.push(room);
  for(const provider of ["codex","claude","gemini","fixtureai"])
    store.createAgentSession(room.roomId,actor,provider,`Synthetic ${provider}`,{sessionId:`session_${String(i).padStart(4,"0")}_${provider}`});
}
const outsider="dashboard_render_outsider",hidden=store.createWorkspace("Private Render Fixture",outsider);
store.createRoom(hidden.workspaceId,outsider,"Private Room",{roomId:"bench_private_room"});
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin="http://127.0.0.1:"+server.address().port;
let browser;const fixtureSize=roomCount,requests=[],errors=[],overviewCache=new Map();
const percentile=(values,p)=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.min(sorted.length-1,Math.ceil(p*sorted.length)-1)];};
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  await context.addInitScript(()=>{
    window.__uapCreateCount=0;window.__uapPopulateMetrics=[];
    const original=Document.prototype.createElement;
    Document.prototype.createElement=function(...args){window.__uapCreateCount++;return original.apply(this,args);};
  });
  await context.route("**/*",async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){errors.push("external request");return route.abort();}
    requests.push([request.method(),url.pathname+url.search]);
    if(request.method()!=="GET"){errors.push("non-GET request");return route.abort();}
    if(url.pathname.endsWith("/room-overview")){
      const key=fixtureSize+":"+url.pathname+url.search;
      if(overviewCache.has(key))return route.fulfill({status:200,contentType:"application/json",body:overviewCache.get(key)});
      const response=await route.fetch(),page=await response.json(),offset=Number(url.searchParams.get("offset")||0);
      const visible=page.rooms.slice(0,Math.max(0,fixtureSize-offset));
      const nextOffset=offset+visible.length<fixtureSize?offset+visible.length:null;
      const body=JSON.stringify({...page,rooms:visible,nextOffset});overviewCache.set(key,body);
      await route.fulfill({status:response.status(),contentType:"application/json",body});await response.dispose();return;
    }
    if(url.pathname.match(/^\/api\/workspaces\/[^/]+\/rooms$/)){
      const response=await route.fetch(),data=await response.json();
      const body=JSON.stringify({...data,rooms:data.rooms.slice(0,fixtureSize)});
      await route.fulfill({status:response.status(),contentType:"application/json",body});await response.dispose();return;
    }
    if(url.pathname==="/ui/dashboard.js")
      return route.fulfill({status:200,contentType:"text/javascript; charset=utf-8",body:dashboardSource});
    return route.continue();
  });
  const page=await context.newPage();page.setDefaultTimeout(30000);page.on("pageerror",e=>errors.push(e.message));
  await page.goto(origin);await page.locator("#settings").click();
  await page.locator("#actor").fill(actor);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status")?.textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#home").click();
  await page.waitForFunction(()=>window.__uapPopulateMetrics.some(m=>m.view==="home"&&m.state==="ready"));
  const samples=[];
  async function capture(view,size){
    const before=await page.evaluate(()=>window.__uapPopulateMetrics.length);
    await page.locator(view==="home"?"#home":"#rooms-page").click();
    await page.waitForFunction(({before,view,size})=>window.__uapPopulateMetrics.slice(before).some(m=>m.view===view&&m.rooms===size&&m.state==="ready"),{before,view,size})
      .catch(async e=>{console.error("debug-capture",view,size,await page.evaluate(()=>({view:document.body.dataset.view,metrics:window.__uapPopulateMetrics.slice(-5),status:document.querySelector("#status")?.textContent,screen:document.querySelector("#screen")?.innerText})),errors);throw e;});
    const metric=await page.evaluate(({before,view,size})=>window.__uapPopulateMetrics.slice(before).filter(m=>m.view===view&&m.rooms===size&&m.state==="ready").at(-1),{before,view,size});
    samples.push({size,view,ms:metric.ms,elements:metric.elements});
  }
  const size=roomCount;
  const first=await page.evaluate(size=>window.__uapPopulateMetrics.filter(m=>m.view==="home"&&m.rooms===size&&m.state==="ready").at(-1),size);
  samples.push({size,view:"home",ms:first.ms,elements:first.elements});
  assert.equal(await page.locator(".recent .roomrow").count(),3);
  const actualOrder=await page.locator('.recent .roomrow button[data-room-focus-action="open"]').evaluateAll(nodes=>nodes.map(n=>n.dataset.roomFocusId));
  assert.deepEqual(actualOrder,[...rooms].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,3).map(r=>r.roomId));
  const cards=await page.locator(".cards > .tile").allTextContents();
  for(const provider of ["Codex","Claude","Gemini","fixtureai"])
    assert.ok(cards.some(text=>text.includes(provider)&&text.includes(String(size)+" oturum")),`provider count mismatch for ${provider}`);
  await capture("rooms",size);
  assert.equal(await page.locator("#screen .subrooms > .roomrow").count(),size);
  assert.doesNotMatch(await page.locator("#screen").innerText(),/Private Render Fixture|Private Room/);
  if(size===1000){
    const search=page.getByRole("searchbox",{name:"Alt oda ara"});await search.fill("Fixture 0999");
    assert.equal(await page.locator("#screen .subrooms > .roomrow:visible").count(),1);
    assert.match(await page.locator("#room-filter-child-status").innerText(),/1 \/ 1000/);
    await search.press("Escape");assert.equal(await page.locator("#screen .subrooms > .roomrow:visible").count(),1000);
  }
  for(let i=0;i<14;i++){await capture("home",size);await capture("rooms",size);}
  const result={chromium:await browser.version(),source:sourcePath||"current working tree",roomCount,samples,
    summary:["home","rooms"].map(view=>{
      const matched=samples.filter(s=>s.view===view);
      return {size,view,n:matched.length,p50Ms:+percentile(matched.map(x=>x.ms),.5).toFixed(3),p95Ms:+percentile(matched.map(x=>x.ms),.95).toFixed(3),
        p50CreatedElements:percentile(matched.map(x=>x.elements),.5),p95CreatedElements:percentile(matched.map(x=>x.elements),.95)};
    }),requestCount:requests.length,overviewGETs:requests.filter(x=>x[1].includes("/room-overview")).length,errors};
  assert.deepEqual(errors,[]);assert.ok(requests.every(x=>x[0]==="GET"));
  if(output){await mkdir(output,{recursive:true});await writeFile(join(output,"dashboard-render-benchmark.json"),JSON.stringify(result,null,2)+"\n");}
  console.log(JSON.stringify(result,null,2));await context.close();
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
