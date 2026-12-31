/** Actual empty local messages/group UI: keyboard and first-use guidance only.
 * No peer creation, invite use, credentials, live signaling or external network. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdir} from "node:fs/promises";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_EMPTY_MESSAGES_UI_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||
   (output&&!isAbsolute(output)))throw Error("Explicit disposable Chromium fixture required");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
let browser;const external=[],writes=[],errors=[];
const activeId=page=>page.evaluate(()=>document.activeElement?.id);
const noOverflow=page=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
try{
  if(output)await mkdir(output,{recursive:true});
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
  async function open(path,width,trust=false){
    const context=await browser.newContext({viewport:{width,height:840},serviceWorkers:"block"});
    await context.route("**/*",route=>{
      const r=route.request();
      if(new URL(r.url()).origin!==origin){external.push("external");return route.abort();}
      if(r.method()!=="GET"){writes.push(r.method());return route.abort();}
      return route.continue();
    });
    if(trust)await context.addInitScript(()=>localStorage.setItem("uap.messaging.trusted-origin.v1","https://fixture.invalid"));
    const page=await context.newPage();page.on("pageerror",()=>errors.push("pageerror"));
    await page.goto(origin+path);
    await page.locator("#origin-settings").getAttribute("aria-label"); // wait for module initialization below
    await page.waitForFunction(()=>document.querySelector("#origin-settings")?.getAttribute("aria-label")?.includes("sinyal adresi"));
    if(path==="/messages-group")await page.waitForFunction(()=>document.querySelector("#create")?.textContent.includes("Davet oluştur"));
    else await page.waitForFunction(()=>document.querySelector("#rooms")?.textContent.includes("Henüz bir oda açmadınız"));
    return {context,page};
  }
  async function enter(page,opener,expected){
    await page.locator("#"+opener).focus();await page.keyboard.press("Enter");await page.locator("#setup").waitFor();
    await page.waitForFunction(expected=>document.activeElement?.id===expected,expected);
    assert.equal(await activeId(page),expected);
    assert.equal(await page.locator("#setup").evaluate(el=>el.contains(document.activeElement)),true);
  }
  async function escape(page,opener){
    await page.keyboard.press("Escape");await page.locator("#setup").waitFor({state:"hidden"});
    assert.equal(await activeId(page),opener);
    await page.waitForFunction(()=>document.querySelector("#guest-code")?.value===""&&document.querySelector("#token")?.value==="");
    assert.equal(await page.locator("#guest-code").inputValue(),"");
    assert.equal(await page.locator("#token").inputValue(),"");
  }
  const clean=await open("/messages",1280);
  assert.equal(await clean.page.locator("#create").innerText(),"Oda aç");
  assert.equal(await clean.page.locator("#join").innerText(),"Davete katıl");
  await enter(clean.page,"create","label");
  assert.equal(await clean.page.locator("label[for=token]").innerText(),"Tek kullanımlık oda açma kodu");
  assert.match(await clean.page.locator("#owner-fields").innerText(),/global operatör anahtarı değildir/i);
  await escape(clean.page,"create");
  await enter(clean.page,"join","origin");
  assert.equal(await clean.page.locator("#setup-title").innerText(),"Davete katıl");
  assert.equal(await clean.page.locator("#start").innerText(),"Davete katıl");
  assert.ok(await clean.page.locator("#origin-field").isVisible());
  assert.ok(await clean.page.locator("#room-name-field").isHidden());
  assert.match(await clean.page.locator("#origin-role-help").innerText(),/ayrıca doğrulayın/);
  await clean.page.locator("#start").click();
  assert.match(await clean.page.locator("#origin").evaluate(el=>el.validationMessage),/Doğruladığınız HTTPS sinyal adresini girin/);
  assert.equal(await activeId(clean.page),"origin");
  await clean.page.locator("#origin").fill("http://untrusted.fixture.invalid");
  await clean.page.locator("#start").click();
  assert.match(await clean.page.locator("#guest-code").evaluate(el=>el.validationMessage),/Oda sahibinin size verdiği özel davet kodunu girin/);
  await clean.page.locator("#guest-code").fill("synthetic-invalid-fixture");await clean.page.locator("#start").click();
  assert.match(await clean.page.locator("#origin").evaluate(el=>el.validationMessage),/Yalnızca doğruladığınız HTTPS origin adresini girin/);
  assert.equal(await clean.page.locator("#setup").isVisible(),true);
  await escape(clean.page,"join");
  await clean.context.close();

  const trusted=await open("/messages",320,true);
  await enter(trusted.page,"join","guest-code");
  assert.ok(await trusted.page.locator("#room-name-field").isHidden());
  assert.ok(await trusted.page.locator("#origin-field").isHidden());
  assert.ok(await trusted.page.locator("#guest-fields").isVisible());
  // Real keyboard focus remains on the visible, labeled invite textarea.
  assert.equal(await trusted.page.locator("#guest-code").evaluate(el=>el.labels[0]?.textContent),"Oda sahibinin verdiği özel davet kodu");
  if(output)await trusted.page.screenshot({path:join(output,"trusted-join-focused-320.png")});
  await escape(trusted.page,"join");
  assert.ok(await trusted.page.locator("#message").isDisabled());assert.ok(await trusted.page.locator("#send").isDisabled());
  const before=await noOverflow(trusted.page);assert.equal(before,true);
  await trusted.page.locator("#theme").selectOption("light");
  assert.ok(await trusted.page.locator("body").evaluate(el=>el.classList.contains("light")));
  await enter(trusted.page,"join","guest-code");await escape(trusted.page,"join");
  assert.equal(await noOverflow(trusted.page),true);
  await trusted.context.close();

  for(const width of [320,1280]){
    const {context,page}=await open("/messages-group",width);
    assert.equal(await page.locator("#directory").getByText("Henüz davet edilen misafir yok.",{exact:true}).count(),1);
    assert.match(await page.locator("#directory").innerText(),/Bu ekran oda sahibi içindir/);
    const back=page.getByRole("link",{name:"Mesajlaşmayı ayrı sekmede aç"});
    assert.equal(await back.getAttribute("href"),"/messages");
    assert.equal(await back.getAttribute("target"),"_blank");
    const hint=page.locator("#targets");
    assert.equal(await hint.getAttribute("role"),"status");
    assert.match(await hint.innerText(),/Henüz alıcı yok\. Önce Davet oluştur/);
    assert.equal(await page.locator("#message").getAttribute("aria-describedby"),"targets");
    for(const id of ["message","send","leave"])assert.ok(await page.locator("#"+id).isDisabled());
    assert.ok(await page.locator("#create").isEnabled());
    for(const theme of ["dark","light"]){
      assert.equal(await noOverflow(page),true);
      assert.ok(await hint.isVisible());
      if(output)await page.screenshot({path:join(output,"group-empty-"+width+"-"+theme+".png"),fullPage:true});
      await enter(page,"create","label");await escape(page,"create");
      await page.locator("#theme").selectOption(theme);
    }
    await context.close();
  }
  assert.deepEqual(external,[]);assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  console.log("PASS actual empty pair/group Chromium: trusted invite code initial focus and Escape restoration; untrusted/owner form focus unchanged; honest group empty recipient/owner/guest guidance; disabled controls remain blocked; light/dark 320/1280 no horizontal overflow; zero external/non-GET/page errors.");
}finally{
  await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
