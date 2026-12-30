/** Real local Chromium with disposable in-memory identities. No provider
 * process, account, external request or live service is used. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_AGENT_LABEL_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const actor="rename_fixture_owner",viewer="rename_fixture_viewer",editor="rename_fixture_editor";
const workspace=store.createWorkspace("Rename fixture",actor),room=store.createRoom(workspace.workspaceId,actor,"Rename room");
for(const [id,w,r] of [[viewer,WorkspaceRole.VIEWER,RoomRole.VIEWER],[editor,WorkspaceRole.EDITOR,RoomRole.EDITOR]]){
 store.addWorkspaceMember(workspace.workspaceId,actor,id,w);store.addRoomMember(room.roomId,actor,id,r);
}
const original=store.createAgentSession(room.roomId,actor,"codex","Original local agent");
const other=store.createAgentSession(room.roomId,editor,"claude","Other agent");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const origin="http://127.0.0.1:"+server.address().port,endpoint="/api/rooms/"+room.roomId+"/sessions/"+original.sessionId+"/label";
const requests=[],errors=[];let browser,drop=false;
async function api(method,path,body){
 const response=await fetch(origin+path,{method,headers:{"content-type":"application/json","x-actor-user-id":actor},...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal(response.status,200);return response.json();
}
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin){errors.push("external request");return route.abort();}
  requests.push([request.method(),url.pathname]);
  if(drop&&request.method()==="PATCH"&&url.pathname===endpoint){
   drop=false;const response=await route.fetch();assert.equal(response.status(),200);await response.dispose();return route.abort("failed");
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 const modal=page.locator("dialog.agent-label-dialog"),field=modal.locator("#agent-label-new"),save=modal.getByRole("button",{name:"Etiketi kaydet",exact:true}),feedback=modal.locator("#agent-label-status"),count=()=>requests.filter(([m,p])=>m==="PATCH"&&p===endpoint).length;
 async function connect(id){
  await page.goto(origin+"/#settings");await page.reload();await page.locator("#actor").fill(id);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Rename room yönetimi",exact:true}).click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 }
 const button=()=>page.getByRole("button",{name:"AI etiketini düzenle",exact:true}).filter({visible:true});
 async function open(){await button().click();await modal.waitFor();await feedback.getByText(/Güncel kayıt doğrulandı|Güncel etiket okundu|sonucu hâlâ belirsiz/).waitFor();}
 async function close(){await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"});}
 await connect(actor);
 await page.getByRole("button",{name:/Original local agent/}).click();
 await open();assert.equal(await field.inputValue(),"Original local agent");assert.ok(await save.isDisabled());
 await field.fill("   ");assert.ok(await save.isDisabled());await field.fill("Renamed local agent");await save.click();
 await feedback.getByText(/kaydedildi ve güncel kayıt doğrulandı/).waitFor();assert.equal(count(),1);
 assert.equal((await api("GET",endpoint)).label,"Renamed local agent");
 assert.equal(store.listRoomSessions(room.roomId,actor).find(s=>s.sessionId===original.sessionId).status,"created");
 if(output)await page.screenshot({path:join(output,"agent-label-verified.png")});
 await close();assert.ok(await page.getByRole("button",{name:/Renamed local agent/}).isVisible());
 console.log("PASS actual browser rename and exact readback; no provider lifecycle change");
 // Concurrent external local edit cannot be overwritten by a stale form.
 await open();const before=await api("GET",endpoint);
 await api("PATCH",endpoint,{expectedLabel:before.label,expectedUpdatedAt:before.updatedAt,label:"Concurrent fixture update"});
 await field.fill("Stale update");await save.click();await feedback.getByText(/tekrar gönderilmedi/).waitFor();
 assert.equal(count(),2);assert.equal((await api("GET",endpoint)).label,"Concurrent fixture update");
 await modal.locator("#agent-label-refresh").click();await feedback.getByText(/Güncel etiket okundu/).waitFor();
 assert.equal(await field.inputValue(),"Concurrent fixture update");assert.ok(await save.isDisabled());
 await field.fill("Lost receipt fixture");drop=true;await save.click();await feedback.getByText(/tekrar gönderilmedi/).waitFor();
 assert.equal(count(),3);assert.equal((await api("GET",endpoint)).label,"Lost receipt fixture");assert.ok(await save.isDisabled());
 await close();await open();assert.equal(await field.inputValue(),"Lost receipt fixture");assert.equal(count(),3);await close();
 console.log("PASS concurrent edit and lost committed response; explicit readback, no retransmission");
 await page.getByRole("button",{name:/Other agent/}).click();assert.ok(await button().isDisabled());
 assert.equal(store.listRoomSessions(room.roomId,actor).find(s=>s.sessionId===other.sessionId).label,"Other agent");
 await connect(viewer);assert.ok(await button().isDisabled());
 assert.deepEqual(errors,[]);assert.equal(count(),3);
 assert.equal(requests.filter(([m,p])=>m==="POST"&&/\/start$/.test(p)).length,0);
 console.log("PASS other-owner and viewer controls disabled; no process starts or external requests");
 await context.close();
}finally{
 if(browser)await browser.close();await acpManager.stopAll();await mcpManager.stopAll();
 await new Promise(r=>{server.closeAllConnections();server.close(r);});
}
