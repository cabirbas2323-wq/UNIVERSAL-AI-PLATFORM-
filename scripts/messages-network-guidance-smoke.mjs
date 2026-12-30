/** Actual local Chromium setup UI only: no Worker, TURN, account or invite. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdirSync} from "node:fs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,out=process.env.UAP_NETWORK_GUIDE_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(out&&!isAbsolute(out)))throw Error("Explicit local fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port;
let browser;const errors=[],writes=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 if(out)mkdirSync(out,{recursive:true});
 for(const [name,path,opener,width] of [["pair","/messages","#create",1280],["guest","/messages","#join",390],["group","/messages-group","#create",390]]){
  const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:"block"});
  await context.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){errors.push("external");return route.abort();}
    if(req.method()!=="GET")writes.push(req.method());
    return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",()=>errors.push("pageerror"));
  await page.goto(origin+path);await page.locator(opener).click();const dialog=page.locator("#setup");await dialog.waitFor();
  const mode=dialog.locator("#ice-mode"),help=dialog.locator("#ice-mode-explanation"),fields=dialog.locator("#ice-server-fields");
  assert.equal(await mode.inputValue(),"host-only");
  assert.match(await help.textContent(),/dış bağlantı servisi kullanılmaz/);assert.ok(await fields.isHidden());
  await mode.selectOption("direct-preferred");
  assert.match(await help.textContent(),/kendi STUN adresiniz/);assert.ok(await fields.isVisible());
  assert.ok(await dialog.locator("#stun-url-label").isVisible());assert.equal(await dialog.locator("#turn-url").evaluate(n=>n.required),false);
  await mode.selectOption("relay-only");
  assert.match(await help.textContent(),/zorunludur/);assert.ok(await dialog.locator("#stun-url-label").isHidden());
  assert.ok(await dialog.locator("#stun-url").isHidden());
  for(const id of ["turn-url","turn-user","turn-secret","turn-expiry"])assert.equal(await dialog.locator("#"+id).evaluate(n=>n.required),true);
  if(out)await page.screenshot({path:join(out,name+"-relay-only.png")});
  await mode.selectOption("host-only");assert.ok(await fields.isHidden());
  for(const id of ["turn-url","turn-user","turn-secret","turn-expiry"])assert.equal(await dialog.locator("#"+id).evaluate(n=>n.required),false);
  assert.match(await help.textContent(),/Farklı ağlarda bağlantı garanti değildir/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await dialog.locator("#cancel").click();await dialog.waitFor({state:"hidden"});
  await context.close();
  console.log("PASS actual "+name+" dialog: default local, direct help, relay required/label hidden, no network action");
 }
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 console.log("PASS zero non-GET requests, external routes, browser errors; no invite, Worker or TURN");
}finally{
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
 server.closeAllConnections();await new Promise(r=>server.close(r));
}
