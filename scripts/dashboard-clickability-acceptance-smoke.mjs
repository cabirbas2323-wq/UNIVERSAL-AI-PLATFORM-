import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const out=process.env.UAP_ACCEPTANCE_OUTPUT,mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!out||!mod||!exe||![out,mod,exe].every(isAbsolute)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit loopback fixture required");
mkdirSync(out,{recursive:true});
const {chromium}=await import(pathToFileURL(mod).href),root=mkdtempSync(join(tmpdir(),"uap-acceptance-fixture-")),owner="user_owner",token=randomBytes(32).toString("base64url");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=root;
const {localBearerFingerprint}=await import("../dist/platform/local-identity.js");
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)}]);
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const room=store.createRoom("ws_default",owner,"Kabul denetimi · örnek oda");
const other=store.createRoom("ws_default",owner,"Örnek araştırma");
store.createAgentSession(room.roomId,owner,"gemini","Örnek AI (başlatılmadı)");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port;
let browser,context;const inventory={},observations=[],requests=[],errors=[],external=[],blocked=[];
const mark=(action,detail)=>{observations.push({action,detail});console.log("PASS "+action+" "+detail)};
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 context=await browser.newContext({viewport:{width:1440,height:960},serviceWorkers:"block"});
 await context.route("**/*",route=>{
  const r=route.request(),url=new URL(r.url());
  if(url.origin!==origin){external.push(url.origin);return route.abort();}
  requests.push({method:r.method(),path:url.pathname});
  if(r.method()!=="GET"&&!((r.method()==="POST"&&url.pathname==="/api/rooms/"+room.roomId+"/tasks")||
    (r.method()==="PATCH"&&url.pathname.startsWith("/api/rooms/"+room.roomId+"/tasks/")))){
    blocked.push(r.method()+" "+url.pathname);return route.abort();
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(15000);
 async function snapshot(p,name){
   const cdp=await context.newCDPSession(p);await cdp.send("Accessibility.enable");
   const {nodes}=await cdp.send("Accessibility.getFullAXTree");const roles=new Set(["button","link","combobox","textbox","searchbox","checkbox","radio","switch","DisclosureTriangle","menuitem","spinbutton","slider"]);
   inventory[name]=nodes.filter(n=>!n.ignored&&roles.has(n.role?.value)).map(n=>({role:n.role.value,name:n.name?.value??"",disabled:n.properties?.some(x=>x.name==="disabled"&&x.value?.value===true)||false,description:n.description?.value??""}));
   writeFileSync(join(out,name+".ax.txt"),await p.locator("body").ariaSnapshot());await cdp.detach();
   await p.screenshot({path:join(out,name+".png"),fullPage:true});
   console.log("INVENTORY "+name+" "+inventory[name].length+" controls; "+inventory[name].filter(n=>n.disabled).length+" disabled; "+inventory[name].filter(n=>!n.name.trim()).length+" unnamed");
 }
 async function roomViewportSweep(name){
   const results=[];
   for(const width of [320,390,1280]){
     await page.setViewportSize({width,height:880});
     const measure=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,
       screen:document.querySelector("#screen")?.getBoundingClientRect().width,
       activity:document.querySelector("#screen .glow>.line+.panel .feed")?.getBoundingClientRect().width??null}));
     assert.ok(measure.document<=width&&measure.body<=width,name+" has horizontal overflow at "+width+"px");
     if(name==="03-rooms-viewport"&&width<=380)
       assert.ok(measure.activity>=width*.8,"Room activity status should use a full readable row at "+width+"px");
     results.push({width,...measure});
     await page.screenshot({path:join(out,name+"-"+width+".png"),fullPage:true});
   }
   console.log("VIEWPORT "+name+" "+JSON.stringify(results));
   return results;
 }
 async function appViewportSweep(name,selectors){
   const results=[];
   for(const width of [320,390,1280]){
     await page.setViewportSize({width,height:880});
     const measure=await page.evaluate(ids=>({viewport:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,
       elements:ids.map(id=>{const element=document.querySelector(id),rect=element?.getBoundingClientRect();return {id,visible:!!element&&!element.hidden,width:rect?.width??null,left:rect?.left??null,right:rect?.right??null};})}),selectors);
     assert.ok(measure.document<=width&&measure.body<=width,name+" has horizontal overflow at "+width+"px");
     for(const element of measure.elements)if(element.visible)
       assert.ok(element.left>=-1&&element.right<=width+1,name+" element "+element.id+" is outside the viewport at "+width+"px");
     results.push({width,...measure});
     await page.screenshot({path:join(out,name+"-"+width+".png"),fullPage:true});
   }
   console.log("VIEWPORT "+name+" "+JSON.stringify(results));
   return results;
 }
 await page.goto(origin+"/");await page.getByRole("main",{name:"Ana Ekran"}).waitFor();
 assert.match(await page.locator("#screen").innerText(),/önce bu bilgisayardaki yerel bağlantıyı kurun/);await snapshot(page,"00-home-disconnected");
 await page.locator("#settings").click();await page.locator("#identity-detail").waitFor();
 assert.equal(await page.locator("#identity-detail").innerText(),"Bağlı kimlik yok.");await snapshot(page,"00-settings-disconnected");
 await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(token);
 await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));mark("Ayarlar: yerel güvenli kimlik","Bearer bağlı; yalnız sentetik profil");
 await snapshot(page,"01-settings");
 await page.locator("#theme-choice").selectOption("light");await page.getByText("Bu tarayıcıda kaydedildi",{exact:true}).waitFor();
 await page.reload();await page.locator("#theme-choice").waitFor();
 assert.equal(await page.locator("#theme-choice").inputValue(),"light");assert.equal(await page.locator("body").evaluate(el=>el.classList.contains("light")),true);
 const search=page.locator("#pref-search");await search.fill("tema");await search.press("Enter");
 assert.equal(await page.evaluate(()=>document.activeElement.id),"theme-choice");assert.match(await page.locator("#pref-view-status").innerText(),/Odaklı görünüm: Görünüm/);
 await page.getByRole("button",{name:"Tüm bölümleri göster",exact:true}).focus();await page.keyboard.press("Enter");
 assert.equal(await page.evaluate(()=>document.activeElement.id),"theme-choice");assert.equal(await page.locator("#pref-show-all").isVisible(),false);
 await page.locator("#theme-choice").selectOption("system");await page.getByText("Bu tarayıcıda kaydedildi",{exact:true}).waitFor();
 await page.reload();await page.locator("#theme-choice").waitFor();assert.equal(await page.locator("#theme-choice").inputValue(),"system");
 await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(token);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await page.locator("#pref-search").fill("olmayan-denetim");assert.equal(await page.locator("#pref-results button").count(),0);
 await page.locator("#pref-search").press("Escape");assert.ok(await page.locator("#pref-results button").count()>0);
 const settingsViewport=await appViewportSweep("01-settings-viewport",["#pref-search","#pref-results","#theme-choice","#connect"]);
 mark("Ayarlar: tema, arama ve odak","IndexedDB tema tercihi reload sonrası korundu; arama/Enter, Escape ve tüm bölümleri göster klavyeyle çalıştı");
 await page.locator("#home").click();await page.getByRole("main",{name:"Ana ekran"}).waitFor();await snapshot(page,"02-home");
 const homeViewport=await appViewportSweep("02-home-viewport",["#bar","#screen"]);
 await page.locator("#settings").focus();await page.keyboard.press("Enter");await page.getByRole("heading",{name:"Ayarlar",exact:true}).waitFor();
 await page.locator("#home").focus();await page.keyboard.press("Enter");await page.getByRole("main",{name:"Ana ekran"}).waitFor();mark("Ana Ekran/Ayarlar dar ekran gezinmesi","320/390/1280 px taşmasız; menü düğmeleri Enter ile sayfa değiştirdi");
 const manager=page.locator("dialog.provider-session-dialog");
 for(const [key,name] of [["codex","Codex"],["claude","Claude"],["gemini","Gemini"],["__other__","Diğer AI"]]){
   const action=page.getByRole("button",{name:name+" · Oturumları gör",exact:true});
   assert.equal(await action.count(),1);await action.focus();await page.keyboard.press("Enter");
   await manager.waitFor();assert.equal(await manager.locator("#provider-manager-filter").inputValue(),key);
   await manager.getByRole("button",{name:"Kapat",exact:true}).click();await manager.waitFor({state:"detached"});
 }
 mark("Ana ekran: sağlayıcı kartları","4 farklı erişilebilir ad; klavyeyle tam sağlayıcı filtresi açıldı");

 await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Kabul denetimi · örnek oda yönetimi",exact:true}).waitFor();await snapshot(page,"03-rooms");
 const roomsViewport=await roomViewportSweep("03-rooms-viewport");
 const filter=page.getByRole("searchbox",{name:"Alt oda ara",exact:true});await filter.fill("Kabul denetimi");
 assert.equal(await page.getByRole("button",{name:"Örnek araştırma yönetimi",exact:true}).isVisible(),false);
 await page.getByRole("button",{name:"Alt oda filtrelerini temizle",exact:true}).click();
 assert.equal(await page.getByRole("button",{name:"Örnek araştırma yönetimi",exact:true}).isVisible(),true);
 mark("Odalar: alt oda filtresi","eşleşmeyen kart gizlendi ve filtre temizlenince geri geldi");

 const roomsEndpoint="**/api/workspaces/ws_default/rooms";
 await page.route(roomsEndpoint,route=>route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"Synthetic room-list outage"})}));
 await page.getByRole("button",{name:"Yenile",exact:true}).click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("503: Synthetic room-list outage"));
 await page.setViewportSize({width:320,height:880});await page.screenshot({path:join(out,"03-room-list-error-320.png"),fullPage:true});
 await page.unroute(roomsEndpoint);
 await page.getByRole("button",{name:"Yenile",exact:true}).click();
 await page.getByRole("button",{name:"Kabul denetimi · örnek oda yönetimi",exact:true}).waitFor();
 mark("Odalar: hata ve toparlanma","sentetik HTTP 503 hata duyuruldu, yerel yenileme sonrası oda listesi geri yüklendi");
 let releasePendingRooms,signalPendingRooms;
 const pendingRoomsGate=new Promise(resolve=>releasePendingRooms=resolve),pendingRoomsSeen=new Promise(resolve=>signalPendingRooms=resolve);
 await page.route(roomsEndpoint,async route=>{signalPendingRooms();await pendingRoomsGate;await route.continue();});
 await page.getByRole("button",{name:"Yenile",exact:true}).click();await pendingRoomsSeen;
 await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("İşlem sürüyor"));
 assert.equal(await page.locator("#refresh-scope").isDisabled(),true);
 await page.setViewportSize({width:320,height:880});await page.screenshot({path:join(out,"03-room-list-pending-320.png"),fullPage:true});
 releasePendingRooms();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan, oda, oturum ve yetkiler yenilendi"));
 await page.unroute(roomsEndpoint);mark("Odalar: bekleme durumu","yenileme beklerken durum duyuruldu ve yenileme kapalı kaldı; yanıt sonrası açıldı");

 await page.getByRole("button",{name:"Kabul denetimi · örnek oda yönetimi",exact:true}).click();await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();mark("Odalar → Oda yönetimi","doğru sentetik oda başlığı açık");
 const detailViewport=await roomViewportSweep("04-room-detail-viewport");
 await page.getByRole("button",{name:/Örnek AI \(başlatılmadı\)/}).click();await snapshot(page,"04-room-detail");
 const disclosure=page.locator("#screen details.menu summary");assert.equal(await disclosure.getAttribute("aria-label"),"Oda işlemleri");
 await disclosure.focus();await page.keyboard.press("Enter");assert.equal(await disclosure.evaluate(e=>e.parentElement.open),true);
 for(const name of ["AI kaydını sil (desteklenmiyor)","Oda türünü değiştir (desteklenmiyor)","Odayı sil (desteklenmiyor)"]){
   const control=page.getByRole("button",{name,exact:true});
   assert.ok(await control.isDisabled());assert.ok(await control.getAttribute("aria-describedby"));
 }
 await snapshot(page,"04b-room-menu");
 await page.keyboard.press("Escape");assert.equal(await disclosure.evaluate(e=>e.parentElement.open),false);
 assert.equal(await disclosure.evaluate(e=>document.activeElement===e),true);mark("Oda üç nokta","klavye ile aç/kapat, 3 desteklenmeyen işlem disabled ve açıklamalı");
 const openClose=async(label,selector,closeLabel="Kapat")=>{
  await page.getByRole("button",{name:label,exact:true}).click();const dialog=page.locator(selector);await dialog.waitFor();
  await dialog.getByRole("button",{name:closeLabel,exact:true}).click();await dialog.waitFor({state:"detached"});
 };
 await openClose("Kaynaklar","dialog.room-resources-hub");
 await openClose("Kod / Dosyalar","dialog.local-file-preview-dialog");
 await disclosure.focus();await page.keyboard.press("Enter");
 await openClose("AI Ekle","dialog.agent-setup","Vazgeç");
 mark("Oda: Kaynaklar / Kod-Dosyalar / AI ekle","üç ayrı gerçek pencere açılıp kapandı; dosya seçimi, AI başlatma veya kayıt değişikliği yok");


 const tasks=page.locator("dialog.room-tasks-dialog");
 await page.getByRole("button",{name:"Görevler ve plan",exact:true}).click();await tasks.waitFor();
 await tasks.locator("#room-task-feedback").getByText(/Oda görevleri doğrulandı/).waitFor();await snapshot(page,"05-tasks-empty");
 assert.ok(await tasks.getByRole("button",{name:"Görev oluştur",exact:true}).isDisabled());
 await tasks.locator("#room-task-create-title").fill("Sentetik kabul görevi");await tasks.getByRole("button",{name:"Görev oluştur",exact:true}).click();await tasks.locator("#room-task-feedback").getByText(/güncel odada doğrulandı/).waitFor();
 const read=async()=>{const r=await fetch(origin+"/api/rooms/"+room.roomId+"/tasks",{headers:{authorization:"Bearer "+token}});assert.equal(r.status,200);return (await r.json()).tasks;};
 assert.equal((await read())[0].title,"Sentetik kabul görevi");assert.equal((await read())[0].completed,false);
 await tasks.getByRole("button",{name:"Tamamla: Sentetik kabul görevi",exact:true}).click();await tasks.locator("#room-task-feedback").getByText(/güncel odada doğrulandı/).waitFor();
 assert.equal((await read())[0].completed,true);await snapshot(page,"06-task-complete");mark("Oda görevi oluştur/tamamla","gerçek yerel HTTP geri okuma: false→true");
 await tasks.getByRole("button",{name:"Kapat",exact:true}).click();await tasks.waitFor({state:"detached"});mark("Oda görev penceresi","kapatma çalıştı");
 await page.locator("#home").click();await page.locator(".checklist-overview").getByText("1 / 1 (%100)",{exact:true}).waitFor();mark("Ana ekran: kontrol listesi","1/1 manuel görev; proje/AI yüzdesi değil");
 const messages=page;messages.once("dialog",dialog=>dialog.accept());await messages.locator("#messages-link").click();await messages.waitForURL("**/messages");
 messages.on("pageerror",e=>errors.push(e.message));await messages.waitForFunction(()=>document.querySelector("#rooms")?.textContent.includes("Henüz bir oda açmadınız"));await snapshot(messages,"07-messages");
 assert.ok(await messages.locator("#send").isDisabled());assert.ok(await messages.locator("#message").isDisabled());
 await messages.locator("#create").click();await messages.locator("#setup").waitFor();await snapshot(messages,"08-message-create");
 assert.equal(await messages.evaluate(()=>document.activeElement.id),"label");await messages.keyboard.press("Escape");await messages.locator("#setup").waitFor({state:"hidden"});assert.equal(await messages.evaluate(()=>document.activeElement.id),"create");
 await messages.locator("#join").click();await messages.locator("#setup").waitFor();await snapshot(messages,"09-message-join");await messages.keyboard.press("Escape");await messages.locator("#setup").waitFor({state:"hidden"});assert.equal(await messages.evaluate(()=>document.activeElement.id),"join");
 mark("Mesajlaşma: Yeni oda/Katıl","form açıldı, Escape oda/katıl düğmesine odağı geri verdi; ağ işlemi yok");
 const msgOld=await messages.locator("body").evaluate(el=>el.classList.contains("light"));
 await messages.locator("#theme").selectOption(msgOld?"dark":"light");assert.equal(await messages.locator("body").evaluate(el=>el.classList.contains("light")),!msgOld);mark("Mesajlaşma: tema","gerçek görünüm değişti");
 assert.deepEqual(external,[]);assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
 assert.equal(requests.filter(r=>r.method!=="GET").length,2);mark("Ağ/yazma sınırları","yalnız iki sentetik görev yazması, dış istek veya başka yazma yok");
}finally{
 writeFileSync(join(out,"inventory.json"),JSON.stringify({inventory,observations,requests,errors,external,blocked},null,2));
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});
}
