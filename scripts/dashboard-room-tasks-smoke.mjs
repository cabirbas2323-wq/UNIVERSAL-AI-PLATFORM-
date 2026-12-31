/** Real local Chromium manual room checklist: no ACP, external services,
 * user data, or automatic task execution. The backend and every UI write
 * below use the actual in-memory API and explicit fixture identities. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_ROOM_TASK_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))
  throw Error("Explicit isolated local browser fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const actor="manual_task_fixture_owner",viewer="manual_task_fixture_viewer";
const workspace=store.createWorkspace("Manual tasks fixture",actor);
const room=store.createRoom(workspace.workspaceId,actor,"Manual room"),otherRoom=store.createRoom(workspace.workspaceId,actor,"Other manual room");
store.addWorkspaceMember(workspace.workspaceId,actor,viewer,WorkspaceRole.VIEWER);
store.addRoomMember(room.roomId,actor,viewer,RoomRole.VIEWER);
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const origin="http://127.0.0.1:"+server.address().port,path="/api/rooms/"+room.roomId+"/tasks";
let browser,loseCreate=false;
const requests=[],errors=[];
async function api(method,route,body,as=actor){
 const response=await fetch(origin+route,{method,headers:{"content-type":"application/json","x-actor-user-id":as},...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.ok(response.ok,method+" "+response.status);return response.json();
}
try{
 await api("POST","/api/rooms/"+otherRoom.roomId+"/tasks",{title:"Foreign fixture must not appear"});
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const request=route.request(),u=new URL(request.url());
  if(u.origin!==origin){errors.push("External request");return route.abort();}
  requests.push([request.method(),u.pathname]);
  if(loseCreate&&request.method()==="POST"&&u.pathname===path){
   loseCreate=false;const reply=await route.fetch();assert.equal(reply.status(),201);await reply.dispose();return route.abort("failed");
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("Page error"));page.on("dialog",dialog=>dialog.accept());
 const modal=page.locator("dialog.room-tasks-dialog"),field=modal.locator("#room-task-create-title"),
  create=modal.getByRole("button",{name:"Görev oluştur",exact:true}),feedback=modal.locator("#room-task-feedback"),
  hits=(method,target=path)=>requests.filter(([m,p])=>m===method&&p===target).length;
 async function connect(id){
  await page.goto(origin+"/#settings");await page.reload();await page.locator("#actor").fill(id);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Manual room yönetimi",exact:true}).click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 }
 async function open(){
  await page.getByRole("button",{name:"Görevler ve plan",exact:true}).click();await modal.waitFor();
  await feedback.getByText(/Oda görevleri doğrulandı|Önceki yazma sonucu belirsiz/).waitFor();
 }
 await connect(actor);assert.equal(store.listRoomSessions(room.roomId,actor).length,0);
 await open();assert.equal(await create.isDisabled(),true);
 assert.equal(await modal.getByRole("button",{name:"Kapat",exact:true}).evaluate(el=>el===document.activeElement),true,"task dialog keeps focus on an available control during initial read");
 for(const width of [320,768,1440]){
  await page.setViewportSize({width,height:844});
  const shape=await modal.evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth,document:document.documentElement.scrollWidth,inner:innerWidth}));
  assert.ok(shape.width<=width&&shape.scroll<=shape.client+1&&shape.document<=shape.inner+1,"task dialog fits viewport "+width+": "+JSON.stringify(shape));
 }
 await page.setViewportSize({width:1280,height:900});
 assert.equal(await modal.getByRole("searchbox",{name:"Görev ara",exact:true}).isVisible(),true);
 assert.equal(await modal.getByRole("combobox",{name:"Durum",exact:true}).isVisible(),true);
 await field.fill("   ");assert.equal(await create.isDisabled(),true);
 await field.fill("İlk yerel görev");await create.click();await feedback.getByText(/güncel odada doğrulandı/).waitFor();
 const initial=(await api("GET",path)).tasks[0];assert.ok(initial);assert.equal(initial.title,"İlk yerel görev");assert.equal(initial.completed,false);assert.equal(initial.revision,1);
 assert.equal(await modal.getByText("Foreign fixture must not appear").count(),0);
 await modal.getByRole("button",{name:"Tamamla: İlk yerel görev",exact:true}).click();
 await feedback.getByText(/güncel odada doğrulandı/).waitFor();
 let stored=(await api("GET",path)).tasks[0];assert.equal(stored.completed,true);assert.equal(stored.revision,2);
 await modal.getByRole("button",{name:"Düzenle: İlk yerel görev",exact:true}).click();
 await modal.getByRole("textbox",{name:"Görev adını düzenle: İlk yerel görev"}).fill("Düzenlenmiş yerel görev");
 await modal.getByRole("button",{name:"Adı kaydet",exact:true}).click();await feedback.getByText(/güncel odada doğrulandı/).waitFor();
 stored=(await api("GET",path)).tasks[0];assert.equal(stored.title,"Düzenlenmiş yerel görev");assert.equal(stored.revision,3);
 if(output)await page.screenshot({path:join(output,"manual-room-task-completed.png")});
 console.log("PASS real room task list without any AI; create, complete, edit, exact scope and readback");
 await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"});
 await page.locator("#home").click();
 await page.locator(".checklist-overview").getByText("1 / 2 (%50)",{exact:true}).waitFor();
 assert.doesNotMatch(await page.locator(".checklist-overview").textContent(),/Düzenlenmiş yerel görev|Foreign fixture/);
 if(output)await page.screenshot({path:join(output,"manual-checklist-home-count.png")});
 await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Manual room yönetimi",exact:true}).click();
 await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();await open();
 console.log("PASS actual checklist change appears as scoped 1/2 completion on Home; no task title");
 await api("PATCH",path+"/"+stored.taskId,{expectedRevision:3,title:"Başka düzenleyici değişikliği"});
 await modal.getByRole("button",{name:"Düzenle: Düzenlenmiş yerel görev",exact:true}).click();
 await modal.getByRole("textbox",{name:"Görev adını düzenle: Düzenlenmiş yerel görev"}).fill("Eski sürüm");
 await modal.getByRole("button",{name:"Adı kaydet",exact:true}).click();
 await feedback.getByText(/başka bir düzenleyici tarafından değiştirildi.*uygulanmadı/i).waitFor();
 assert.equal((await api("GET",path)).tasks[0].title,"Başka düzenleyici değişikliği");
 await modal.getByRole("button",{name:"Listeyi yenile",exact:true}).click();
 await feedback.getByText("Oda görevleri doğrulandı.",{exact:true}).waitFor();
 assert.equal(await modal.getByRole("button",{name:"Yeni işleme geç",exact:true}).isVisible(),false);
 assert.equal(await api("GET",path).then(result=>result.tasks[0].title),"Başka düzenleyici değişikliği");
 await field.fill("Çakışma sonrası yeni görev");assert.equal(await create.isDisabled(),false);await field.fill("");
 console.log("PASS definite stale-revision rejection is distinguished from uncertain writes; verified refresh unlocks new work without replay");
 await field.fill("Kayıp yanıt görevi");loseCreate=true;await create.click();
 await feedback.getByText(/tekrar gönderilmedi/).waitFor();assert.equal(hits("POST"),2);
 assert.equal((await api("GET",path)).tasks.length,2);
 await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"});
 await open();assert.ok(await create.isDisabled());assert.equal(hits("POST"),2);
 await modal.getByRole("button",{name:"Yeni işleme geç",exact:true}).click();
 assert.equal(hits("POST"),2);
 if(output)await page.screenshot({path:join(output,"manual-room-task-list.png")});
 await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"});
 // Bounded list navigation: searching/filtering never emits a write.
 for(let i=0;i<14;i++)await api("POST",path,{title:"Fixture görev "+String(i).padStart(2,"0")});
 await open();
 assert.equal(await modal.locator(".room-task-row").count(),12);
 await modal.getByRole("button",{name:"Sonraki görevler",exact:true}).click();
 assert.equal(await modal.locator(".room-task-row").count(),4);
 const search=modal.locator("#room-task-search"),filter=modal.locator("#room-task-filter");
 await search.fill("Fixture görev 13");
 assert.equal(await modal.locator(".room-task-row").count(),1);
 assert.equal(await modal.getByText("Fixture görev 13",{exact:true}).count(),1);
 await filter.selectOption("completed");assert.equal(await modal.locator(".room-task-row").count(),0);
 await search.fill("");assert.equal(await modal.locator(".room-task-row").count(),1);
 assert.equal(hits("POST"),2);
 await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"});
 console.log("PASS local search, status filter, 12-row paging and no extra mutation");
 await connect(viewer);
 await page.locator("#home").click();
 await page.locator(".checklist-overview").getByText("1 / 16 (%6)",{exact:true}).waitFor();
 await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Manual room yönetimi",exact:true}).click();
 await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();await open();
 assert.equal(await modal.locator("form").isVisible(),false);assert.equal(await modal.getByRole("button",{name:/Tamamla:|Yeniden aç:/}).count(),0);
 assert.equal(await modal.getByText("Başka düzenleyici değişikliği",{exact:true}).count(),1);
 assert.equal(await modal.getByText("Foreign fixture must not appear").count(),0);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 assert.equal(requests.filter(([m,p])=>m==="POST"&&p.includes("/acp/")).length,0);
 assert.deepEqual(errors,[]);await context.close();
 console.log("PASS lost create not replayed across modal reopen; viewer read-only, mobile and no provider/external request");
}finally{
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
 server.closeAllConnections();await new Promise(r=>server.close(r));
}
