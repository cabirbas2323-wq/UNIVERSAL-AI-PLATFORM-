/** Actual local Chromium room-note UI, isolated synthetic identities.
 * No real accounts, provider process, external network or shared note. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_ROOM_NOTE_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const owner="room_note_fixture_owner",editor="room_note_fixture_editor",viewer="room_note_fixture_viewer";
const workspace=store.createWorkspace("Notes fixture",owner),room=store.createRoom(workspace.workspaceId,owner,"Notes room");
const second=store.createRoom(workspace.workspaceId,owner,"Another room");
for(const [id,w,r] of [[editor,WorkspaceRole.EDITOR,RoomRole.EDITOR],[viewer,WorkspaceRole.VIEWER,RoomRole.VIEWER]]){
 store.addWorkspaceMember(workspace.workspaceId,owner,id,w);store.addRoomMember(room.roomId,owner,id,r);
}
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const origin="http://127.0.0.1:"+server.address().port,endpoint="/api/rooms/"+room.roomId+"/note";
let browser,drop=false;const requests=[],errors=[];
async function api(method,path,body,actor=owner){
 const response=await fetch(origin+path,{method,headers:{"content-type":"application/json","x-actor-user-id":actor},...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal(response.status,200);return response.json();
}
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!==origin){errors.push("external request");return route.abort();}
  requests.push([request.method(),url.pathname]);
  if(url.pathname===endpoint&&(request.method()==="GET"||request.method()==="PATCH")){const h=await request.allHeaders();assert.equal(h["x-uap-expected-actor"],h["x-actor-user-id"]);}
  if(drop&&request.method()==="PATCH"&&url.pathname===endpoint){drop=false;const response=await route.fetch();assert.equal(response.status(),200);await response.dispose();return route.abort("failed");}
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 const modal=page.locator("dialog.private-room-note-dialog"),field=modal.locator("#private-room-note-text"),save=modal.getByRole("button",{name:"Özel notu kaydet",exact:true}),feedback=modal.locator("#private-room-note-status"),read=modal.getByRole("button",{name:"Güncel notu oku",exact:true});
 const count=method=>requests.filter(([m,p])=>m===method&&p===endpoint).length;
 async function connect(actor){
  await page.goto(origin+"/#settings");await page.reload();await page.locator("#actor").fill(actor);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Notes room yönetimi",exact:true}).click();await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 }
 async function open(){await page.getByRole("button",{name:"Özel oda notunu aç",exact:true}).click();await modal.waitFor();await feedback.getByText(/Güncel özel not doğrulandı|Güncel not okundu|Kendi özel notunuz okunabilir|Önceki kayıt sonucu belirsiz/).waitFor();}
 async function close(){await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"});}
 await connect(owner);assert.equal(count("GET"),0);assert.equal(count("PATCH"),0);
 await open();assert.equal(await field.inputValue(),"");assert.ok(await save.isDisabled());
 const human="Özel sentetik not\n  ikinci satır\t ";
 await field.fill(human);await save.click();await feedback.getByText(/kaydedildi ve güncel kayıt doğrulandı/).waitFor();
 assert.equal(count("PATCH"),1);let ownerNote=await api("GET",endpoint);assert.equal(ownerNote.text,human);assert.equal(ownerNote.revision,1);
 assert.equal((await api("GET","/api/rooms/"+second.roomId+"/note")).text,"");
 if(output)await page.screenshot({path:join(output,"private-room-note-verified.png")});
 await field.fill("Unsaved draft fixture");await close();assert.equal(count("PATCH"),1);
 await open();assert.equal(await field.inputValue(),human);
 await modal.getByRole("button",{name:"Geçici taslağı getir",exact:true}).click();
 assert.equal(await field.inputValue(),"Unsaved draft fixture");assert.equal(count("PATCH"),1);
 console.log("PASS actual browser explicit private note read/save, exact line breaks, room separation, unsaved draft stays local and requires explicit restore");
 // External local edit while same form open is not overwritten.
 await api("PATCH",endpoint,{expectedRevision:ownerNote.revision,text:"Concurrent private note fixture"});
 await save.click();await feedback.getByText(/tekrar gönderilmedi/).waitFor();assert.equal(count("PATCH"),2);
 assert.equal((await api("GET",endpoint)).text,"Concurrent private note fixture");
 await read.click();await feedback.getByText(/Güncel not okundu/).waitFor();
 await field.fill("Lost receipt private fixture");drop=true;await save.click();await feedback.getByText(/tekrar gönderilmedi/).waitFor();
 assert.equal(count("PATCH"),3);assert.equal((await api("GET",endpoint)).text,"Lost receipt private fixture");
 await close();await open();assert.equal(await field.inputValue(),"Lost receipt private fixture");assert.equal(count("PATCH"),3);await close();
 console.log("PASS optimistic conflict and committed lost response; explicit readback, no replay");
 await connect(editor);await open();assert.equal(await field.inputValue(),"");
 await field.fill("Editor own private fixture");await save.click();await feedback.getByText(/kaydedildi ve güncel kayıt doğrulandı/).waitFor();
 assert.equal((await api("GET",endpoint,undefined,editor)).text,"Editor own private fixture");
 assert.equal((await api("GET",endpoint)).text,"Lost receipt private fixture");
 // Revocation while modal open must clear displayed body and disable writes
 // on the next explicit authorized-read check.
 store.removeRoomMember(room.roomId,owner,editor);
 await read.click();await feedback.getByText(/erişim değişti/).waitFor();
 assert.equal(await field.inputValue(),"");assert.ok(await field.isDisabled());assert.ok(await save.isDisabled());await close();
 store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
 await connect(editor);await open();assert.equal(await field.inputValue(),"Editor own private fixture");await close();
 await connect(viewer);await open();assert.equal(await field.inputValue(),"");assert.ok(await field.isDisabled());assert.ok(await save.isDisabled());
 assert.equal(count("PATCH"),4);assert.doesNotMatch(await modal.textContent(),/Lost receipt private fixture|Editor own private fixture/);
 assert.deepEqual(errors,[]);await close();await context.close();
 console.log("PASS actor privacy: editor only own note; room owner sees only own, viewer read-only, revoked body cleared and same actor rejoin recovers own note; no external requests or provider start");
}finally{
 if(browser)await browser.close();await acpManager.stopAll();await mcpManager.stopAll();
 await new Promise(r=>{server.closeAllConnections();server.close(r);});
}
