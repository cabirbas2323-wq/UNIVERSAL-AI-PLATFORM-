/** Cross-view landmark, navigation, responsive and representative contrast audit.
 * Uses disposable local synthetic records only; no messages, provider or tools. */
import assert from "node:assert/strict";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";

const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Explicit disposable loopback Chromium fixture required.");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const actor="cross_view_synthetic_owner";
const workspace=store.createWorkspace("Cross-view synthetic",actor);
const room=store.createRoom(workspace.workspaceId,actor,"Synthetic room");
store.createAgentSession(room.roomId,actor,"gemini","Synthetic session");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
let browser;const failures=[],requests=[];
const observe=(name,ok,detail)=>{console.log(JSON.stringify({test:name,ok,detail}));if(!ok)failures.push(name);};
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
  await context.route("**/*",route=>{
    const request=route.request();requests.push([request.method(),request.url()]);
    if(new URL(request.url()).origin!==origin)return route.abort();
    if(request.method()!=="GET")return route.abort();
    return route.continue();
  });
  const dashboard=await context.newPage();dashboard.setDefaultTimeout(8000);
  dashboard.on("pageerror",error=>failures.push("dashboard page error: "+error.message));
  await dashboard.goto(origin+"/");
  async function inspect(label,page,expectedCurrent,mainName){
    const semantics=await page.evaluate(()=>({
      h1:[...document.querySelectorAll("h1")].filter(el=>el.getClientRects().length).map(el=>el.textContent.trim()),
      mains:[...document.querySelectorAll("main,[role=main]")].filter(el=>el.getClientRects().length).map(el=>({name:el.getAttribute("aria-label")||el.getAttribute("aria-labelledby")||"",tag:el.tagName})),
      nav:[...document.querySelectorAll("#rail [aria-current=page]")].map(el=>({name:el.textContent.trim(),tag:el.tagName})),
      unnamed:[...document.querySelectorAll("a,button,input,select,textarea,[role=button]")].filter(el=>el.getClientRects().length&&!el.disabled&&
        !(el.getAttribute("aria-label")||el.getAttribute("title")||el.labels?.length||el.innerText?.trim()||el.textContent?.trim())).map(el=>el.outerHTML.slice(0,120)),
      statuses:[...document.querySelectorAll('[role="status"],[role="log"]')].filter(el=>el.getClientRects().length).map(el=>({role:el.getAttribute("role"),live:el.getAttribute("aria-live")||"implicit",name:el.getAttribute("aria-label")||el.textContent.trim().slice(0,70)})),
    }));
    const nav=semantics.nav.some(el=>el.name===expectedCurrent);
    const main=semantics.mains.some(el=>el.name===mainName||el.name==="");
    observe(label+" selected navigation",nav,semantics.nav);
    observe(label+" visible main landmark",main,semantics.mains);
    observe(label+" has a visible level-one heading",semantics.h1.length===1,semantics.h1);
    observe(label+" sampled visible controls have accessible names",semantics.unnamed.length===0,semantics.unnamed);
    observe(label+" exposes live status/log regions",semantics.statuses.length>0,semantics.statuses);
    return semantics;
  }
  const measure=async(label,page)=>{
    for(const width of [320,768,1440]){
      await page.setViewportSize({width,height:900});await page.waitForTimeout(80);
      const data=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth}));
      observe(label+" horizontal fit at "+width,data.document<=width+1&&data.body<=width+1,data);
    }
  };
  const skipTo=async(label,page,targetId="screen")=>{
    await page.locator(".skip-link").focus();await page.keyboard.press("Enter");
    const focused=await page.evaluate(()=>document.activeElement?.id||"");
    observe(label+" keyboard skip reaches the visible main target",focused===targetId,{focused,targetId});
  };
  await inspect("Home",dashboard,"Ana Ekran","Ana Ekran");
  await measure("Home",dashboard);
  await skipTo("Home",dashboard);
  await dashboard.locator("#settings").click();
  await dashboard.locator("#actor").fill(actor);await dashboard.locator("#connect").click();
  await dashboard.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await dashboard.locator("#home").click();await dashboard.waitForFunction(()=>document.body.dataset.view==="home");
  await inspect("Connected home",dashboard,"Ana Ekran","Ana Ekran");
  await dashboard.locator("#rooms-page").click();await dashboard.waitForFunction(()=>document.body.dataset.view==="rooms");
  await inspect("Rooms",dashboard,"Odalar","Odalar");await measure("Rooms",dashboard);await skipTo("Rooms",dashboard);
  await dashboard.locator("#screen .roomrow button").filter({hasText:"Synthetic room"}).first().click();
  await dashboard.waitForFunction(()=>document.body.dataset.view==="detail");
  const detail=await inspect("Room detail",dashboard,"Odalar","Oda yönetimi");await measure("Room detail",dashboard);
  const skip=dashboard.locator(".skip-link");await skip.focus();await dashboard.keyboard.press("Enter");
  observe("Room detail keyboard skip lands on labelled main",await dashboard.evaluate(()=>document.activeElement.id)==="screen"&&detail.mains.some(item=>item.name==="Oda yönetimi"),
    {focused:await dashboard.evaluate(()=>document.activeElement.id),main:detail.mains});
  await dashboard.locator("#settings").click();await dashboard.waitForFunction(()=>document.body.dataset.view==="settings");
  await inspect("Settings",dashboard,"Ayarlar","");await measure("Settings",dashboard);await skipTo("Settings",dashboard);
  const dashboardContrast=[];
  for(const theme of ["dark","light"]){
    await dashboard.locator("#theme-choice").selectOption(theme);
    dashboardContrast.push(await dashboard.evaluate(()=>{
      const fg=getComputedStyle(document.querySelector("#screen h1")||document.querySelector("#bar h1")).color;
      const bg=getComputedStyle(document.body).backgroundColor;
      const rgb=value=>value.match(/[\d.]+/g).slice(0,3).map(Number);
      const lum=color=>color.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      const a=lum(rgb(fg)),b=lum(rgb(bg));
      return {theme:document.body.classList.contains("light")?"light":"dark",h1:fg,bodyFallback:bg,ratio:Math.round((Math.max(a,b)+.05)/(Math.min(a,b)+.05)*100)/100,
        soft:getComputedStyle(document.querySelector("#status")).color,rail:getComputedStyle(document.querySelector("#rail")).color};
    }));
  }
  observe("Dashboard sampled heading contrast against solid body fallback is at least 4.5:1",dashboardContrast.every(item=>item.ratio>=4.5),dashboardContrast);

  const messages=await context.newPage();messages.setDefaultTimeout(8000);
  messages.on("pageerror",error=>failures.push("messages page error: "+error.message));
  await messages.goto(origin+"/messages");await messages.waitForFunction(()=>!!document.querySelector("#origin-settings")?.getAttribute("aria-label"));
  await inspect("Messages",messages,"Mesajlaşma","");await measure("Messages",messages);
  const messageSkip=messages.locator(".skip-link");await messageSkip.focus();await messages.keyboard.press("Enter");
  observe("Messages keyboard skip lands on labelled chat",await messages.evaluate(()=>document.activeElement.id)==="chat"&&
    (await messages.locator("#chat").getAttribute("aria-label"))==="Oda mesajları",{focused:await messages.evaluate(()=>document.activeElement.id)});
  const messageContrast=[];
  for(const theme of ["dark","light"]){
    await messages.locator("#theme").selectOption(theme);
    messageContrast.push(await messages.evaluate(()=>{
      const fg=getComputedStyle(document.querySelector("#bar h1")).color;
      const bg=getComputedStyle(document.body).backgroundColor;
      const rgb=value=>value.match(/[\d.]+/g).slice(0,3).map(Number);
      const lum=color=>color.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      const a=lum(rgb(fg)),b=lum(rgb(bg));
      return {theme:document.body.classList.contains("light")?"light":"dark",h1:fg,bodyFallback:bg,ratio:Math.round((Math.max(a,b)+.05)/(Math.min(a,b)+.05)*100)/100,
        status:getComputedStyle(document.querySelector("#connection")).color,button:getComputedStyle(document.querySelector("#create")).color};
    }));
  }
  observe("Messages sampled heading contrast against solid body fallback is at least 4.5:1",messageContrast.every(item=>item.ratio>=4.5),messageContrast);
  assert.ok(requests.every(([method,url])=>new URL(url).origin===origin&&method==="GET"),"fixture should make only loopback GET requests");
  assert.deepEqual(failures,[],"cross-view accessibility observations");
  console.log("SUMMARY "+JSON.stringify({screens:["Home","Rooms","Room detail","Settings","Messages"],widths:[320,768,1440],readOnlyLoopbackRequests:requests.length,failures}));
}finally{
  await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
