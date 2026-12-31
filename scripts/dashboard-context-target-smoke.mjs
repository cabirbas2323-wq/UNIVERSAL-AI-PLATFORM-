/** Real Chromium CDP target + actual local dashboard, explicit owner-only selection.
 * The separate fixture page is controlled only by this test. No real accounts,
 * browser history, remote service, labels or screenshots sent to the observer. */
import assert from "node:assert/strict";
import { isAbsolute,join } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
const modulePath=process.env.PLAYWRIGHT_MODULE, executable=process.env.CHROMIUM_EXECUTABLE_PATH;
const output=process.env.UAP_CONTEXT_TARGET_OUTPUT;
if(!modulePath||!executable||!isAbsolute(modulePath)||!isAbsolute(executable)||
   process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output))) throw Error("Explicit isolated loopback fixture required");
const {chromium}=await import(pathToFileURL(modulePath).href);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function listen(s){await new Promise((r,j)=>{s.once("error",j);s.listen(0,"127.0.0.1",r)});return s.address().port}
async function close(s){if(!s)return;s.closeAllConnections();await new Promise(resolve=>s.close(resolve))}
const html='<!doctype html><title>PRIVATE-TITLE-FIXTURE</title><style>button{position:absolute;left:10px;top:25px;width:100px;height:28px}</style><button id="test">PRIVATE-LABEL-FIXTURE</button>';
const fixtureServer=()=>createServer((req,res)=>{res.setHeader("content-type","text/html");res.end(html)});
const fixture=fixtureServer(),other=fixtureServer();
const origin="http://127.0.0.1:"+await listen(fixture),otherOrigin="http://127.0.0.1:"+await listen(other);
const reserve=createServer(),debugPort=await listen(reserve);await close(reserve);
const debugOrigin="http://127.0.0.1:"+debugPort;
const profile=await mkdtemp(join(tmpdir(),"uap-context-target-ui-"));
const child=spawn(executable,["--headless=new",...(process.env.UAP_ISOLATED_CHROMIUM==="1"?["--no-sandbox"]:[]),"--disable-gpu","--no-first-run","--disable-background-networking","--disable-sync","--disable-component-update","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1","--remote-debugging-address=127.0.0.1","--remote-debugging-port="+debugPort,"--user-data-dir="+profile,origin+"/private-path?private-query=yes"],{stdio:"ignore"});
let browser,observedBrowser,server,acpManager,mcpManager;
const calls=[],errors=[];
try{
  let debuggable=false;
  for(let i=0;i<80&&!debuggable;i++){try{debuggable=(await fetch(debugOrigin+"/json/version")).ok;}catch{}if(!debuggable)await wait(100)}
  assert.ok(debuggable,"disposable Chromium CDP ready");
  observedBrowser=await chromium.connectOverCDP(debugOrigin);
  let observed;
  for(let i=0;i<80&&!observed;i++){observed=observedBrowser.contexts().flatMap(c=>c.pages()).find(p=>p.url().startsWith(origin));if(!observed)await wait(100);}
  assert.ok(observed);await observed.waitForLoadState("domcontentloaded");
  process.env.UAP_CHROME_CDP_URL=debugOrigin;process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";
  delete process.env.UAP_LOCAL_AUTH_JSON;delete process.env.UAP_TOUCHPOINT_ENABLED;
  const imported=await import("../dist/server.js");acpManager=imported.acpManager;mcpManager=imported.mcpManager;
  const local="http://127.0.0.1:"+await new Promise((resolve,reject)=>{
    server=imported.app.listen(0,"127.0.0.1",()=>resolve(server.address().port));server.once("error",reject);
  });
  // Exercise the public SDK against the actual server and separate real
  // disposable CDP target, not only a mocked endpoint response.
  const {createStructuralContextClient}=await import("../dist/sdk/index.js");
  const sdk=createStructuralContextClient({origin:local,auth:{kind:"development",actorId:"user_owner"}});
  const localTargets=await sdk.listLocalTargets("chromium-cdp-browser");
  assert.ok(localTargets.some(item=>item.adapterId==="chromium-cdp-browser"&&item.pageOrigin===origin));
  assert.doesNotMatch(JSON.stringify(localTargets),/PRIVATE|private-path|private-query/);
  await assert.rejects(sdk.listLocalTargets("touchpoint-native-desktop"),{code:"http_error",status:503});
  const outsiderSdk=createStructuralContextClient({origin:local,auth:{kind:"development",actorId:"fixture_outsider"}});
  await assert.rejects(outsiderSdk.listLocalTargets("chromium-cdp-browser"),{code:"http_error",status:403});
  console.log("PASS public typed SDK enumerates actual selected local Chromium target, owner-only, no labels or native auto activation");
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:executable});
  const ctx=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  let holdPost=false, spoofCatalog=false, spoofTarget=false, spoofControl=false, held, release;
  await ctx.route("**/*",async route=>{
    const req=route.request(),url=req.url();
    if(!url.startsWith(local+"/")){errors.push("unexpected external destination");return route.abort()}
    const path=new URL(url).pathname;calls.push({method:req.method(),path,body:req.method()==="POST"?req.postDataJSON():null});
    if(spoofControl&&path==="/api/environment/context/observe"){
      spoofControl=false;const resp=await route.fetch();assert.equal(resp.status(),200);
      const value=await resp.json();assert.ok(value.context.controlStates.entries.length);value.context.controlStates.entries[0].checked="PRIVATE-CONTROL-FIXTURE";
      await resp.dispose();return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(value)});
    }
    if(spoofTarget&&path==="/api/environment/context/observe"){
      spoofTarget=false;const resp=await route.fetch();assert.equal(resp.status(),200);
      const value=await resp.json();assert.ok(value.context.targetState);value.context.targetState.environmentId="PRIVATE-TARGET-FIXTURE";
      await resp.dispose();return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(value)});
    }
    if(spoofCatalog&&path==="/api/environment/context/observe"){
      spoofCatalog=false;const resp=await route.fetch();assert.equal(resp.status(),200);
      const value=await resp.json();value.context.elementCatalog.entries[0].role="PRIVATE-ROLE-FIXTURE";
      await resp.dispose();return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(value)});
    }
    if(holdPost&&path==="/api/environment/context/observe"){
      holdPost=false;const resp=await route.fetch();held?.();
      await new Promise(resolve=>release=resolve);
      try{await route.fulfill({response:resp})}catch{}finally{await resp.dispose()}
      return;
    }
    return route.continue();
  });
  const page=await ctx.newPage();page.setDefaultTimeout(15000);page.on("pageerror",e=>errors.push(e.message));
  const screen=page.locator("#screen"),dialog=page.getByRole("dialog",{name:"Yerel ortam gözlemi"});
  const adapter=dialog.getByLabel("Ortam türü"),target=dialog.getByLabel("Listelenen yerel hedef"),list=dialog.getByRole("button",{name:"Yerel hedefleri listele"}),observe=dialog.getByRole("button",{name:"Tek gözlem al"}),status=dialog.locator(".direct-context-status"),result=dialog.getByLabel("Yerel yapısal gözlem sonucu");
  const observationCalls=()=>calls.filter(c=>c.path==="/api/environment/context/observe");
  const listCalls=()=>calls.filter(c=>c.path==="/api/browser/targets"||c.path==="/api/desktop/targets");
  async function connect(actor){
    await page.locator("#settings").click();await page.locator("#actor").fill(actor);await page.locator("#connect").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    await page.locator("#home").click();
  }
  async function open(){
    await screen.getByRole("button",{name:"Ortam Algısı"}).click();await dialog.waitFor();
  }
  async function chooseBrowser(){
    await adapter.selectOption("chromium-cdp-browser");await list.click();
    await page.waitForFunction(()=>document.querySelector(".direct-context-status").textContent.includes("yerel hedef listelendi"));
    const choices=await target.locator("option").evaluateAll(options=>options.map(o=>({value:o.value,label:o.textContent})));
    assert.equal(choices[0].value,"");
    const match=choices.find(o=>o.label.includes(origin));
    assert.ok(match);assert.ok(!JSON.stringify(choices).includes("private-path"));assert.ok(!JSON.stringify(choices).includes("PRIVATE-TITLE"));
    await target.selectOption(match.value);return match.value;
  }
  await page.goto(local);await connect("user_owner");
  const beforeOpen=listCalls().length;await open();
  assert.equal(listCalls().length,beforeOpen);assert.equal(observationCalls().length,0);
  assert.equal(await observe.isDisabled(),true);
  const chosen=await chooseBrowser();
  assert.equal(listCalls().length,beforeOpen+1);assert.equal(observationCalls().length,0);
  await observe.click();await page.waitForFunction(()=>document.querySelector(".direct-context-result").textContent.includes("İlk örnek"));
  assert.equal(observationCalls().length,1);assert.equal(listCalls().length,beforeOpen+2);
  assert.deepEqual(observationCalls()[0].body,{adapterId:"chromium-cdp-browser",environmentId:chosen,diagnoseElementIds:[]});
  assert.match(await result.textContent(),/Gözlem kaydı: .+ · \d{4}-\d{2}-\d{2}T.+Z · sıra 1/);
  assert.match(await result.textContent(),/Seçili öğe koordinatı\/çerçevesi: bu yanıtta geometri yok; bilinmiyor\./);
  assert.match(await result.textContent(),/bağımsız kanıt veya başarı doğrulaması değildir/);
  assert.doesNotMatch(await result.textContent(),/PRIVATE|private-path|private-query/);
  console.log("PASS explicit discovery, real target choice, fresh exact target, first structural baseline with no titles or labels");
  await observed.evaluate(()=>{document.querySelector("#test").style.left="180px";});
  await observe.click();
  await page.waitForFunction(()=>document.querySelector(".direct-context-result").textContent.includes("değişti")&&document.querySelector(".direct-context-result").textContent.includes("konum/boyut"));
  assert.equal(observationCalls().length,2);assert.doesNotMatch(await result.textContent(),/PRIVATE|private-path|private-query/);
  if(output)await page.screenshot({path:join(output,"direct-context-real.png")});
  const opaqueId=(await result.textContent()).match(/cdp:[a-f0-9]{64}/)?.[0];
  assert.ok(opaqueId);
  await dialog.getByText("İsteğe bağlı eleman tanısı",{exact:true}).click();
  const diagnose=dialog.getByLabel("Opak eleman kimlikleri (her satırda bir)");
  await diagnose.fill(opaqueId+"\n"+opaqueId);
  await observe.click();
  assert.equal(observationCalls().length,2);
  await diagnose.fill(opaqueId);
  await dialog.getByLabel("Yalnız seçili elemanların farklarını göster").check();
  await observe.click();await page.waitForFunction(()=>document.querySelector(".direct-context-result").textContent.includes("çerçeve içinde"));
  assert.deepEqual(observationCalls()[2].body.diagnoseElementIds,[opaqueId]);
  assert.deepEqual(observationCalls()[2].body.deltaElementIds,[opaqueId]);
  console.log("PASS duplicate diagnosis rejected before dispatch, exact selected opaque ID yields a scoped diagnosis and delta");
  await dialog.getByRole("button",{name:"Karşılaştırma tabanını sıfırla"}).click();
  await page.waitForFunction(()=>document.querySelector(".direct-context-result").textContent.includes("tabanı sıfırlandı"));
  await observe.click();await page.waitForFunction(()=>document.querySelector(".direct-context-result").textContent.includes("İlk örnek"));
  console.log("PASS actual CDP geometry delta after fixture movement and explicit reset creates a new baseline");
  await observed.goto(otherOrigin+"/new");await observe.click();
  await page.waitForFunction(()=>document.querySelector(".direct-context-status").textContent.includes("kökeni değişti"));
  assert.equal(observationCalls().length,4);assert.equal(await target.inputValue(),"");assert.equal(await observe.isDisabled(),true);
  console.log("PASS changed origin clears stale target and does not dispatch observation");
  await adapter.selectOption("touchpoint-native-desktop");await list.click();
  await page.waitForFunction(()=>document.querySelector(".direct-context-status").textContent.includes("hazır değil"));
  assert.equal(await observe.isDisabled(),true);assert.equal(observationCalls().length,4);
  console.log("PASS disabled native adapter is explained and no observation sent");
  // Return to owned page, hold a real observation response after dispatch,
  // then close the modal; late output may not appear in a reopened dialog.
  await observed.goto(origin+"/again");await adapter.selectOption("chromium-cdp-browser");await chooseBrowser();
  let responseHeld;const heldPromise=new Promise(resolve=>responseHeld=resolve);held=responseHeld;holdPost=true;
  await observe.click();await Promise.race([heldPromise,wait(15000).then(()=>{throw Error("observation response not held")})]);
  await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});
  release?.();await open();
  assert.equal(await target.inputValue(),"");assert.equal(await observe.isDisabled(),true);
  assert.equal(await result.textContent(),"Henüz gözlem alınmadı.");
  await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
  console.log("PASS closure clears selected target and late held observation cannot repopulate a new dialog");
  await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("light");
  await page.locator("#rooms-page").click();
  await screen.locator(".roomrow button").filter({hasText:"Genel İş Birliği Odası"}).first().click();
  await page.waitForFunction(()=>document.querySelector("#screen").getAttribute("aria-label")==="Oda yönetimi");
  await page.setViewportSize({width:320,height:800});
  await screen.getByRole("button",{name:"Ortamı incele",exact:true}).click();await dialog.waitFor();
  assert.equal(await adapter.evaluate(el=>el===document.activeElement),true);
  assert.equal(await page.locator("body").evaluate(el=>el.classList.contains("light")),true);
  assert.equal(await dialog.evaluate(el=>el.getBoundingClientRect().width<=320&&el.scrollWidth<=el.clientWidth+1),true);
  assert.equal(await dialog.getByRole("button",{name:"Kapat",exact:true}).evaluate(el=>getComputedStyle(el).whiteSpace),"nowrap");
  assert.equal(await observe.isDisabled(),true);
  if(output)await page.screenshot({path:join(output,"direct-context-mobile-light.png")});
  await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
  await page.setViewportSize({width:1280,height:900});
  console.log("PASS direct room entry, keyboard focus, light 320px dialog and no automatic observation");
  await page.locator("#home").click();await open();const catalogTarget=await chooseBrowser();
  const discover=dialog.getByRole("button",{name:"Yapısal öğeleri keşfet"}),catalog=dialog.getByLabel("Gözlenen yapısal öğe");
  assert.equal(observationCalls().length,5);assert.equal(await catalog.isDisabled(),true);
  await discover.click();await status.getByText(/Öğe kataloğu doğrulandı/).waitFor();
  assert.equal(observationCalls().length,6);
  assert.deepEqual(observationCalls()[5].body,{adapterId:"chromium-cdp-browser",environmentId:catalogTarget,elementCatalogLimit:64,deltaElementIds:[]});
  const buttonChoice=(await catalog.locator("option").evaluateAll(items=>items.map(o=>({value:o.value,label:o.textContent})))).find(item=>item.label.includes("Düğme"));
  assert.ok(buttonChoice);assert.doesNotMatch(await dialog.textContent(),/PRIVATE|private-path|private-query/);
  await catalog.selectOption(buttonChoice.value);
  await dialog.getByRole("button",{name:"Tanıya ekle"}).click();
  assert.equal(await dialog.locator("#direct-context-elements").inputValue(),buttonChoice.value);
  assert.equal(observationCalls().length,6,"selecting catalog item must not observe automatically");
  await observe.click();await result.getByText(/çerçeve içinde/).waitFor();
  assert.deepEqual(observationCalls()[6].body.diagnoseElementIds,[buttonChoice.value]);
  assert.deepEqual(observationCalls()[6].body.deltaElementIds,[buttonChoice.value]);
  if(output)await page.screenshot({path:join(output,"direct-context-catalog.png")});
  console.log("PASS real UI explicitly discovers opaque roles and selects element for exact diagnosis without extra probe");
  spoofCatalog=true;await discover.click();await status.getByText(/Yerel istek doğrulanamadı/).waitFor();
  assert.equal(observationCalls().length,8);assert.equal(await catalog.isDisabled(),true);
  assert.doesNotMatch(await dialog.textContent(),/PRIVATE-ROLE-FIXTURE/);
  await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});
  console.log("PASS mismatched catalog role is rejected without disclosing arbitrary text or retry");
  // Target-only UI on the same real browser, now with an empty page.
  await observed.setContent("<!doctype html><title>PRIVATE-EMPTY-TARGET</title><body></body>");
  const cdp=await observed.context().newCDPSession(observed);
  await cdp.send("Emulation.setDeviceMetricsOverride",{width:800,height:600,deviceScaleFactor:1,mobile:false});
  await open();const stateTarget=await chooseBrowser(),targetOnly=dialog.getByLabel("Yalnız hedef boyutu ve pencere durumu");
  await targetOnly.check();assert.equal(observationCalls().length,8);assert.ok(await discover.isDisabled());
  await observe.click();await result.getByText(/800 × 600 CSS piksel/).waitFor();
  assert.deepEqual(observationCalls()[8].body,{adapterId:"chromium-cdp-browser",environmentId:stateTarget,includeTargetState:true,deltaElementIds:[],diagnoseElementIds:[]});
  await cdp.send("Emulation.setDeviceMetricsOverride",{width:900,height:700,deviceScaleFactor:1,mobile:false});
  await observe.click();await result.getByText(/900 × 700 CSS piksel/).waitFor();
  assert.equal(observationCalls().length,10);assert.doesNotMatch(await dialog.textContent(),/PRIVATE-EMPTY-TARGET/);
  if(output)await page.screenshot({path:join(output,"direct-context-target-size.png")});
  spoofTarget=true;await observe.click();await status.getByText(/Yerel istek doğrulanamadı/).waitFor();
  assert.equal(observationCalls().length,11);assert.doesNotMatch(await dialog.textContent(),/PRIVATE-TARGET-FIXTURE/);
  await cdp.detach();await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});
  console.log("PASS real target-only UI on empty page, 800x600 to 900x700 CSS viewport; wrong target response denied, explicit observations only");
  // Real checkbox state, selected from structural catalog through explicit UI.
  await observed.setContent('<!doctype html><label><input id="fixture-check" type="checkbox">PRIVATE-CHECKBOX-LABEL</label>');
  await open();const controlTarget=await chooseBrowser();
  await discover.click();await status.getByText(/Öğe kataloğu doğrulandı/).waitFor();
  const checkChoice=(await catalog.locator("option").evaluateAll(items=>items.map(o=>({value:o.value,label:o.textContent})))).find(item=>item.label.includes("Onay kutusu"));
  assert.ok(checkChoice);await catalog.selectOption(checkChoice.value);await dialog.getByRole("button",{name:"Tanıya ekle"}).click();
  await dialog.getByLabel("Seçili kontrollerin işaret durumunu da göster").check();assert.equal(observationCalls().length,12);
  await observe.click();await result.getByText(/işaretsiz\/kapalı/).waitFor();
  assert.deepEqual(observationCalls()[12].body,{adapterId:"chromium-cdp-browser",environmentId:controlTarget,diagnoseElementIds:[checkChoice.value],deltaElementIds:[checkChoice.value],controlStateElementIds:[checkChoice.value]});
  await observed.locator("#fixture-check").check();await observe.click();await result.getByText(/işaretli\/açık/).waitFor();
  assert.equal(observationCalls().length,14);assert.doesNotMatch(await dialog.textContent(),/PRIVATE-CHECKBOX-LABEL/);
  if(output)await page.screenshot({path:join(output,"direct-context-control-state.png")});
  spoofControl=true;await observe.click();await status.getByText(/Yerel istek doğrulanamadı/).waitFor();
  assert.equal(observationCalls().length,15);assert.doesNotMatch(await dialog.textContent(),/PRIVATE-CONTROL-FIXTURE/);
  await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});
  console.log("PASS real checkbox chosen by opaque catalog ID; false to true AX state, malformed state rejected without leaking label or extra observation");
  await connect("fixture_outsider");
  const deniedContextButton=page.locator("#screen").getByRole("button",{name:"Ortam Algısı",exact:true});
  assert.equal(await deniedContextButton.isDisabled(),true);
  const beforeDeniedContext=calls.length;await deniedContextButton.evaluate(el=>el.click());
  assert.equal(await page.locator("dialog.direct-context-dialog").count(),0);
  assert.equal(calls.length,beforeDeniedContext,"non-owner cannot enumerate targets or create a context dialog");
  assert.equal(observationCalls().length,15);
  assert.deepEqual(errors,[]);
  console.log("PASS separate non-owner is denied before any observation, no raw errors or external requests");
}finally{
  if(browser)await browser.close();
  if(observedBrowser)await observedBrowser.close().catch(()=>{});
  if(child.exitCode===null){child.kill("SIGTERM");for(let i=0;i<40&&child.exitCode===null;i++)await wait(100);if(child.exitCode===null)child.kill("SIGKILL")}
  if(acpManager&&mcpManager)await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  await close(server);await close(fixture);await close(other);
  await rm(profile,{recursive:true,force:true});
}
