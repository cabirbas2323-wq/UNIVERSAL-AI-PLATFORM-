/** Actual local Chromium status+name filter fixture. Registry state only;
 * no provider process, remote account, external network, or write request. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_ROOM_STATUS_OUTPUT;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||
   process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback browser required");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,mcpManager,acpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole,SessionStatus}=await import("../dist/platform/models.js");
const admin="status_fixture_admin",owner="status_fixture_owner",outsider="status_fixture_other";
const first=store.createWorkspace("Proje Çalışması",admin),second=store.createWorkspace("Görsel Tasarım",owner),foreign=store.createWorkspace("Gizli Çalışma",outsider);
store.addWorkspaceMember(first.workspaceId,admin,owner,WorkspaceRole.EDITOR);
const room=(name)=>store.createRoom(first.workspaceId,owner,name);
const ready=room("Oyun Etkin"),connecting=room("Oyun Bağlanıyor"),empty=room("Oyun Boş"),
  stopped=room("Araştırma Durduruldu"),created=room("Tasarım Kayıtlı"),failed=room("Test Hata"),
  truncated=room("Kısmi Belirsiz"),truncatedActive=room("Kısmi Etkin");
const third=store.createRoom(second.workspaceId,owner,"Renk Paleti");store.createRoom(foreign.workspaceId,outsider,"Gizli Alt Oda");
function register(r,status){
  const s=store.createAgentSession(r.roomId,owner,"codex","Fixture registry only");
  if(status===SessionStatus.CREATED)return;
  if(status!==SessionStatus.STOPPED)store.updateAgentSessionStatus(s.sessionId,owner,SessionStatus.CONNECTING);
  if(status!==SessionStatus.CONNECTING)store.updateAgentSessionStatus(s.sessionId,owner,status);
}
register(ready,SessionStatus.READY);register(connecting,SessionStatus.CONNECTING);
register(stopped,SessionStatus.STOPPED);register(created,SessionStatus.CREATED);register(failed,SessionStatus.FAILED);
for(let i=0;i<11;i++){register(truncated,SessionStatus.CREATED);register(truncatedActive,SessionStatus.CONNECTING);}
const server=app.listen(0,"127.0.0.1");await new Promise((res,rej)=>{server.once("listening",res);server.once("error",rej)});
const origin="http://127.0.0.1:"+server.address().port;
let browser,hold=false,fail=false,unblock,entered,wait;
const requests=[],errors=[],delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),pass=name=>console.log("PASS "+name);
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  await context.route("**/*",async route=>{
    const req=route.request();
    if(!req.url().startsWith(origin+"/")){errors.push("external request");return route.abort();}
    const path=new URL(req.url()).pathname;requests.push([req.method(),path]);
    if(req.method()==="GET"&&path.endsWith("/room-overview")){
      if(fail){fail=false;return route.fulfill({status:503,contentType:"application/json",body:'{"error":"Fixture unavailable"}'});}
      if(hold){hold=false;const response=await route.fetch();entered?.();await wait;
        await route.fulfill({response});await response.dispose();return;}
    }
    return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(15000);
  const screen=page.locator("#screen"),childSearch=page.getByRole("searchbox",{name:"Alt oda ara"}),
    state=page.getByRole("combobox",{name:"Alt oda durumu"}),counter=page.locator("#room-filter-child-status");
  const rows=screen.locator(".subrooms > .roomrow");
  const visible=()=>rows.filter({visible:true}).evaluateAll(items=>items.map(r=>r.dataset.roomSearchName).sort());
  const expected=(...r)=>r.map(v=>v.name).sort();
  const all=expected(ready,connecting,empty,stopped,created,failed,truncated,truncatedActive);
  async function settled(){
    await page.waitForFunction(()=>Array.from(document.querySelectorAll(".subrooms > .roomrow")).some(r=>r.dataset.roomRegistryStatus==="inactive"));
    await delay(150);
  }
  async function connect(actor){
    await page.locator("#settings").click();await page.locator("#actor").fill(actor);await page.locator("#connect").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    await page.locator("#rooms-page").click();await state.waitFor();
  }
  await page.goto(origin);await connect(owner);
  await screen.getByRole("button",{name:/Proje Çalışması/}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
  await settled();
  assert.deepEqual(await visible(),all);
  const registry=await rows.evaluateAll(items=>Object.fromEntries(items.map(r=>[r.dataset.roomSearchName,r.dataset.roomRegistryStatus])));
  assert.equal(registry[ready.name],"active");assert.equal(registry[connecting.name],"active");
  assert.equal(registry[truncatedActive.name],"active");assert.equal(registry[truncated.name],"unknown");
  for(const r of [empty,stopped,created,failed])assert.equal(registry[r.name],"inactive");
  assert.match(await rows.filter({hasText:connecting.name}).textContent(),/Bağlanıyor kaydı/);
  assert.match(await rows.filter({hasText:truncated.name}).textContent(),/Kısmi · belirsiz/);
  assert.match(await rows.filter({hasText:failed.name}).textContent(),/Hata · etkin yok/);
  assert.match(await rows.filter({hasText:created.name}).textContent(),/Kayıtlı · etkin yok/);
  assert.match(await rows.filter({hasText:stopped.name}).textContent(),/Durduruldu · etkin yok/);
  const selected=await page.locator("#room").inputValue(),roomOptions=(await page.locator("#room option").allTextContents()).length;
  const totals=await screen.locator(".stats").first().textContent();
  const requestCount=requests.length;
  await state.selectOption("active_or_unknown");assert.deepEqual(await visible(),expected(ready,connecting,truncated,truncatedActive));
  await childSearch.fill("OYUN");assert.deepEqual(await visible(),expected(ready,connecting));
  await state.selectOption("inactive");assert.deepEqual(await visible(),expected(empty));
  assert.equal(await counter.textContent(),"1 / 8 oda gösteriliyor.");
  await childSearch.fill("");assert.deepEqual(await visible(),expected(empty,stopped,created,failed));
  await page.getByRole("button",{name:"Alt oda filtrelerini temizle"}).click();
  assert.deepEqual(await visible(),all);assert.equal(await state.inputValue(),"all");assert.equal(await childSearch.inputValue(),"");
  assert.equal(await childSearch.evaluate(e=>e===document.activeElement),true);
  assert.equal(await page.locator("#room").inputValue(),selected);assert.equal((await page.locator("#room option").allTextContents()).length,roomOptions);
  assert.equal(await screen.locator(".stats").first().textContent(),totals);
  await delay(100);assert.equal(requests.length,requestCount,"filters must make no network request");
  pass("Mixed registry states, connecting and truncated unknown/active, name composition, clear/focus, unchanged selection/options/metrics, no requests");
  // Real authorized overview held in flight. Unknown loading rows never match inactive.
  const started=new Promise(resolve=>entered=resolve);
  wait=new Promise(resolve=>unblock=resolve);hold=true;
  await page.locator("#rooms-page").click();
  await Promise.race([started,delay(5000).then(()=>{throw Error("overview not entered")})]);
  await state.selectOption("inactive");await state.focus();
  assert.deepEqual(await visible(),[]);
  assert.ok(await rows.evaluateAll(items=>items.every(r=>r.dataset.roomRegistryStatus==="unknown")));
  unblock();await settled();
  assert.equal(await state.evaluate(el=>el===document.activeElement),true);
  assert.equal(await state.inputValue(),"inactive");assert.deepEqual(await visible(),expected(empty,stopped,created,failed));
  pass("Loading unknown is never passive; verified async update preserves selection and keyboard focus");
  // Fail the next overview response. No stale complete data may become passive.
  fail=true;await page.locator("#rooms-page").click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll(".subrooms > .roomrow")).length===8&&
    Array.from(document.querySelectorAll(".subrooms > .roomrow")).every(r=>r.dataset.roomRegistryStatus==="unknown"));
  await delay(150);
  assert.deepEqual(await visible(),[]);await state.selectOption("active_or_unknown");assert.deepEqual(await visible(),all);
  await page.locator("#bar").getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan, oda, oturum ve yetkiler yenilendi"));
  await settled();
  assert.equal(await state.inputValue(),"active_or_unknown");
  assert.deepEqual(await visible(),expected(ready,connecting,truncated,truncatedActive));
  pass("Failed overview exposes unknown only; same authorized refresh keeps filter and replaces verified classifications");
  if(output)await page.screenshot({path:join(output,"room-status-filter-light.png")});
  // Current room role changes with the same actor/workspace, then workspace
  // role changes. Both must reset the combined child filters.
  const shared=store.createRoom(first.workspaceId,admin,"Paylaşılan Oda");
  store.addRoomMember(shared.roomId,admin,owner,RoomRole.EDITOR);
  await page.locator("#bar").getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan, oda, oturum ve yetkiler yenilendi"));
  await settled();
  const expanded=[...all,shared.name].sort();
  assert.deepEqual(await visible(),expanded);
  await childSearch.fill("paylaşılan");await state.selectOption("inactive");
  store.addRoomMember(shared.roomId,admin,owner,RoomRole.VIEWER);
  await page.locator("#bar").getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan, oda, oturum ve yetkiler yenilendi"));
  await settled();
  assert.equal(await state.inputValue(),"all");assert.equal(await childSearch.inputValue(),"");
  assert.deepEqual(await visible(),expanded);
  // Current workspace role changes; refresh resets combined child filters.
  await childSearch.fill("oyun");await state.selectOption("inactive");
  store.addWorkspaceMember(first.workspaceId,admin,owner,WorkspaceRole.VIEWER);
  await page.locator("#bar").getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan, oda, oturum ve yetkiler yenilendi"));
  await settled();
  assert.equal(await state.inputValue(),"all");assert.equal(await childSearch.inputValue(),"");
  assert.deepEqual(await visible(),expanded);
  await state.selectOption("inactive");await childSearch.fill("boş");
  await screen.getByRole("button",{name:/Görsel Tasarım/}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
  await settled();
  assert.equal(await state.inputValue(),"all");assert.equal(await childSearch.inputValue(),"");
  assert.deepEqual(await visible(),[third.name]);
  pass("Room and workspace role changes and explicit workspace switch reset combined child filters");
  await page.setViewportSize({width:320,height:800});await state.focus();await state.press("ArrowDown");
  assert.equal(await state.isVisible(),true);assert.ok(await state.evaluate(e=>e.getBoundingClientRect().width>=100));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  if(output)await page.screenshot({path:join(output,"room-status-filter-mobile.png")});
  await page.setViewportSize({width:1280,height:900});await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("dark");
  await page.locator("#rooms-page").click();await state.focus();await page.keyboard.press("Tab");await page.keyboard.press("Shift+Tab");
  assert.ok(await state.evaluate(el=>el.matches(":focus-visible")&&parseFloat(getComputedStyle(el).outlineWidth)>=2));
  await page.emulateMedia({forcedColors:"active"});
  assert.ok(await state.evaluate(el=>el.matches(":focus-visible")&&parseFloat(getComputedStyle(el).outlineWidth)>=2));
  await page.emulateMedia({forcedColors:"none"});
  if(output)await page.screenshot({path:join(output,"room-status-filter-dark.png")});
  pass("Status control responsive at 320px, native keyboard and forced-colors focus");
  await state.selectOption("inactive");await childSearch.fill("renk");
  await connect(outsider);await settled();
  assert.equal(await state.inputValue(),"all");assert.equal(await childSearch.inputValue(),"");
  assert.deepEqual(await visible(),["Gizli Alt Oda"]);
  assert.equal((await screen.textContent()).includes("Renk Paleti"),false);
  assert.equal(requests.filter(r=>!["GET","HEAD"].includes(r[0])).length,0);
  assert.deepEqual(errors,[]);
  pass("Identity change resets filters and stale names; entire fixture zero writes/external requests");
}finally{
  unblock?.();if(browser)await browser.close();
  await Promise.allSettled([mcpManager.stopAll(),acpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
