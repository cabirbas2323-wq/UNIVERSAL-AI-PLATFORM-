/** Actual loopback dashboard smoke: local-only name filters, authorized scope,
 * real async overview replacement, Turkish keyboard search and focus. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
const output=process.env.UAP_ROOM_SEARCH_OUTPUT;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||
   process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback browser required");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,mcpManager,acpManager}=await import("../dist/server.js");
const owner="room_search_fixture_owner", outsider="room_search_fixture_other";
const first=store.createWorkspace("İlk Çalışma",owner);
const second=store.createWorkspace("Görsel Tasarım",owner);
const privateWs=store.createWorkspace("Gizli Çalışma",outsider);
const game=store.createRoom(first.workspaceId,owner,"Oyun Geliştirme");
const research=store.createRoom(first.workspaceId,owner,"Araştırma Odası");
const third=store.createRoom(second.workspaceId,owner,"Renk Paleti");
store.createRoom(privateWs.workspaceId,outsider,"Gizli Alt Oda");
const server=app.listen(0,"127.0.0.1");await new Promise((res,rej)=>{server.once("listening",res);server.once("error",rej)});
const origin="http://127.0.0.1:"+server.address().port;
let browser,hold=false,unblock,entered;
const requests=[],errors=[];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const pass=name=>console.log("PASS "+name);
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  let wait;
  await context.route("**/*",async route=>{
    const req=route.request();
    if(!req.url().startsWith(origin+"/")){errors.push("unexpected external request");return route.abort();}
    const path=new URL(req.url()).pathname;
    requests.push([req.method(),path]);
    if(hold&&req.method()==="GET"&&path.endsWith("/room-overview")){
      hold=false;const response=await route.fetch();entered?.();await wait;
      await route.fulfill({response});await response.dispose();return;
    }
    return route.continue();
  });
  const page=await context.newPage(); page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(12000);
  const screen=page.locator("#screen"),wsSearch=page.getByRole("searchbox",{name:"Ana oda ara"}),childSearch=page.getByRole("searchbox",{name:"Alt oda ara"});
  const visibleWorkspace=()=>screen.locator(".room-filter-results > button:visible").allTextContents();
  const visibleChildren=()=>screen.locator(".subrooms > .roomrow:visible").allTextContents();
  async function connect(actor){
    await page.locator("#settings").click();await page.locator("#actor").fill(actor);await page.locator("#connect").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    await page.locator("#rooms-page").click();
    await wsSearch.waitFor();
  }
  await page.goto(origin);await connect(owner);
  // Select known allowed workspace in the UI, not by guessing IDs.
  await screen.getByRole("button",{name:/İlk Çalışma/}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
  await page.waitForFunction(()=>Array.from(document.querySelectorAll(".subrooms .roomrow")).filter(x=>x.textContent.includes("Boş")).length===2);
  const selected=await page.locator("#room").inputValue();
  assert.equal((await visibleWorkspace()).length,2);
  assert.equal((await visibleChildren()).length,2);
  assert.equal((await screen.textContent()).includes("Gizli Çalışma"),false);
  const initialRequests=requests.length;
  await wsSearch.fill("gorsel");
  assert.equal((await visibleWorkspace()).length,1);
  assert.match((await visibleWorkspace())[0],/Görsel Tasarım/);
  assert.equal(await page.locator("#workspace").inputValue(),first.workspaceId);
  assert.equal(await page.locator("#room").inputValue(),selected);
  await childSearch.fill("ARASTIRMA");
  assert.equal((await visibleChildren()).length,1);
  assert.match((await visibleChildren())[0],/Araştırma Odası/);
  assert.equal(await page.locator("#room-filter-child-status").textContent(),"1 / 2 oda gösteriliyor.");
  assert.equal(await page.locator("#room-filter-child-status").getAttribute("role"),"status");
  assert.equal(await page.locator("#room-filter-child-status").getAttribute("aria-atomic"),"true");
  await childSearch.fill("no such room");
  assert.deepEqual(await visibleChildren(),[]);
  assert.match(await page.locator("#room-filter-child-status").textContent(),/Eşleşen oda yok/);
  await childSearch.press("Escape");
  assert.equal(await childSearch.inputValue(),"");
  assert.equal((await visibleChildren()).length,2);
  await page.getByRole("button",{name:"Ana oda aramasını temizle"}).click();
  assert.equal(await wsSearch.inputValue(),"");
  assert.equal(await wsSearch.evaluate(el=>el===document.activeElement),true);
  await delay(100);
  assert.equal(requests.length,initialRequests,"search must not initiate network requests");
  pass("Turkish name matching, local-only filtering and no automatic selection; empty match and keyboard clear");
  // Hold genuine authorized overview and type while it is in flight.
  const started=new Promise(resolve=>entered=resolve);
  wait=new Promise(resolve=>unblock=resolve);hold=true;
  await page.locator("#rooms-page").click();
  await Promise.race([started,delay(5000).then(()=>{throw Error("overview not entered")})]);
  await childSearch.fill("oyun");await childSearch.evaluate(el=>el.setSelectionRange(2,2));
  unblock();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll(".subrooms .roomrow")).filter(x=>x.textContent.includes("Boş")).length===2);
  assert.equal(await childSearch.inputValue(),"oyun");
  assert.equal(await childSearch.evaluate(el=>el===document.activeElement&&el.selectionStart===2),true);
  assert.equal((await visibleChildren()).length,1);
  assert.match((await visibleChildren())[0],/Oyun Geliştirme/);
  pass("Asynchronous room overview preserves filter, typed caret and focus without exposing hidden results");
  await page.locator("#bar").getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
  assert.equal(await childSearch.inputValue(),"oyun");
  assert.equal((await visibleChildren()).length,1);
  assert.equal(await page.locator("#workspace").inputValue(),first.workspaceId);
  pass("Explicit authorization refresh retains name filter when the same workspace remains selected");
  // Explicitly choose another workspace and reset only the child name scope.
  await wsSearch.fill("gorsel");
  await screen.getByRole("button",{name:/Görsel Tasarım/}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
  assert.equal(await page.locator("#workspace").inputValue(),second.workspaceId);
  assert.equal(await childSearch.inputValue(),"");
  assert.equal((await visibleChildren()).length,1);
  assert.match((await visibleChildren())[0],/Renk Paleti/);
  assert.equal(await page.locator("#room").inputValue(),third.roomId);
  pass("Changing main workspace resets child filter and opens only authorized new scope");
  if(output)await page.screenshot({path:join(output,"rooms-search-light.png")});
  await page.setViewportSize({width:320,height:800});await childSearch.fill("renk");
  assert.equal(await childSearch.isVisible(),true);
  assert.equal(await childSearch.evaluate(el=>el.getBoundingClientRect().width>=100),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  if(output)await page.screenshot({path:join(output,"rooms-search-mobile.png")});
  pass("320px search remains visible, usable and does not cause horizontal overflow");
  await page.setViewportSize({width:1280,height:900});
  await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("dark");
  await page.locator("#rooms-page").click();await childSearch.fill("renk");
  assert.equal(await page.locator("body").evaluate(el=>el.classList.contains("light")),false);
  await childSearch.focus();await page.keyboard.press("Tab");await page.keyboard.press("Shift+Tab");
  const darkFocus=await childSearch.evaluate(el=>({focused:el.matches(":focus-visible"),width:parseFloat(getComputedStyle(el).outlineWidth)}));
  assert.equal(darkFocus.focused,true);assert.ok(darkFocus.width>=2);
  if(output)await page.screenshot({path:join(output,"rooms-search-dark.png")});
  await page.emulateMedia({forcedColors:"active"});
  assert.ok(await childSearch.evaluate(el=>el.matches(":focus-visible")&&parseFloat(getComputedStyle(el).outlineWidth)>=2));
  await page.emulateMedia({forcedColors:"none"});
  pass("Dark theme and forced-colors keyboard outline stay visible");
  await childSearch.fill("fixture-only-secret");
  await connect(outsider);
  assert.equal(await wsSearch.inputValue(),"");
  assert.equal(await childSearch.inputValue(),"");
  assert.deepEqual((await visibleWorkspace()).map(x=>x.includes("Gizli Çalışma")),[true]);
  assert.equal((await screen.textContent()).includes("İlk Çalışma"),false);
  assert.equal((await screen.textContent()).includes("Renk Paleti"),false);
  assert.equal(requests.filter(r=>!["GET","HEAD"].includes(r[0])).length,0);
  assert.deepEqual(errors,[]);
  pass("Identity change clears both filters and stale room labels, zero writes or external requests");
}finally{
  unblock?.();if(browser)await browser.close();
  await Promise.allSettled([mcpManager.stopAll(),acpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
