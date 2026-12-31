/** Real Chromium, compiled local HTTP reference catalog, synthetic records.
 * No external navigation, account, file/clone, ACP/MCP execution or user profile. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_REFERENCE_UI_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated Chromium fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const owner="reference_ui_owner",viewer="reference_ui_viewer",outsider="reference_ui_outsider";
const w=store.createWorkspace("Synthetic reference UI workspace",owner),room=store.createRoom(w.workspaceId,owner,"Synthetic reference room");
const other=store.createRoom(w.workspaceId,owner,"Different room");
const roleOwner="reference_ui_role_owner",roleEditor="reference_ui_role_editor";
const roleWorkspace=store.createWorkspace("Synthetic role downgrade workspace",roleOwner);
store.addWorkspaceMember(roleWorkspace.workspaceId,roleOwner,roleEditor,WorkspaceRole.EDITOR);
const roleRoom=store.createRoom(roleWorkspace.workspaceId,roleEditor,"Synthetic role downgrade room");
store.addRoomReference(roleRoom.roomId,roleEditor,{url:"https://docs.example.com/role-fixture",title:"Role fixture"});
store.addWorkspaceMember(w.workspaceId,owner,viewer,WorkspaceRole.VIEWER);store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
store.addRoomReference(other.roomId,owner,{url:"https://docs.example.com/other-room-fixture",title:"Hidden fixture"});
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const origin="http://127.0.0.1:"+server.address().port,base="/api/rooms/"+room.roomId+"/references";
const requests=[],errors=[];let browser,drop="",failRead=false,holdRolePath=null,roleReadEntered,releaseRoleRead;
const roleReadArrived=new Promise(resolve=>{roleReadEntered=resolve;});
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.grantPermissions(["clipboard-read","clipboard-write"],{origin});
 await context.route("**/*",async r=>{
  const q=r.request();if(!q.url().startsWith(origin+"/")){errors.push("external");return r.abort();}
  const path=new URL(q.url()).pathname;requests.push({method:q.method(),path});
  if(path.includes("/references"))assert.equal(q.headers()["x-uap-expected-actor"],q.headers()["x-actor-user-id"]);
  if(drop===q.method()&&path.startsWith(base)){
   drop="";const result=await r.fetch();assert.ok(result.ok(),"fixture write actually committed");await result.dispose();return r.abort("failed");
  }
  if(failRead&&q.method()==="GET"&&path===base){failRead=false;return r.fulfill({status:503,contentType:"application/json",body:'{"error":"fixture"}'});}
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
 const dlg=page.locator("dialog.room-reference-admin"),notice=dlg.getByRole("status"),url=dlg.getByLabel("HTTPS kaynak adresi"),title=dlg.getByLabel("Kaynak başlığı");
 const add=dlg.getByRole("button",{name:"Bağlantıyı incele"}),approve=dlg.getByRole("button",{name:"Odayla paylaşmayı onayla"});
 const count=method=>requests.filter(q=>q.method===method&&q.path.startsWith(base)).length;
 const waitNotice=async text=>{try{await page.waitForFunction(expected=>document.querySelector("dialog.room-reference-admin [role=status]")?.textContent.includes(expected),text,{timeout:15000});}
 catch(e){console.error("Fixture status:",await notice.textContent().catch(()=>"(closed)"),"room",await page.locator("#room").inputValue());throw e;}};

 const choose=async(allResourceBranches=false)=>{
  if(await page.locator("#workspace").inputValue()!==w.workspaceId)await page.locator("#screen").getByRole("button",{name:/Synthetic reference UI workspace/}).click();
  // Explicitly open the desired child rather than relying on DB timestamp
  // ordering when two fixture rooms are created in the same millisecond.
  await page.locator("#screen").getByRole("button",{name:/Synthetic reference room/}).first().click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  await page.waitForFunction(expected=>document.querySelector("#room").value===expected,room.roomId);
  const openHub=()=>page.locator("#screen").getByRole("button",{name:"Kaynaklar",exact:true}).click();
  await openHub();const hub=page.locator("dialog.room-resources-hub");await hub.waitFor();
  assert.equal(await hub.getByRole("button",{name:"Repo / Fork",exact:true}).count(),1);
  assert.equal(await hub.getByRole("button",{name:"Yerel dosya önizleme",exact:true}).count(),1);
  if(allResourceBranches){
    if(output){await (await import("node:fs/promises")).mkdir(output,{recursive:true});await page.screenshot({path:join(output,"resources-hub.png")});}
    await hub.getByRole("button",{name:"Repo / Fork",exact:true}).click();
    const repo=page.locator("dialog.room-repository-admin:not(.room-reference-admin)");
    await repo.getByRole("status").getByText("0 bağlantı kaydı doğrulandı.",{exact:true}).waitFor();
    assert.equal(await hub.count(),0);await repo.getByRole("button",{name:"Kapat",exact:true}).click();
    await openHub();await hub.getByRole("button",{name:"Yerel dosya önizleme",exact:true}).click();
    const file=page.locator("dialog.local-file-preview-dialog");await file.waitFor();
    assert.equal(await hub.count(),0);assert.match(await file.textContent(),/yalnız bu tarayıcı sekmesinde/);
    await file.getByRole("button",{name:"Kapat",exact:true}).click();await openHub();
    assert.equal(count("POST"),0);assert.equal(count("DELETE"),0);
    console.log("PASS actual compact resource hub opens repo, local preview, reference separately; no mutation");
  }
  await hub.getByRole("button",{name:"Kaynak bağlantıları",exact:true}).click();await dlg.waitFor();assert.equal(await hub.count(),0);
 };
 async function newLink(value,name="API güvenli kaynak"){
  await title.fill(name);await url.fill(value);await add.click();await approve.waitFor();await approve.click();
 }
 await connect(owner);await choose(true);await waitNotice("0 bağlantı kaydı doğrulandı");
 assert.equal(await dlg.getByRole("button",{name:"Kapat",exact:true}).evaluate(el=>el===document.activeElement),true,"dialog begins on close control");
 for(const width of [320,768,1440]){
  await page.setViewportSize({width,height:844});
  const shape=await dlg.evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth,document:document.documentElement.scrollWidth,inner:innerWidth}));
  assert.ok(shape.width<=width&&shape.scroll<=shape.client+1&&shape.document<=shape.inner+1,"reference dialog fits viewport "+width+": "+JSON.stringify(shape));
 }
 await page.setViewportSize({width:1280,height:900});
 const search=dlg.getByRole("searchbox",{name:"Kaynak bağlantılarında ara",exact:true});
 await search.waitFor({state:"visible"});assert.equal(await search.isEnabled(),true);
 assert.equal(await dlg.locator("a").count(),0);
 await title.fill("Safe public fixture");
 for(const invalid of ["https://docs.example.com/X?token=synthetic-fixture","https://localhost/","https://127.0.0.1/X","https://x.nip.io/","https://docs.example.com/../X","https://docs.example.com/%2f"]){
   await url.fill(invalid);await add.click();await waitNotice("Temiz HTTPS adresi");assert.equal(count("POST"),0);
 }
 await url.fill("https://DOCS.example.com/Guide/Project");await add.click();await dlg.getByRole("button",{name:"Vazgeç"}).click();assert.equal(count("POST"),0);
 await newLink("https://DOCS.example.com/Guide/Project");await waitNotice("Bağlantı eklendi ve yeniden okumayla doğrulandı");
 assert.equal(count("POST"),1);let links=store.listRoomReferences(room.roomId,owner);
 assert.equal(links[0].url,"https://docs.example.com/Guide/Project");assert.equal(links[0].title,"API güvenli kaynak");assert.equal(links[0].verified,false);
 assert.equal(await dlg.locator("a").count(),0);
 assert.equal(await dlg.getByText("https://docs.example.com/other-room-fixture",{exact:true}).count(),0);
 await dlg.getByRole("button",{name:"Adresi kopyala",exact:true}).click();await waitNotice("Adres panoya kopyalandı");
 assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),"https://docs.example.com/Guide/Project");
 if(output)await (await import("node:fs/promises")).mkdir(output,{recursive:true});
 const colors=await dlg.locator("section").first().evaluate(n=>({bg:getComputedStyle(n).backgroundColor,color:getComputedStyle(n).color}));
 assert.notEqual(colors.bg,"rgb(255, 255, 255)","dark room reference list inherits room palette");
 if(output)await page.screenshot({path:join(output,"reference-owner-confirmed.png")});
 console.log("PASS actual owner URL validation/canonicalization, cancel no write, explicit share/readback, no cross-room metadata");
 drop="POST";await newLink("https://docs.example.com/lost");
 await waitNotice("İşlem sonucu doğrulanamadı");assert.equal(count("POST"),2);
 assert.equal(store.listRoomReferences(room.roomId,owner).length,2);assert.ok(await add.isDisabled());
 await dlg.getByRole("button",{name:"Yeniden oku"}).click();await waitNotice("Önceki işlem doğrulanamamıştı");
 assert.equal(count("POST"),2);await dlg.getByText("https://docs.example.com/lost",{exact:true}).waitFor();
 console.log("PASS committed lost POST, unknown UI, no automatic replay, explicit authoritative readback");
 const old=links[0];
 const row=()=>dlg.locator(".repository-link-row").filter({hasText:"https://docs.example.com/Guide/Project"});
 await row().getByRole("button",{name:"Bağlantıyı kaldır"}).click();
 store.removeRoomReference(room.roomId,owner,old.linkId);
 const next=store.addRoomReference(room.roomId,owner,{url:old.url,title:old.title}).link;assert.notEqual(next.linkId,old.linkId);
 await dlg.getByRole("button",{name:"Bağlantıyı kaldırmayı onayla"}).click();await waitNotice("Seçilen kayıt artık yok");
 assert.equal(count("DELETE"),0);assert.ok(store.listRoomReferences(room.roomId,owner).some(x=>x.linkId===next.linkId));
 drop="DELETE";await row().getByRole("button",{name:"Bağlantıyı kaldır"}).click();await dlg.getByRole("button",{name:"Bağlantıyı kaldırmayı onayla"}).click();
 await waitNotice("İşlem sonucu doğrulanamadı");assert.equal(count("DELETE"),1);
 await dlg.getByRole("button",{name:"Yeniden oku"}).click();await waitNotice("Önceki işlem doğrulanamamıştı");
 assert.ok(!store.listRoomReferences(room.roomId,owner).some(x=>x.linkId===next.linkId));assert.equal(count("DELETE"),1);
 console.log("PASS exact stale delete cannot remove re-add; committed lost DELETE unknown, no replay; absence verified");
 for(let i=0;i<22;i++)store.addRoomReference(room.roomId,owner,{url:"https://docs.example.com/reference-"+String(i).padStart(2,"0"),title:"Reference fixture "+String(i).padStart(2,"0")});
 await dlg.getByRole("button",{name:"Yeniden oku",exact:true}).click();
 await page.waitForFunction(()=>{const n=document.querySelector(".room-reference-admin .resource-catalog-controls > p");return Boolean(n?.getClientRects().length&&n.textContent.includes("23 kayıt")&&document.querySelectorAll(".repository-link-row").length===10);});
 await search.fill("Reference fixture 21");assert.equal(await dlg.locator(".repository-link-row").count(),1);
 assert.match(await dlg.locator(".repository-link-row").innerText(),/reference-21/);
 await search.fill("no-such-local-reference");assert.equal(await dlg.locator(".repository-link-row").count(),0);
 assert.match(await dlg.locator("section[aria-label='Odadaki kaynak bağlantıları']").innerText(),/Bu aramada eşleşen kayıt yok/);
 await search.fill("");assert.equal(await dlg.locator(".repository-link-row").count(),10);
 await dlg.getByRole("button",{name:"Sonraki kayıtlar",exact:true}).click();assert.equal(await dlg.locator(".repository-link-row").count(),10);
 await dlg.getByRole("button",{name:"Sonraki kayıtlar",exact:true}).click();assert.equal(await dlg.locator(".repository-link-row").count(),3);
 await dlg.getByRole("button",{name:"Önceki kayıtlar",exact:true}).click();assert.equal(await dlg.locator(".repository-link-row").count(),10);
 assert.equal(count("POST"),2,"local search and paging never write");
 console.log("PASS accessible local reference search, no-match state and 10-row paging; no API writes");
 failRead=true;await dlg.getByRole("button",{name:"Yeniden oku",exact:true}).click();await waitNotice("Bağlantılar doğrulanamadı");
 assert.equal(await dlg.locator(".repository-link-row").count(),0);assert.equal(await dlg.getByText("https://docs.example.com/reference-21",{exact:true}).count(),0);
 assert.equal(await search.isVisible(),false,"failed catalog read hides stale filters and rows");
 await dlg.getByRole("button",{name:"Yeniden oku",exact:true}).click();
 await page.waitForFunction(()=>{const n=document.querySelector(".room-reference-admin .resource-catalog-controls > p");return Boolean(n?.getClientRects().length&&n.textContent.includes("23 kayıt"));});
 assert.equal(await dlg.locator(".repository-link-row").count(),10);
 console.log("PASS failed catalog read clears old rows and filters; explicit successful reload restores current list");
 await dlg.getByRole("button",{name:"Kapat"}).click();await dlg.waitFor({state:"detached"});
 await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("light");
 await page.setViewportSize({width:390,height:844});await page.locator("#rooms-page").click();await page.locator("#screen").getByRole("button",{name:"Kaynak bağlantısı",exact:true}).click();await dlg.waitFor();
 await waitNotice("23 bağlantı kaydı doğrulandı");assert.ok(await dlg.getByRole("button",{name:"Adresi kopyala",exact:true}).first().isEnabled());
 const shape=await dlg.evaluate(n=>({w:n.getBoundingClientRect().width,scroll:n.scrollWidth,client:n.clientWidth}));
 assert.ok(shape.w<=390&&shape.scroll<=shape.client+1);
 assert.ok(await dlg.getByLabel("Kaynak başlığı").isVisible());
 if(output)await page.screenshot({path:join(output,"reference-narrow.png")});
 await dlg.getByRole("button",{name:"Kapat"}).click();await page.setViewportSize({width:1280,height:900});
 await connect(viewer);await choose();await waitNotice("23 bağlantı kaydı doğrulandı");
 await dlg.getByRole("searchbox",{name:"Kaynak bağlantılarında ara",exact:true}).fill("lost");
 assert.equal(await dlg.getByText("https://docs.example.com/lost",{exact:true}).count(),1);
 assert.ok(!await url.isVisible());assert.equal(await dlg.getByRole("button",{name:"Bağlantıyı kaldır"}).count(),0);
 assert.ok(await dlg.getByRole("button",{name:"Adresi kopyala",exact:true}).isEnabled());
 if(output)await page.screenshot({path:join(output,"reference-viewer.png")});
 store.removeRoomMember(room.roomId,owner,viewer);
 await dlg.getByRole("button",{name:"Yeniden oku"}).click();await waitNotice("yetki değişti ya da doğrulanamadı");
 assert.equal(await dlg.getByText("https://docs.example.com/lost",{exact:true}).count(),0);
 assert.ok(!await url.isVisible());
 console.log("PASS viewer read-only and room membership revocation clears list, narrow viewport fits; no external navigation");

 const rolePage=await context.newPage();rolePage.on("pageerror",e=>errors.push("role page error "+e.message));
 await rolePage.goto(origin+"/#settings");await rolePage.locator("#actor").fill(roleEditor);await rolePage.locator("#connect").click();
 await rolePage.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await rolePage.locator("#rooms-page").click();
 await rolePage.locator("#screen").getByRole("button",{name:/Synthetic role downgrade workspace/}).click();
 await rolePage.locator("#screen").getByRole("button",{name:/Synthetic role downgrade room/}).first().click();
 await rolePage.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 const roleDlg=rolePage.locator("dialog.room-reference-admin");
 holdRolePath="/api/rooms/"+roleRoom.roomId+"/references";
 await rolePage.locator('summary[aria-label="Oda işlemleri"]').click();
 await rolePage.locator('details.menu[open] .popup').getByRole("button",{name:"Kaynak bağlantıları",exact:true}).click();await roleDlg.waitFor();await roleReadArrived;
 store.addWorkspaceMember(roleWorkspace.workspaceId,roleOwner,roleEditor,WorkspaceRole.VIEWER);
 releaseRoleRead?.();
 await roleDlg.getByText(/yetki değişti ya da doğrulanamadı/).waitFor();
 assert.equal(await roleDlg.getByText("https://docs.example.com/role-fixture",{exact:true}).count(),0,"stale delayed catalog must be cleared after workspace role downgrade");
 assert.equal(await roleDlg.locator("fieldset").isVisible(),false,"stale delayed catalog must disable mutations after workspace role downgrade");
 console.log("PASS delayed reference read is cleared after live workspace editor-to-viewer downgrade");
 await rolePage.close();
 assert.deepEqual(errors,[]);
}finally{if(browser)await browser.close();await acpManager.stopAll();await mcpManager.stopAll();await new Promise(r=>{server.closeAllConnections();server.close(r);});}
