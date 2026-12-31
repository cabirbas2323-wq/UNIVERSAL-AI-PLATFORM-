/** Same-origin normal dashboard/message theme preference and safe storage fallback. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdirSync} from "node:fs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_THEME_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required");
if(output)mkdirSync(output,{recursive:true});
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin="http://127.0.0.1:"+server.address().port;let browser;const errors=[],external=[],requests=[];
const light=page=>page.locator("body").evaluate(el=>el.classList.contains("light"));
async function savedTheme(page){return page.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open("uap-appearance",1);r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,tx=db.transaction("preferences","readonly"),q=tx.objectStore("preferences").get("theme");tx.oncomplete=()=>{db.close();resolve(q.result)};tx.onerror=()=>reject(tx.error)}}));}
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:"dark",serviceWorkers:"block"});
 await context.route("**/*",async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin){external.push(url.href);return route.abort()}requests.push([req.method(),url.pathname]);return route.continue()});
 const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
 await page.goto(origin+"/");await page.locator("#settings").click();assert.equal(await page.locator("#theme-choice").inputValue(),"system");assert.equal(await light(page),false);
 await page.locator("#theme-choice").selectOption("light");
 await page.waitForFunction(()=>document.body.classList.contains("light"));assert.equal(await savedTheme(page),"light");
 await page.evaluate(()=>localStorage.setItem("uap.messaging.trusted-origin.v1","https://signal.example"));
 await page.locator("#messages-link").click();await page.waitForURL("**/messages");assert.equal(context.pages().length,1);
 await page.waitForFunction(()=>document.body.classList.contains("light"));assert.equal(await page.locator("#theme").inputValue(),"light");
 assert.equal(await page.locator("#connection").textContent(),"P2P bekliyor");
 await page.locator("#theme").selectOption("dark");await page.waitForFunction(()=>!document.body.classList.contains("light"));
 assert.equal(await savedTheme(page),"dark");assert.equal(await page.locator("#connection").textContent(),"P2P bekliyor");
 await page.reload();await page.waitForFunction(()=>!document.body.classList.contains("light"));assert.equal(await page.locator("#theme").inputValue(),"dark");
 await page.getByRole("link",{name:"Ana Ekran",exact:true}).click();await page.waitForURL(origin+"/");await page.waitForFunction(()=>!document.body.classList.contains("light"));
 await page.getByRole("button",{name:"Odalar",exact:true}).click();await page.waitForURL(origin+"/#rooms");await page.waitForFunction(()=>document.body.dataset.view==="rooms");assert.equal(await light(page),false);
 await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("system");
 await page.emulateMedia({colorScheme:"light"});await page.waitForFunction(()=>document.body.classList.contains("light"));
 await page.emulateMedia({colorScheme:"dark"});await page.waitForFunction(()=>!document.body.classList.contains("light"));
 await page.locator("#messages-link").click();await page.waitForURL("**/messages");await page.waitForFunction(()=>!document.body.classList.contains("light"));
 await page.emulateMedia({colorScheme:"light"});await page.waitForFunction(()=>document.body.classList.contains("light"));
 assert.equal(await page.locator("#theme").inputValue(),"system");assert.equal(await savedTheme(page),"system");
 const localState=await page.evaluate(()=>localStorage.getItem("uap.messaging.trusted-origin.v1"));assert.equal(localState,"https://signal.example");
 const keys=await page.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open("uap-appearance",1);r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,tx=db.transaction("preferences","readonly"),q=tx.objectStore("preferences").getAllKeys();tx.oncomplete=()=>{db.close();resolve(q.result)};tx.onerror=()=>reject(tx.error)}}));
 assert.deepEqual(keys,["theme"],"The shared preference database contains only the appearance key");
 for(const width of [320,390,1440]){
   await page.setViewportSize({width,height:900});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,`normal messaging should fit ${width}px`);
   assert.equal(await page.locator("#theme").isVisible(),true);
   assert.ok(await page.evaluate(()=>{const e=document.querySelector("#theme"),s=getComputedStyle(e),rgb=v=>v.match(/[\d.]+/g).slice(0,3).map(Number).map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4}),l=v=>{const [r,g,b]=rgb(v);return .2126*r+.7152*g+.0722*b},a=l(s.color),b=l(s.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5&&s.borderTopColor!=="rgba(0, 0, 0, 0)"}),"theme control text contrast >= 4.5:1 and a visible border");
   await page.locator("#theme").focus();assert.equal(await page.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle),"solid");
   if(output)await page.screenshot({path:join(output,`shared-theme-messages-${width}.png`)});
 }
 console.log("PASS same-origin dashboard ↔ messages: explicit light/dark/system preference, persistent reload, OS color changes, same-tab navigation, 320/390/1440 fit, visible keyboard focus, theme-only IndexedDB key and unchanged trusted-origin/P2P state");
 await context.close();
 const blocked=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"});
 await blocked.addInitScript(()=>Object.defineProperty(indexedDB,"open",{value:()=>{throw new Error("fixture denied storage")}}));
 await blocked.route("**/*",async route=>{const url=new URL(route.request().url());if(url.origin!==origin){external.push(url.href);return route.abort()}return route.continue()});
 const fallback=await blocked.newPage();fallback.on("pageerror",e=>errors.push(e.message));
 await fallback.goto(origin+"/#settings");await fallback.waitForFunction(()=>document.querySelector("#theme-notice")?.textContent.includes("Tema bu sekmede geçerli"));
 await fallback.locator("#theme-choice").selectOption("light");await fallback.waitForFunction(()=>document.body.classList.contains("light")&&document.querySelector("#theme-notice").textContent.includes("Kaydedilemedi"));
 await fallback.locator("#messages-link").click();await fallback.waitForURL("**/messages");
 await fallback.waitForFunction(()=>document.querySelector("#theme-status")?.textContent.includes("kayıtlı tercih okunamadı"));
 await fallback.locator("#theme").selectOption("dark");assert.equal(await light(fallback),false);
 await fallback.waitForFunction(()=>document.querySelector("#theme-status").textContent.includes("kaydedilemedi"));
 assert.equal(await fallback.locator("#connection").textContent(),"P2P bekliyor");
 console.log("PASS storage denial: both normal pages use a safe temporary theme, state the save failure, and do not touch P2P");
 await blocked.close();assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 assert.equal(requests.some(([method,path])=>method!=="GET"&&path.startsWith("/api/")),false,"Theme changes do not call local APIs");
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
