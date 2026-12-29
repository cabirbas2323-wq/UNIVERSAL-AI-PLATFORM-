/** Real Chromium, compiled local HTTP repository catalog, synthetic records.
 * No GitHub network, account, file/clone, ACP/MCP execution or user profile. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_REPO_UI_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated Chromium fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const owner="repo_ui_owner",viewer="repo_ui_viewer",outsider="repo_ui_outsider";
const w=store.createWorkspace("Synthetic repo UI workspace",owner),room=store.createRoom(w.workspaceId,owner,"Synthetic repository room");
const other=store.createRoom(w.workspaceId,owner,"Different room");
const roleOwner="repo_ui_role_owner",roleEditor="repo_ui_role_editor";
const roleWorkspace=store.createWorkspace("Synthetic role downgrade workspace",roleOwner);
store.addWorkspaceMember(roleWorkspace.workspaceId,roleOwner,roleEditor,WorkspaceRole.EDITOR);
const roleRoom=store.createRoom(roleWorkspace.workspaceId,roleEditor,"Synthetic role downgrade room");
store.addRoomRepository(roleRoom.roomId,roleEditor,{url:"https://github.com/example/role-fixture",kind:"repo"});
store.addWorkspaceMember(w.workspaceId,owner,viewer,WorkspaceRole.VIEWER);store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
store.addRoomRepository(other.roomId,owner,{url:"https://github.com/secret/other-room-fixture",kind:"repo"});
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const origin="http://127.0.0.1:"+server.address().port,base="/api/rooms/"+room.roomId+"/repositories";
const requests=[],errors=[];let browser,drop="",holdRolePath=null,roleReadEntered,releaseRoleRead;
const roleReadArrived=new Promise(resolve=>{roleReadEntered=resolve;});
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.route("**/*",async r=>{
  const q=r.request();if(!q.url().startsWith(origin+"/")){errors.push("external");return r.abort();}
  const path=new URL(q.url()).pathname;requests.push({method:q.method(),path,body:q.postData()});
  if(drop===q.method()&&path.startsWith(base)){
   drop="";const result=await r.fetch();assert.ok(result.ok(),"fixture write actually committed");await result.dispose();return r.abort("failed");
  }
  if(q.method()==="GET"&&holdRolePath===path){
   holdRolePath=null;const response=await r.fetch();roleReadEntered();await new Promise(resolve=>{releaseRoleRead=resolve;});
   try{return await r.fulfill({response});}catch{return;}
  }
  return r.continue();
 });
 const page=await context.newPage();page.on("pageerror",e=>errors.push("page error "+e.message));
 async function connect(actor){
  await page.goto(origin+"/#settings");await page.locator("#settings").click();
  if(await page.locator("#disconnect").isEnabled())await page.locator("#disconnect").click();
  await page.locator("#actor").fill(actor);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();
 }
 const dlg=page.locator("dialog.room-repository-admin"),notice=dlg.getByRole("status"),url=dlg.getByLabel("GitHub depo adresi");
 const add=dlg.getByRole("button",{name:"Bağlantıyı incele"}),approve=dlg.getByRole("button",{name:"Odayla paylaşmayı onayla"});
 const count=method=>requests.filter(q=>q.method===method&&q.path.startsWith(base)).length;
 const waitNotice=async text=>{try{await page.waitForFunction(expected=>document.querySelector("dialog.room-repository-admin [role=status]")?.textContent.includes(expected),text,{timeout:15000});}
 catch(e){console.error("Fixture status:",await notice.textContent().catch(()=>"(closed)"),"room",await page.locator("#room").inputValue());throw e;}};

 const choose=async()=>{
  if(await page.locator("#workspace").inputValue()!==w.workspaceId)await page.locator("#screen").getByRole("button",{name:/Synthetic repo UI workspace/}).click();
  // Explicitly open the desired child rather than relying on DB timestamp
  // ordering when two fixture rooms are created in the same millisecond.
  await page.locator("#screen").getByRole("button",{name:/Synthetic repository room/}).first().click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  await page.waitForFunction(expected=>document.querySelector("#room").value===expected,room.roomId);
  await page.locator("#screen").getByRole("button",{name:"Git / Fork",exact:true}).click();await dlg.waitFor();
 };
 async function newLink(value){
  await url.fill(value);await add.click();await approve.waitFor();await approve.click();
 }
 await connect(owner);await choose();await waitNotice("0 bağlantı kaydı doğrulandı");
 assert.equal(await dlg.locator("a").count(),0);
 await url.fill("https://github.com/example/repo?token=synthetic-fixture");await add.click();
 await waitNotice("biçimindeki temiz GitHub adresi");assert.equal(count("POST"),0);
 await url.fill("https://github.com/Example/Project");await add.click();await dlg.getByRole("button",{name:"Vazgeç"}).click();assert.equal(count("POST"),0);
 await newLink("https://github.com/Example/Project");await waitNotice("Bağlantı eklendi ve yeniden okumayla doğrulandı");
 assert.equal(count("POST"),1);let links=store.listRoomRepositories(room.roomId,owner);
 assert.equal(links[0].url,"https://github.com/example/project");assert.equal(links[0].verified,false);
 assert.equal(await dlg.getByText("https://github.com/secret/other-room-fixture",{exact:true}).count(),0);
 if(output)await page.screenshot({path:join(output,"repo-owner-confirmed.png")});
 console.log("PASS actual owner URL validation/canonicalization, cancel no write, explicit share/readback, no cross-room metadata");
 drop="POST";await newLink("https://github.com/example/lost");
 await waitNotice("İşlem sonucu doğrulanamadı");assert.equal(count("POST"),2);
 assert.equal(store.listRoomRepositories(room.roomId,owner).length,2);assert.ok(await add.isDisabled());
 await dlg.getByRole("button",{name:"Yeniden oku"}).click();await waitNotice("Önceki işlem doğrulanamamıştı");
 assert.equal(count("POST"),2);await dlg.getByText("https://github.com/example/lost",{exact:true}).waitFor();
 console.log("PASS committed lost POST, unknown UI, no automatic replay, explicit authoritative readback");
 const old=links[0];
 const row=()=>dlg.locator(".repository-link-row").filter({hasText:"https://github.com/example/project"});
 await row().getByRole("button",{name:"Bağlantıyı kaldır"}).click();
 store.removeRoomRepository(room.roomId,owner,old.linkId);
 const next=store.addRoomRepository(room.roomId,owner,{url:old.url,kind:old.kind}).link;assert.notEqual(next.linkId,old.linkId);
 await dlg.getByRole("button",{name:"Bağlantıyı kaldırmayı onayla"}).click();await waitNotice("Seçilen kayıt artık yok");
 assert.equal(count("DELETE"),0);assert.ok(store.listRoomRepositories(room.roomId,owner).some(x=>x.linkId===next.linkId));
 drop="DELETE";await row().getByRole("button",{name:"Bağlantıyı kaldır"}).click();await dlg.getByRole("button",{name:"Bağlantıyı kaldırmayı onayla"}).click();
 await waitNotice("İşlem sonucu doğrulanamadı");assert.equal(count("DELETE"),1);
 await dlg.getByRole("button",{name:"Yeniden oku"}).click();await waitNotice("Önceki işlem doğrulanamamıştı");
 assert.ok(!store.listRoomRepositories(room.roomId,owner).some(x=>x.linkId===next.linkId));assert.equal(count("DELETE"),1);
 console.log("PASS exact stale delete cannot remove re-add; committed lost DELETE unknown, no replay; absence verified");
 await dlg.getByRole("button",{name:"Kapat"}).click();await dlg.waitFor({state:"detached"});
 await page.setViewportSize({width:390,height:844});await page.locator("#rooms-page").click();await page.locator("#screen").getByRole("button",{name:"Fork Bağla",exact:true}).click();await dlg.waitFor();
 const shape=await dlg.evaluate(n=>({w:n.getBoundingClientRect().width,scroll:n.scrollWidth,client:n.clientWidth}));
 assert.ok(shape.w<=390&&shape.scroll<=shape.client+1);
 assert.equal(await dlg.getByLabel("Bağlantı türü").inputValue(),"fork");
 if(output)await page.screenshot({path:join(output,"repo-narrow-fork.png")});
 await dlg.getByRole("button",{name:"Kapat"}).click();await page.setViewportSize({width:1280,height:900});
 await connect(viewer);await choose();await waitNotice("1 bağlantı kaydı doğrulandı");
 assert.equal(await dlg.getByText("https://github.com/example/lost",{exact:true}).count(),1);
 assert.ok(!await url.isVisible());assert.equal(await dlg.getByRole("button",{name:"Bağlantıyı kaldır"}).count(),0);
 if(output)await page.screenshot({path:join(output,"repo-viewer.png")});
 store.removeRoomMember(room.roomId,owner,viewer);
 await dlg.getByRole("button",{name:"Yeniden oku"}).click();await waitNotice("yetki değişti ya da doğrulanamadı");
 assert.equal(await dlg.getByText("https://github.com/example/lost",{exact:true}).count(),0);
 assert.ok(!await url.isVisible());
 console.log("PASS viewer read-only and room membership revocation clears list, narrow viewport fits; no external navigation");

 const rolePage=await context.newPage();rolePage.on("pageerror",e=>errors.push("role page error "+e.message));
 await rolePage.goto(origin+"/#settings");await rolePage.locator("#actor").fill(roleEditor);await rolePage.locator("#connect").click();
 await rolePage.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await rolePage.locator("#rooms-page").click();
 await rolePage.locator("#screen").getByRole("button",{name:/Synthetic role downgrade workspace/}).click();
 await rolePage.locator("#screen").getByRole("button",{name:/Synthetic role downgrade room/}).first().click();
 await rolePage.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 const roleDlg=rolePage.locator("dialog.room-repository-admin");
 holdRolePath="/api/rooms/"+roleRoom.roomId+"/repositories";
 await rolePage.locator("#screen").getByRole("button",{name:"Git / Fork",exact:true}).click();await roleDlg.waitFor();await roleReadArrived;
 store.addWorkspaceMember(roleWorkspace.workspaceId,roleOwner,roleEditor,WorkspaceRole.VIEWER);
 releaseRoleRead?.();
 await roleDlg.getByText(/yetki değişti ya da doğrulanamadı/).waitFor();
 assert.equal(await roleDlg.getByText("https://github.com/example/role-fixture",{exact:true}).count(),0,"stale delayed catalog must be cleared after workspace role downgrade");
 assert.equal(await roleDlg.locator("fieldset").isVisible(),false,"stale delayed catalog must disable mutations after workspace role downgrade");
 console.log("PASS delayed repo read is cleared after live workspace editor-to-viewer downgrade");
 await rolePage.close();
 assert.deepEqual(errors,[]);
}finally{if(browser)await browser.close();await acpManager.stopAll();await mcpManager.stopAll();await new Promise(r=>{server.closeAllConnections();server.close(r);});}
