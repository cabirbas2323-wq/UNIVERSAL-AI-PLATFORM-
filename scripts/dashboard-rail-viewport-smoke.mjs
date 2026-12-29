/** Actual synthetic browser viewport navigation; no provider, external page or user profile. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_RAIL_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated Chromium fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const owner="rail-fixture-owner",ws=store.createWorkspace("Synthetic viewport room",owner);
store.createRoom(ws.workspaceId,owner,"Synthetic child");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const origin="http://127.0.0.1:"+server.address().port;
let browser;const errors=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.route("**/*",r=>{if(!r.request().url().startsWith(origin+"/")){errors.push("external");return r.abort();}return r.continue();});
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 await page.goto(origin+"/#settings");await page.locator("#actor").fill(owner);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await page.locator("#rooms-page").click();await page.locator("#screen").getByRole("button",{name:/Synthetic viewport room/}).click();
 const dimensions=()=>page.evaluate(()=>{
  const rail=document.querySelector("#rail"),brand=rail.querySelector(".brand"),s=rail.querySelector("#signals"),settings=rail.querySelector("#settings");
  const rr=rail.getBoundingClientRect(),b=brand.getBoundingClientRect(),sr=s.getBoundingClientRect(),st=settings.getBoundingClientRect();
  return {viewport:[innerWidth,innerHeight],scrollTop:rail.scrollTop,scrollHeight:rail.scrollHeight,clientHeight:rail.clientHeight,
   overflowY:getComputedStyle(rail).overflowY,brandTop:b.top,brandBottom:b.bottom,railTop:rr.top,railBottom:rr.bottom,signalsTop:sr.top,signalsVisible:s.getClientRects().length>0,settingsBottom:st.bottom,brandFullyVisible:b.top>=rr.top-.5&&b.bottom<=rr.bottom+.5};
 });
 const desktopBefore=await dimensions();
 // A rail that fits must not be independently scrollable just because its
 // decorative planet extends past the lower edge of the viewport.
 await page.locator("#rail").evaluate(el=>el.scrollTop=10000);
 const desktopAfter=await dimensions();
 if(output)await page.screenshot({path:join(output,"rail-desktop.png")});
 console.log(JSON.stringify({desktopBefore,desktopAfter}));
 const baseline=process.env.UAP_RAIL_BASELINE==="1";
 if(!baseline){assert.equal(desktopAfter.scrollTop,0);assert.equal(desktopAfter.scrollHeight,desktopAfter.clientHeight);assert.ok(desktopAfter.brandFullyVisible);}
 await page.setViewportSize({width:1024,height:500});
 const shortBefore=await dimensions();
 await page.locator("#settings").focus();
 const shortAfter=await dimensions();
 if(output)await page.screenshot({path:join(output,"rail-short.png")});
 console.log(JSON.stringify({shortBefore,shortAfter}));
 if(!baseline){
  assert.ok(shortAfter.settingsBottom<=shortAfter.railBottom+.5,"short viewport navigation must be scrollable into view");
  assert.ok(!shortAfter.signalsVisible||shortAfter.signalsTop>=shortAfter.settingsBottom-.5,"visible signals must not overlap navigation");
  assert.ok(shortAfter.brandFullyVisible,"ordinary short desktop with fitting controls must not lose brand");
 }
 await page.setViewportSize({width:1024,height:230});await page.locator("#home").focus();
 for(let i=0;i<3;i++)await page.keyboard.press("Tab");
 assert.equal(await page.evaluate(()=>document.activeElement.id),"settings");
 const tiny=await dimensions();console.log(JSON.stringify({tiny}));
 if(!baseline)assert.ok(tiny.scrollHeight>tiny.clientHeight&&tiny.settingsBottom<=tiny.railBottom+.5,"very short viewport retains focus scrolling");
 await page.setViewportSize({width:390,height:844});await page.locator("#rooms-page").click();
 assert.ok(await page.locator("#messages-link").isVisible());assert.deepEqual(errors,[]);
 console.log("PASS fixture observations; mode="+(baseline?"baseline":"strict")+", desktop brand, short viewport navigation, mobile navigation");
}finally{if(browser)await browser.close();await acpManager.stopAll();await mcpManager.stopAll();await new Promise(r=>{server.closeAllConnections();server.close(r);});}
