/** Real local Chromium rooms-layout fixture; memory registry only. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdirSync} from "node:fs";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_ROOMS_LAYOUT_OUTPUT;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit local loopback Chromium fixture required");
if(output)mkdirSync(output,{recursive:true});
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const actor="rooms_layout_fixture";
const workspace=store.createWorkspace("Oda Akışı Provası",actor);
const other=store.createWorkspace("İkinci Sentetik Alan",actor);
const rooms=Array.from({length:8},(_,i)=>store.createRoom(workspace.workspaceId,actor,`Prova Odası ${i+1}`));
store.createRoom(other.workspaceId,actor,"İkinci Alan Odası");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin="http://127.0.0.1:"+server.address().port;let browser,failOverview=false,failedOverviewRequests=0;const external=[],errors=[],records=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
 for(const {width,height} of [{width:390,height:844},{width:768,height:900},{width:1440,height:900}])for(const theme of ["light","dark"]){
  const context=await browser.newContext({viewport:{width,height},colorScheme:theme,serviceWorkers:"block"});
  await context.route("**/*",route=>{const url=new URL(route.request().url());if(url.origin!==origin){external.push(url.href);return route.abort()}if(failOverview&&url.pathname===`/api/workspaces/${workspace.workspaceId}/room-overview`){failOverview=false;failedOverviewRequests++;return route.fulfill({status:503,contentType:"application/json",body:'{"error":"synthetic overview error"}'})}return route.continue()});
  const page=await context.newPage();page.setDefaultTimeout(12000);page.on("pageerror",e=>errors.push(e.message));
  await page.goto(origin+"/");await page.locator("#settings").click();await page.locator("#actor").fill(actor);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status")?.textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();
  await page.getByRole("button",{name:/Oda Akışı Provası/}).click();
  await page.waitForFunction(()=>document.querySelector("#screen .roomsLayout .glow .subrooms .roomrow"));
  await page.waitForFunction(()=>document.querySelectorAll("#screen .glow .subrooms .roomrow").length===8);
  const data=await page.evaluate(()=>{
   const rect=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}};
   const screen=document.querySelector("#screen"),roomsLayout=screen.querySelector(".roomsLayout"),sidebar=roomsLayout?.querySelector(":scope > .panel"),glow=roomsLayout?.querySelector(":scope > .glow"),panels=[...glow.querySelectorAll(":scope > .layout > .panel")];
   return {viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,templateShelf:rect(screen.querySelector(":scope > .shelf")),roomsLayout:rect(roomsLayout),workspaceSidebar:rect(sidebar),selectedArea:rect(glow),banner:rect(glow.querySelector(":scope > .banner")),actionRow:rect(glow.querySelector(":scope > .line")),childRoomPanel:rect(panels[0]),roomSummary:rect(panels[1]),childFilter:rect(panels[0]?.querySelector(".room-filter")),childFilterHelp:rect(panels[0]?.querySelector(".room-filter-help")),childRows:[...screen.querySelectorAll(".glow .subrooms .roomrow")].length};
  });
  assert.equal(data.scrollWidth,width,`No horizontal overflow at ${width}px ${theme}`);assert.equal(data.childRows,8);
  assert.ok(data.roomSummary.height<data.childRoomPanel.height,`Room summary should use its content height at ${width}px`);
  assert.equal(await page.locator("#screen").getByRole("searchbox",{name:"Alt oda ara"}).count(),1);
  const clearFilters=page.getByRole("button",{name:"Alt oda filtrelerini temizle"});assert.equal(await clearFilters.isVisible(),false);
  if(output)await page.screenshot({path:join(output,`rooms-${width}-${theme}.png`),fullPage:true});
  records.push({width,theme,...data});
  // Existing search, clear and selection flow must stay usable in the dense layout.
  const search=page.getByRole("searchbox",{name:"Alt oda ara"});await search.fill("3");
  assert.equal(await clearFilters.isVisible(),true);
  assert.equal(await page.locator("#screen .glow .subrooms .roomrow:visible").count(),1);
  await page.getByRole("button",{name:"Alt oda aramasını temizle"}).click();assert.equal(await search.inputValue(),"");
  assert.equal(await clearFilters.isVisible(),false);
  await page.getByRole("combobox",{name:"Alt oda durumu"}).selectOption("inactive");assert.equal(await clearFilters.isVisible(),true);
  await clearFilters.click();assert.equal(await page.getByRole("combobox",{name:"Alt oda durumu"}).inputValue(),"all");assert.equal(await clearFilters.isVisible(),false);
  assert.equal(await search.evaluate(e=>e===document.activeElement),true);
  const tabsBefore=page.context().pages().length;await page.locator("#screen .glow .subrooms .roomrow button:not(.dots)").first().click();
  await page.locator('#screen[aria-label="Oda yönetimi"]').waitFor();assert.equal(page.context().pages().length,tabsBefore);
  await page.locator("#bar").getByRole("button",{name:"Odalar",exact:true}).click();await page.locator('#screen[aria-label="Odalar"]').waitFor();
  assert.equal(page.context().pages().length,tabsBefore);assert.equal(await search.count(),1);
  assert.equal(await page.locator("#screen .glow .subrooms .roomrow").count(),8);
  if(width===390&&theme==="light"){
   await search.fill("does-not-match");assert.equal(await page.locator("#room-filter-child-status").textContent(),"Eşleşen oda yok. Aramayı temizleyin.");
   assert.equal(await page.locator("#screen .glow .subrooms .roomrow:visible").count(),0);
   await page.getByRole("button",{name:"Alt oda aramasını temizle"}).click();
   failOverview=true;await page.locator("#rooms-page").click();
   while(failedOverviewRequests===0)await new Promise(resolve=>setTimeout(resolve,20));
   await page.waitForFunction(()=>[...document.querySelectorAll("#screen .glow .subrooms .roomrow")].length===8&&[...document.querySelectorAll("#screen .glow .subrooms .roomrow")].every(r=>r.dataset.roomRegistryStatus==="unknown"));
   await page.waitForFunction(()=>document.querySelector("#screen .stats")?.textContent.includes("—"));
  }
  if(width===390&&theme==="light"){
   await search.focus();await page.keyboard.press("Tab");await page.keyboard.press("Shift+Tab");
   assert.ok(await search.evaluate(e=>e.matches(":focus-visible")&&parseFloat(getComputedStyle(e).outlineWidth)>=2));
  }
  await context.close();
 }
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,records,syntheticOverviewFailures:failedOverviewRequests,externalRequests:external.length,pageErrors:errors.length}));
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
