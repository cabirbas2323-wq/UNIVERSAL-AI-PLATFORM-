/** Local HTTP + actual isolated Chromium; synthetic room and session records only. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdirSync} from "node:fs";
const mp=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_OVERVIEW_OUTPUT;
if(!mp||!exe||!isAbsolute(mp)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Isolated fixture required");
if(output)mkdirSync(output,{recursive:true});
const {chromium}=await import(pathToFileURL(mp).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const actor="overview_owner_fixture";
const ws=store.createWorkspace("Overview multi-page fixture",actor),other=store.createWorkspace("Empty overview fixture",actor);
const rooms=Array.from({length:21},(_,i)=>store.createRoom(ws.workspaceId,actor,`Room fixture ${i}`));
const otherRoom=store.createRoom(other.workspaceId,actor,"Empty room");
const ordered=store.listRooms(ws.workspaceId,actor);
for(let i=0;i<13;i++)store.createAgentSession(ordered[0].roomId,actor,"codex",`Session ${i}`);
store.createAgentSession(ordered[1].roomId,actor,"claude","Second room session");
const completed=store.createRoomTask(ordered[0].roomId,actor,{title:"Synthetic checklist private title"});
store.updateRoomTask(ordered[0].roomId,actor,completed.taskId,{expectedRevision:completed.revision,completed:true});
store.createRoomTask(ordered[20].roomId,actor,{title:"Synthetic task second page"});
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port;let browser,mode="normal",writes=0,reads=[];
const errors=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
   const req=route.request(),url=new URL(req.url());if(url.origin!==origin){errors.push("external");return route.abort()}
   if(req.method()!=="GET")writes++;
   if(url.pathname.endsWith("/room-overview")){
     const offset=Number(url.searchParams.get("offset"));reads.push([url.pathname,offset,mode]);
     const response=await route.fetch();const data=await response.json();
     if(url.pathname.includes(ws.workspaceId)){
       if(mode==="delayed"){await new Promise(r=>setTimeout(r,550));try{return await route.fulfill({response})}catch{return}}
       if(mode==="scope")data.workspaceId=other.workspaceId;
       if(mode==="offset"&&offset===0)data.nextOffset=0;
       if(mode==="duplicate-room"&&offset===20)data.rooms=[{...data.rooms[0],roomId:ordered[0].roomId}];
       if(mode==="foreign"&&offset===0)data.rooms[0].roomId=otherRoom.roomId;
       if(mode==="different-role"&&offset===0)data.rooms[0].selfRole="viewer";
       if(mode==="duplicate-session"&&offset===0){
         const filled=data.rooms.filter(r=>r.sessions.length);assert.ok(filled.length>=2);
         filled[1].sessions[0]={...filled[0].sessions[0]};
       }
       if(mode==="missing-last"&&offset===20)data.rooms=[];
       if(mode==="wrong-status")return route.fulfill({status:201,contentType:"application/json",body:JSON.stringify(data)});
       if(mode==="bad-name"&&offset===0)data.rooms[0].name="PRIVATE_MALFORMED_NAME";
       if(mode==="bad-task-count"&&offset===20)data.rooms[0].completedTaskCount=data.rooms[0].taskCount+1;
       if(mode==="missing-task-count"&&offset===0)delete data.rooms[0].taskCount;
       return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(data)});
     }
     return route.fulfill({response});
   }
   return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
 await page.goto(origin+"/#settings");await page.locator("#actor").fill(actor);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 const gotoWorkspace=async id=>{
   await page.locator("#settings").click();await page.locator("#workspace").selectOption(id);
   await page.waitForFunction(()=>!document.querySelector("#refresh-scope").disabled);
   await page.locator("#home").click();
 };
 await gotoWorkspace(ws.workspaceId);
 await page.locator(".system").getByText(/alt sınır, eksik veri/).waitFor();
 assert.match(await page.locator(".metrics").textContent(),/≥ 11/);
 assert.equal(await page.locator(".system progress").isHidden(),true);
 assert.equal(await page.locator(".system .ring").textContent(),"— / —");
 assert.ok(reads.some(([p,o])=>p.includes(ws.workspaceId)&&o===20));
 assert.match(await page.locator(".checklist-overview").textContent(),/1 \/ 2 \(%50\)/);
 assert.doesNotMatch(await page.locator("#screen").textContent(),/Synthetic checklist private title|Synthetic task second page/);
 if(output)await page.screenshot({path:join(output,"overview-partial.png")});
 console.log("PASS real two-page overview, truncated sample lower bound and unavailable global ratio");
 for(const bad of ["scope","offset","duplicate-room","foreign","different-role","duplicate-session","missing-last","wrong-status","bad-name","bad-task-count","missing-task-count"]){
   mode=bad;await page.locator("#home").click();
   await page.locator(".cards").getByText(/Oda özeti doğrulanamadı/).waitFor();
   assert.equal(await page.locator(".system .ring").textContent(),"— / —");assert.equal(await page.locator(".system progress").isHidden(),true);
   assert.match(await page.locator(".checklist-overview").textContent(),/Doğrulanmadı/);
   assert.doesNotMatch(await page.locator("#screen").textContent(),/PRIVATE_MALFORMED_NAME/);
   assert.equal(await page.locator(".recent").getByText("Durum bilinmiyor",{exact:true}).count(),3);
 }
 console.log("PASS eleven malformed/ambiguous/foreign/duplicate/omitted/count cases rejected; no stale badge, false zero or invented task ratio");
 mode="delayed";await page.locator("#home").click();await page.locator(".cards").getByText(/özeti doğrulanıyor/).waitFor();
 await gotoWorkspace(other.workspaceId);
 await page.locator(".system").getByText("Aktif / toplam oturum",{exact:true}).waitFor();
 assert.equal(await page.locator(".system .ring").textContent(),"0 / 0");
 assert.match(await page.locator(".checklist-overview").textContent(),/Görev yok/);
 await new Promise(r=>setTimeout(r,750));assert.equal(await page.locator(".system .ring").textContent(),"0 / 0");
 assert.equal(await page.locator("#workspace").inputValue(),other.workspaceId);
 assert.equal(await page.locator(".recent").getByText("Empty room",{exact:true}).count(),1);
 assert.equal(writes,0);assert.deepEqual(errors,[]);
 console.log("PASS late old-scope response cannot fill new workspace; validated empty counts are genuine zero");
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r))}
