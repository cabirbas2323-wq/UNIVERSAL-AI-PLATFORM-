/** Local Chromium actual HTTP, synthetic metadata; no provider/account launch. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdirSync} from "node:fs";
const mp=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_PROVIDER_MANAGER_OUTPUT;
if(!mp||!exe||!isAbsolute(mp)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Isolated fixture required");
if(output)mkdirSync(output,{recursive:true});
const {chromium}=await import(pathToFileURL(mp).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const owner="provider_owner_fixture",peer="provider_peer_fixture";
const ws=store.createWorkspace("Local provider fixture",owner);
const a=store.createRoom(ws.workspaceId,owner,"First room"),b=store.createRoom(ws.workspaceId,owner,"Second room");
store.addWorkspaceMember(ws.workspaceId,owner,peer,WorkspaceRole.EDITOR);
store.addRoomMember(a.roomId,owner,peer,RoomRole.EDITOR);
const mine=store.createAgentSession(a.roomId,owner,"codex","Own Codex fixture");
store.createAgentSession(a.roomId,owner,"gemini","Own Gemini fixture");
store.createAgentSession(a.roomId,peer,"codex","PRIVATE_OTHER_LABEL");
store.createAgentSession(b.roomId,owner,"claude","Second Claude fixture");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port;let browser,mode="",reads=0,writes=0,fullReads=0;
const errors=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:850},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
   const req=route.request(),url=new URL(req.url());if(url.origin!==origin){errors.push("external request");return route.abort()}
   if(req.method()!=="GET")writes++;
   if(url.pathname.endsWith("/sessions"))fullReads++;
   if(url.pathname.endsWith("/session-summaries")){
     reads++;
     if(mode==="bad"){mode="";const response=await route.fetch();const data=await response.json();data.sessions.push({...data.sessions[0],roomId:b.roomId});return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(data)})}
     if(mode==="reject"){mode="";return route.fulfill({status:403,contentType:"application/json",body:'{"error":"PRIVATE_BOGUS_RESPONSE"}'})}
     if(mode==="hidden"){mode="";const response=await route.fetch();const data=await response.json();data.sessions.find(row=>!row.ownedBySelf).label="PRIVATE_OTHER_LABEL";return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(data)})}
     if(mode==="delay"){mode="";const response=await route.fetch();const data=await response.json();await new Promise(r=>setTimeout(r,500));try{return await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(data)})}catch{return}}
   }
   return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
 await page.goto(origin+"/#settings");await page.locator("#actor").fill(owner);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await page.locator("#home").click();const dialog=page.locator("dialog.provider-session-dialog");
 const open=async()=>{await page.getByRole("button",{name:"Yönet",exact:true}).click();await dialog.waitFor();};
 const load=async room=>{await dialog.locator("#provider-manager-room").selectOption(room.roomId);await dialog.getByRole("button",{name:"Oturumları getir"}).click();};
 const list=dialog.locator(".provider-session-list");
 const before=reads;
 await open();assert.equal(await dialog.locator("#provider-manager-room").inputValue(),"");assert.equal(reads,before);
 assert.equal(await dialog.getByRole("button",{name:"Oturumları getir"}).isDisabled(),true);
 await load(a);await list.getByText("Own Codex fixture",{exact:true}).waitFor();
 assert.equal(await list.getByRole("listitem").count(),3);
 assert.doesNotMatch(await dialog.textContent(),/PRIVATE_OTHER_LABEL/);assert.equal(await list.getByRole("button",{name:"Oturumu aç"}).count(),2);
 const after=reads;await dialog.locator("#provider-manager-filter").selectOption("codex");assert.equal(await list.getByRole("listitem").count(),2);assert.equal(reads,after);
 await dialog.locator("#provider-manager-status").selectOption("ready");assert.match(await list.textContent(),/Bu filtrede oturum yok/);
 assert.equal(reads,after);
 await dialog.locator("#provider-manager-status").selectOption("");await page.setViewportSize({width:320,height:700});
 const geometry=await dialog.evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth}));assert.ok(geometry.width<=320&&geometry.scroll<=geometry.client+1);
 if(output)await page.screenshot({path:join(output,"provider-manager-320.png")});
 await page.setViewportSize({width:1280,height:850});if(output)await page.screenshot({path:join(output,"provider-manager-desktop.png")});
 await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
 assert.equal(await page.getByRole("button",{name:"Yönet",exact:true}).evaluate(el=>document.activeElement===el),true);
 console.log("PASS Home direct manager: explicit room load, private labels hidden, filters offline, keyboard return, 320px");
 await page.locator('[data-provider-manager="claude"]').click();await dialog.waitFor();
 assert.equal(await dialog.locator("#provider-manager-filter").inputValue(),"claude");
 await load(b);await list.getByText("Second Claude fixture").waitFor();await dialog.getByRole("button",{name:"Odayı aç",exact:true}).click();
 await dialog.waitFor({state:"detached"});assert.equal(await page.locator("#room").inputValue(),b.roomId);
 assert.equal(await page.locator("#session").inputValue(),"");assert.equal(writes,0);
 console.log("PASS provider card navigates exact room without choosing or starting a session");
 await page.locator("#home").click();await open();await load(a);await list.getByText("Own Codex fixture").waitFor();
 await list.getByRole("listitem").filter({hasText:"Own Codex fixture"}).getByRole("button",{name:"Oturumu aç"}).click();
 await dialog.waitFor({state:"detached"});assert.equal(await page.locator("#room").inputValue(),a.roomId);assert.equal(await page.locator("#session").inputValue(),mine.sessionId);
 assert.equal(store.getAgentSession(mine.sessionId,owner).status,"created");assert.equal(writes,0);
 console.log("PASS exact owned record opened read-only after fresh scope recheck; no provider start");
 await page.locator("#home").click();await open();
 for(const bad of ["bad","hidden","reject"]){
   mode=bad;await load(a);await dialog.getByRole("status").getByText(/doğrulanamadı/).waitFor();
   assert.equal(await list.getByRole("listitem").count(),0);assert.doesNotMatch(await dialog.textContent(),/PRIVATE_OTHER_LABEL|PRIVATE_BOGUS_RESPONSE/);
 }
 mode="delay";await load(a);await dialog.getByRole("button",{name:"Kapat"}).click();await dialog.waitFor({state:"detached"});
 await new Promise(r=>setTimeout(r,700));
 await open();assert.equal(await list.getByRole("listitem").count(),0);
 await load(a);await list.getByText("Own Codex fixture").waitFor();
 mode="reject";await list.getByRole("listitem").filter({hasText:"Own Codex fixture"}).getByRole("button",{name:"Oturumu aç"}).click();
 await dialog.getByRole("status").getByText(/artık doğrulanamadı/).waitFor();
 assert.equal(await page.locator("#home").getAttribute("aria-current"),"page");
 assert.equal(writes,0);assert.deepEqual(errors,[]);
 console.log("PASS malformed/extra-private/denied and late response clear scope; stale selection cannot navigate");
 await dialog.getByRole("button",{name:"Kapat"}).click();await dialog.waitFor({state:"detached"});
 for(let i=0;i<28;i++)store.createAgentSession(b.roomId,owner,"custom",`Custom ${i}`);
 await page.locator("#home").click();await open();await load(b);await list.getByText("Second Claude fixture").waitFor();
 assert.equal(await list.getByRole("listitem").count(),25);const pagedReads=reads;
 await dialog.getByRole("button",{name:"Sonraki",exact:true}).click();assert.equal(await list.getByRole("listitem").count(),4);assert.equal(reads,pagedReads);
 await dialog.locator("#provider-manager-filter").selectOption("__other__");assert.equal(await list.getByRole("listitem").count(),25);
 await dialog.getByRole("button",{name:"Sonraki",exact:true}).click();assert.equal(await list.getByRole("listitem").count(),3);assert.equal(reads,pagedReads);
 assert.equal(writes,0);console.log("PASS bounded 25-row pagination and other-provider local filter, no additional requests");
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r))}
