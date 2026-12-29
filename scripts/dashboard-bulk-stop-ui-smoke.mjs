/** Actual compiled UAP dashboard + Chromium + synthetic room/session records.
 * Only pending bulk stop endpoint is modeled; this does NOT test its backend. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {mkdirSync} from "node:fs";
import {pathToFileURL} from "node:url";
const mp=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mp||!executablePath||!isAbsolute(mp)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")
 throw Error("Trusted isolated loopback browser paths required.");
const {chromium}=await import(pathToFileURL(mp).href);
const captures=process.env.UAP_BULK_UI_CAPTURE_DIR;
if(captures){assert.ok(isAbsolute(captures));mkdirSync(captures,{recursive:true});}
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {RoomRole,WorkspaceRole,SessionStatus}=await import("../dist/platform/models.js");
const actor="bulk_ui_owner",member="bulk_ui_member";
const ws=store.createWorkspace("Bulk fixture workspace",actor);
const room=store.createRoom(ws.workspaceId,actor,"Bulk fixture room");
const other=store.createRoom(ws.workspaceId,actor,"Other fixture room"),many=store.createRoom(ws.workspaceId,actor,"Many fixture room");
store.addWorkspaceMember(ws.workspaceId,actor,member,WorkspaceRole.EDITOR);
store.addRoomMember(room.roomId,actor,member,RoomRole.EDITOR);
const config=(roomId,owner,label,id,status=SessionStatus.CREATED)=>{
 let row=store.createAgentSession(roomId,owner,"codex",label,{sessionId:id});
 if(status===SessionStatus.READY){store.updateAgentSessionStatus(id,owner,SessionStatus.CONNECTING);row=store.updateAgentSessionStatus(id,owner,status);}
 if(status===SessionStatus.STOPPED)row=store.updateAgentSessionStatus(id,owner,status);
 return row;
};
const own=config(room.roomId,actor,"Own ready","bulk-own-ready",SessionStatus.READY),
 stopped=config(room.roomId,actor,"Own stopped","bulk-own-stopped",SessionStatus.STOPPED),
 another=config(room.roomId,member,"PRIVATE_OTHER_OWNER_LABEL","bulk-other-label",SessionStatus.READY),
 anotherRoom=config(other.roomId,actor,"PRIVATE_OTHER_ROOM_LABEL","bulk-other-room",SessionStatus.READY);
const spare=config(room.roomId,actor,"Own spare","bulk-own-spare",SessionStatus.READY);
for(let i=1;i<=51;i++)config(many.roomId,actor,"Many "+String(i).padStart(2,"0"),"bulk-many-"+String(i).padStart(2,"0"));
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
const summary=roomId=>"/api/rooms/"+roomId+"/session-summaries";
const stopPath=roomId=>"/api/rooms/"+roomId+"/acp/stop-selected";
const posts=[],unexpected=[],errors=[];
let browser,behavior="success",injectForeign=false,holdSummary=false,entered,release;
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
const pause=(ms=120)=>new Promise(r=>setTimeout(r,ms));
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
 const ctx=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await ctx.route("**/*",async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin){unexpected.push("external request");return route.abort();}
  if(req.method()==="GET"&&url.pathname===summary(room.roomId)){
   if(injectForeign){injectForeign=false;const response=await route.fetch();const body=await response.json();
    body.sessions.push({sessionId:anotherRoom.sessionId,roomId:other.roomId,provider:"codex",status:"ready",ownedBySelf:true,label:"PRIVATE_FOREIGN_PAYLOAD"});
    return route.fulfill({response,json:body});}
   if(holdSummary){holdSummary=false;const response=await route.fetch();entered.resolve();await release.promise;
    try{return await route.fulfill({response});}catch{return;}}
  }
  if(req.method()==="POST"&&/\/acp\/stop-selected$/.test(url.pathname)){
   const body=req.postDataJSON(),target=url.pathname===stopPath(room.roomId)?room.roomId:url.pathname===stopPath(many.roomId)?many.roomId:null;
   const requestedActor=req.headers()["x-actor-user-id"];posts.push({body,roomId:target,requestActor:requestedActor});
   assert.ok(target);assert.deepEqual(Object.keys(body).sort(),["confirm","permission","sessionIds"]);
   assert.equal(body.permission,"stop-selected-sessions");assert.equal(body.confirm,true);
   assert.ok(body.sessionIds.length>=1&&body.sessionIds.length<=50);assert.equal(new Set(body.sessionIds).size,body.sessionIds.length);
   const results=body.sessionIds.map(id=>{
    const current=store.getSessionInternal(id);assert.equal(current.roomId,target);
    // Deliberate synthetic store mutation only; do not invoke ACP/provider.
    if(behavior==="denied")return {sessionId:id,outcome:"denied"};
    if(behavior==="unverified"&&id===another.sessionId)return {sessionId:id,outcome:"unverified"};
    if(current.status===SessionStatus.STOPPED)return {sessionId:id,outcome:"already_stopped"};
    store.updateAgentSessionStatus(id,current.ownerUserId,SessionStatus.STOPPED);return {sessionId:id,outcome:"stopped"};
   });
   if(behavior==="lost")return route.abort("connectionreset");
   if(behavior==="wrong")return route.fulfill({json:{roomId:other.roomId,results}});
   if(behavior==="malformed")return route.fulfill({json:{roomId:target,results:results.map(r=>({...r,outcome:"PRIVATE_RAW_OUTCOME"}))}});
   if(behavior==="held-post"){entered.resolve();await release.promise;try{return await route.fulfill({json:{roomId:target,results}});}catch{return;}}
   return route.fulfill({json:{roomId:target,results}});
  }
  if(req.method()==="POST"||req.method()==="PATCH"||req.method()==="DELETE")unexpected.push(req.method()+" "+url.pathname);
  return route.continue();
 });
 const page=await ctx.newPage();page.on("pageerror",err=>errors.push(err.message));
 await page.goto(origin+"/#settings");
 const connect=async name=>{
  await page.locator("#actor").fill(name);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 };
 async function openRoom(name){
  await page.locator("#rooms-page").click();await page.getByRole("button",{name:name+" yönetimi"}).click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 }
 const opener=page.locator(".room-bulk-stop-open"),modal=page.locator("dialog.room-bulk-stop");
 const row=()=>modal.locator(".bulk-stop-choice");
 const submit=modal.getByRole("button",{name:"Seçilenleri kalıcı durdur"});
 const confirm=modal.locator("#room-bulk-stop-confirm");
 const status=modal.getByRole("status");
 async function open(n){
  await opener.click();await modal.waitFor();await modal.getByText("Oturumları tek tek seçin.").waitFor();
  assert.equal(await row().count(),n);assert.equal(await modal.locator(".bulk-stop-choice input:checked").count(),0);
  assert.ok(await submit.isDisabled());assert.ok(await confirm.isDisabled());
 }
 async function select(label){
  await row().filter({hasText:label}).locator("input").check();
 }
 async function close(){
  await modal.getByRole("button",{name:"Kapat"}).click();await modal.waitFor({state:"detached"});
 }
 async function refresh(){
  await page.getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
 }
 await connect(actor);await openRoom("Bulk fixture room");
 await opener.focus();await page.keyboard.press("Enter");await modal.waitFor();
 await modal.getByText("Oturumları tek tek seçin.").waitFor();
 assert.equal(await row().count(),4);assert.equal(await modal.locator(".bulk-stop-choice input:checked").count(),0);
 const initial=await modal.innerText();assert.doesNotMatch(initial,/PRIVATE_OTHER_OWNER_LABEL|PRIVATE_OTHER_ROOM_LABEL|bulk-other-label|bulk-own-ready|bulk_ui_member/);
 assert.ok(initial.includes("varsa yeniden sürdürme iznini kaldır"));
 if(captures)await modal.screenshot({path:join(captures,"bulk-stop-dark-synthetic.png")});
 const first=row().first().locator("input");await first.focus();await page.keyboard.press("Space");assert.ok(await first.isChecked());
 assert.ok(await submit.isDisabled());await confirm.check();assert.ok(await submit.isEnabled());
 await row().nth(1).locator("input").check();assert.ok(!(await confirm.isChecked()));assert.ok(await submit.isDisabled());
 await page.keyboard.press("Escape");await modal.waitFor({state:"detached"});assert.equal(posts.length,0);
 // Normal cancel loses every selection with no mutation, then a fresh dialog.
 await open(4);await modal.getByRole("button",{name:"Vazgeç"}).click();await modal.waitFor({state:"detached"});
 assert.equal(posts.length,0);assert.equal(store.getSessionInternal(own.sessionId).status,"ready");
 // Exact explicit selected IDs in presentation order; mixed permanent outcomes.
 behavior="unverified";await open(4);await select("Own ready");await select("Own stopped");await select("Diğer üyeye ait AI");
 // spare is not selected and must stay unchanged.
 await confirm.check();await submit.click();await status.getByText(/kısmen veya tamamen doğrulanamadı/).waitFor();
 const wanted=new Set([own.sessionId,stopped.sessionId,another.sessionId]);
 assert.deepEqual(posts[0].body,{permission:"stop-selected-sessions",confirm:true,sessionIds:store.listRoomSessions(room.roomId,actor).filter(s=>wanted.has(s.sessionId)).map(s=>s.sessionId)});
 assert.equal(posts[0].requestActor,actor);assert.equal(await modal.locator(".bulk-stop-result").count(),3);
 assert.equal(await modal.getByText("Kalıcı durdurma doğrulandı",{exact:true}).count(),1);
 assert.equal(await modal.getByText("Zaten durdurulmuş · kalıcı durdurma doğrulandı",{exact:true}).count(),1);
 assert.equal(await modal.getByText("Durdurma doğrulanamadı · yeniden göndermeyin",{exact:true}).count(),1);
 assert.equal(store.getSessionInternal(spare.sessionId).status,"ready");assert.ok(await submit.isDisabled());
 assert.equal(store.getSessionInternal(anotherRoom.sessionId).status,"ready");await close();assert.ok(await opener.isDisabled());
 await refresh();await open(4);behavior="denied";await select("Own spare");await confirm.check();await submit.click();
 await modal.getByText("Yetki reddedildi · durdurma doğrulanmadı",{exact:true}).waitFor();assert.equal(posts.length,2);await close();await refresh();
 // Committed synthetic stop, lost response: not verified or automatically retried.
 await open(4);behavior="lost";await select("Own spare");await confirm.check();await submit.click();
 await status.getByText(/kısmen veya tamamen doğrulanamadı/).waitFor();
 assert.equal(store.getSessionInternal(spare.sessionId).status,"stopped");assert.equal(posts.length,3);
 assert.equal(await modal.getByText("Durdurma doğrulanamadı · yeniden göndermeyin",{exact:true}).count(),1);
 assert.ok(await submit.isDisabled());await pause();assert.equal(posts.length,3);await close();assert.ok(await opener.isDisabled());await refresh();
 // Wrong response room is never projected; fresh actual stopped status alone is insufficient.
 await open(4);behavior="wrong";await select("Own stopped");await confirm.check();await submit.click();
 await status.getByText(/kısmen veya tamamen doğrulanamadı/).waitFor();assert.equal(posts.length,4);
 assert.equal(await modal.getByText("Durdurma doğrulanamadı · yeniden göndermeyin",{exact:true}).count(),1);await close();await refresh();
 // Malformed outcome is withheld, not shown as provider truth.
 await open(4);behavior="malformed";await select("Own stopped");await confirm.check();await submit.click();
 await status.getByText(/kısmen veya tamamen doğrulanamadı/).waitFor();assert.equal(posts.length,5);
 assert.doesNotMatch(await modal.innerText(),/PRIVATE_RAW_OUTCOME/);await close();await refresh();
 // Foreign summary record blocks all selection before sending a mutation.
 injectForeign=true;await opener.click();await status.getByText(/Oda yetkisi veya oturum listesi doğrulanamadı/).waitFor();
 assert.equal(await row().count(),0);assert.ok(await submit.isDisabled());assert.doesNotMatch(await modal.innerText(),/PRIVATE_FOREIGN_PAYLOAD/);
 await modal.getByRole("button",{name:"Vazgeç"}).click();await modal.waitFor({state:"detached"});assert.equal(posts.length,5);
 // Deliberate successful permanent cleanup after fresh selection.
 behavior="success";await open(4);await select("Own stopped");await confirm.check();await submit.click();
 await status.getByText(/1 oturumun kalıcı durdurması güncel durumda doğrulandı/).waitFor();assert.equal(posts.length,6);await close();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
 // Scope switch during preflight: hold current authorized GET; no POST after change.
 await open(4);await select("Own ready");await confirm.check();entered=deferred();release=deferred();holdSummary=true;
 await submit.click();await entered.promise;
 await page.evaluate(id=>{const room=document.querySelector("#room");room.value=id;room.dispatchEvent(new Event("change"));},other.roomId);
 release.resolve();await modal.waitFor({state:"detached"});await pause();assert.equal(posts.length,6);
 // Identity switch after dispatch: fixture commits a selected stop before response,
 // stale result must not be shown nor replayed. Reconnect is a new scope.
 await openRoom("Bulk fixture room");await open(4);behavior="held-post";
 await select("Own stopped");await confirm.check();entered=deferred();release=deferred();
 await submit.click();await entered.promise;
 await page.evaluate(()=>document.querySelector("#disconnect").click());release.resolve();
 await modal.waitFor({state:"detached"});await pause();assert.equal(posts.length,7);
 assert.equal(await page.locator(".bulk-stop-result").count(),0);
 // Member sees own selection only. Revocation during preflight blocks POST even if first summary was valid.
 await page.locator("#settings").click();await connect(member);await openRoom("Bulk fixture room");
 await open(1);assert.ok((await modal.innerText()).includes("PRIVATE_OTHER_OWNER_LABEL"));assert.doesNotMatch(await modal.innerText(),/Own ready|Own stopped|Own spare/);
 await select("PRIVATE_OTHER_OWNER_LABEL");await confirm.check();entered=deferred();release=deferred();holdSummary=true;
 await submit.click();await entered.promise;store.removeRoomMember(room.roomId,actor,member);release.resolve();
 await status.getByText(/Durdurma isteği gönderilmedi/).waitFor();assert.equal(posts.length,7);assert.equal(await row().count(),0);await close();
 // Narrow light theme, keyboard, explicit 50-target cap, no select-all.
 await page.locator("#settings").click();await page.locator("#disconnect").click();await connect(actor);
 await page.getByLabel("Tema · bu sayfa").selectOption("light");await page.setViewportSize({width:320,height:900});
 await openRoom("Many fixture room");await open(51);
 for(let i=0;i<50;i++)await row().nth(i).locator("input").check();
 assert.equal(await modal.locator(".bulk-stop-choice input:checked").count(),50);assert.ok(await row().nth(50).locator("input").isDisabled());
 await confirm.focus();await page.keyboard.press("Space");assert.ok(await submit.isEnabled());
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
 const fits=await modal.evaluate(node=>node.scrollWidth<=node.clientWidth+1 && node.getBoundingClientRect().width<=innerWidth);
 assert.ok(fits);assert.ok(await page.locator("body").evaluate(body=>body.classList.contains("light")));
 const contrast=await submit.evaluate(button=>{
  const style=getComputedStyle(button);
  const luminance=value=>value.match(/\d+(?:\.\d+)?/g).slice(0,3).map(Number).map(x=>x/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[0.2126,0.7152,0.0722][i],0);
  const a=luminance(style.color),b=luminance(style.backgroundColor);
  return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
 });
 assert.ok(contrast>=4.5,"enabled destructive action text contrast must meet WCAG AA");
 console.log("Measured light-theme enabled destructive button contrast "+contrast.toFixed(2)+":1.");
 if(captures)await modal.screenshot({path:join(captures,"bulk-stop-light-narrow-synthetic.png")});
 await modal.getByRole("button",{name:"Vazgeç"}).click();await modal.waitFor({state:"detached"});
 assert.equal(posts.length,7);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
 console.log("PASS actual Chromium + real local dashboard/store: no default selection, cancel/keyboard, exact IDs/50 cap, owner/member privacy, confirmation reset, verified/mixed/denied/lost/wrong/malformed responses, no duplicate, foreign/revoked/preflight room change/post identity change blocked, light narrow layout. Bulk endpoint modeled only; actual backend not tested.");
}finally{
 release?.resolve();await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
 server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
