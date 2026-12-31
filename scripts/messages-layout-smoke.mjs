/** Normal message empty-state and experimental-link layout; local Chromium only. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdirSync } from "node:fs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_MESSAGES_LAYOUT_OUTPUT;
if(!mod||!isAbsolute(mod)||!exe||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit local loopback Chromium fixture required.");
if(output)mkdirSync(output,{recursive:true});
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin="http://127.0.0.1:"+server.address().port;let browser;const external=[],writes=[],errors=[],measures=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 for(const {width,height} of [{width:390,height:844},{width:1440,height:900}])for(const theme of ["dark","light"]){
  const context=await browser.newContext({viewport:{width,height},colorScheme:theme,serviceWorkers:"block"});
  await context.route("**/*",async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin){external.push(url.href);return route.abort()}if(req.method()!=="GET"){writes.push(req.method()+" "+url.pathname);return route.abort()}return route.continue()});
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));await page.goto(origin+"/messages");
  await page.waitForFunction(()=>document.querySelector("#theme")&&document.querySelector("#log .empty"));
  await page.locator("#theme").selectOption(theme);await page.waitForFunction(v=>document.body.classList.contains("light")===(v==="light"),theme);
  assert.equal(await page.locator("#log .empty strong").textContent(),"Bir odayla başlayın");
  assert.match(await page.locator("#log .empty span").textContent(),/Mevcut bir davet koduyla katılabilir veya yeni bir oda açabilirsiniz/);
  const experimental=page.locator("#other-room-types");assert.equal(await experimental.locator("summary").textContent(),"Diğer oda türleri · deneysel");assert.equal(await experimental.evaluate(el=>el.open),false);
  const links=experimental.locator("a");assert.equal(await links.count(),3);
  for(const link of await links.all()){assert.equal(await link.getAttribute("target"),"_blank");assert.match(await link.getAttribute("rel"),/noopener/)}
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,"no horizontal overflow");
  const before=await page.evaluate(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}};return {viewport:{w:innerWidth,h:innerHeight},document:{w:document.documentElement.scrollWidth,h:document.documentElement.scrollHeight},directory:rect("#directory"),chat:rect("#chat"),experimental:rect("#other-room-types"),emptyActions:rect(".empty-actions")}});
  const open=page.getByRole("button",{name:"Oda aç",exact:true}).last();await open.click();await page.locator("#setup").waitFor({state:"visible"});assert.equal(await page.locator("#setup-title").textContent(),"Oda aç");await page.waitForFunction(()=>document.activeElement?.id==="label");assert.equal(await page.context().pages().length,1);
  await page.getByRole("button",{name:"Kapat"}).click();await page.locator("#setup").waitFor({state:"hidden"});assert.equal(await page.evaluate(()=>document.activeElement.textContent.trim()),"Oda aç","close returns focus to the initiating CTA");
  await page.getByRole("button",{name:"Davete katıl",exact:true}).last().click();await page.locator("#setup").waitFor({state:"visible"});assert.equal(await page.locator("#setup-title").textContent(),"Davete katıl");await page.waitForFunction(()=>document.activeElement?.id==="origin");await page.getByRole("button",{name:"Kapat"}).click();await page.locator("#setup").waitFor({state:"hidden"});assert.equal(await page.evaluate(()=>document.activeElement.textContent.trim()),"Davete katıl","join dialog restores CTA focus");
  const summary=experimental.locator("summary");await summary.focus();await page.keyboard.press("Enter");assert.equal(await experimental.evaluate(el=>el.open),true);assert.equal(await summary.evaluate(el=>el===document.activeElement),true,"keyboard toggle keeps focus on the summary");
  // Native details keeps focus on its summary; all three destinations remain explicit separate tabs.
  assert.equal(await page.evaluate(()=>document.activeElement?.closest("details")?.id),"other-room-types");await page.keyboard.press("Enter");assert.equal(await experimental.evaluate(el=>el.open),false);assert.equal(await page.context().pages().length,1);
  await page.evaluate(()=>document.activeElement?.blur());
  measures.push({width,theme,...before});if(output)await page.screenshot({path:join(output,`messages-${width}-${theme}.png`),fullPage:true});
  await context.close();
 }
 assert.deepEqual(external,[]);assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,measures,externalRequests:external.length,nonGetRequests:writes.length,pageErrors:errors.length}));
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
