/** Live local browser, Workerd signaling and encrypted WebRTC loopback. No live Worker or remote accounts. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {createLocalWorkerFixture} from "./cloudflare-local-runtime-smoke.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_SWITCH_QA_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
const local="http://127.0.0.1:"+server.address().port;
let browser,fixture;const contexts=[],posts=[],errors=[];
try{
 fixture=await createLocalWorkerFixture(local);
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe,args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection"]});
 async function makePage(path){
  const context=await browser.newContext({permissions:["microphone"],serviceWorkers:"block",viewport:{width:1440,height:900}});contexts.push(context);
  await context.route("**/*",async route=>{
   const request=route.request(),url=request.url();if(url.startsWith(local+"/"))return route.continue();
   if(!url.startsWith(fixture.origin+"/v1/signaling/")){errors.push("external request");return route.abort();}
   const method=request.method(),headers=await request.allHeaders(),body=request.postData();
   assert.notEqual(headers.authorization,"Bearer "+fixture.operator);
   if(method==="POST")posts.push({path:new URL(url).pathname,body});
   const resp=await fixture.worker.dispatchFetch(url,{method,headers,...(body?{body}:{})});
   return route.fulfill({status:resp.status,headers:Object.fromEntries(resp.headers),body:Buffer.from(await resp.arrayBuffer())});
  });
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on("pageerror",()=>errors.push("page error"));await page.goto(local+path);return page;
 }
 const owner=await makePage("/messages"),a=await makePage("/messages"),b=await makePage("/messages");
 const ready=page=>page.waitForFunction(()=>document.querySelector("#connection").textContent==="P2P bağlı",null,{timeout:25000});
 const send=async(page,text)=>{await page.fill("#message",text);await page.click("#send");};
 const first="Oyun Geliştirme Test Odası",second="Araştırma Test Odası",firstOld="Oda 1: ilk mesaj geldi",firstAway="Oda 1: diğer odadayken geldim",secondMsg="Oda 2: sadece araştırma",firstReturn="Oda 1: geri geldim, bağlantı devam ediyor",draft="Oda 1 için kaydedilen taslak";
 const create=async(name,guest)=>{
  await owner.click("#create");await owner.fill("#label",name);await owner.fill("#origin",fixture.origin);await owner.fill("#token",await fixture.issueGrant());await owner.click("#start");
  await owner.locator("#code").waitFor({state:"visible"});const invite=await owner.inputValue("#code");
  await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",invite);await guest.click("#start");await Promise.all([ready(owner),ready(guest)]);
 };
 await create(first,a);await send(a,firstOld);await owner.getByText(firstOld,{exact:true}).waitFor();await owner.fill("#message",draft);
 await create(second,b);await Promise.all([ready(a),ready(b)]);assert.equal(await owner.locator(".room").count(),2);assert.equal(await owner.inputValue("#message"),"");
 await send(a,firstAway);await owner.locator(".unread").waitFor();assert.ok(!(await owner.locator("#log").innerText()).includes(firstAway));
 await send(owner,secondMsg);await b.getByText(secondMsg,{exact:true}).waitFor();assert.ok(!(await a.locator("#log").innerText()).includes(secondMsg));

 const signalBefore=posts.filter(p=>p.path.endsWith("/create")||p.path.endsWith("/join")||p.path.endsWith("/publish")).length;
 await owner.locator(".room").filter({hasText:first}).click();await ready(owner);assert.equal(await owner.inputValue("#message"),draft);await owner.getByText(firstAway,{exact:true}).waitFor();
 await send(owner,firstReturn);await a.getByText(firstReturn,{exact:true}).waitFor();assert.ok(!(await b.locator("#log").innerText()).includes(firstReturn));
 assert.equal(posts.filter(p=>p.path.endsWith("/create")||p.path.endsWith("/join")||p.path.endsWith("/publish")).length,signalBefore);
console.log("PASS room 1 stays connected while room 2 is selected: unread message, saved draft, same connection after return, independent transcripts, no reconnect signaling");

 // Switching to the actual local dashboard keeps the live messaging document.
 await owner.fill("#message","taslak yönetim ekranı boyunca kalır");
 const prevLog = await owner.locator("#log").innerText();
 const before = posts.length;
 const pagehide = await owner.evaluate(() => {
   window.__navPageHides=0; window.addEventListener("pagehide",()=>window.__navPageHides++);
   return window.__navPageHides;
 });
 assert.equal(pagehide,0);
 await owner.locator('#rail a[href="/#rooms"]').click();
 await owner.waitForURL(local+"/#rooms");
 const dashboard = owner.frameLocator("#uap-live-dashboard");
 await dashboard.locator("#astra").waitFor();
 await dashboard.locator("body[data-view=rooms]").waitFor();
 await send(a,"Aktif odadan yönetim açıkken geldi");
 await send(b,"Diğer oda yönetim açıkken yazdı");
 await dashboard.locator("#messages-link").getByText(/2 yeni/).waitFor();
 assert.equal(await owner.locator("#rail").isVisible(),false);
 assert.equal(await owner.locator("#stage").isVisible(),false);
 await dashboard.locator("#home").click();
 await owner.waitForURL(local+"/");
 await dashboard.locator("body[data-view=home]").waitFor();
 await dashboard.locator("#settings").click();
 await owner.waitForURL(local+"/#settings");
 await dashboard.locator("body[data-view=settings]").waitFor();
 await dashboard.locator("#theme-choice").selectOption("light");
 await dashboard.locator("#theme-notice").getByText("Bu tarayıcıda kaydedildi").waitFor();
 if(output)await owner.screenshot({path:join(output,"dashboard-settings-unread.png")});
 // Back/forward route transitions are still within the same live document.
 await owner.goBack();await owner.waitForURL(local+"/");await dashboard.locator("body[data-view=home]").waitFor();
 await owner.goForward();await owner.waitForURL(local+"/#settings");await dashboard.locator("body[data-view=settings]").waitFor();
 await dashboard.locator("#messages-link").click();
 await owner.waitForURL(local+"/messages");
 await ready(owner);
 assert.equal(await owner.evaluate(()=>window.__navPageHides),0);
 assert.equal(await owner.inputValue("#message"),"taslak yönetim ekranı boyunca kalır");
 await owner.locator("body.light").waitFor();
 assert.equal(await owner.inputValue("#theme"),"light");
 assert.ok((await owner.locator("#log").innerText()).includes(prevLog));
 await owner.getByText("Aktif odadan yönetim açıkken geldi",{exact:true}).waitFor();
 await owner.locator(".room").filter({hasText:second}).locator(".unread").waitFor();
 await send(owner,"Yönetimden döndüm: aynı bağlantı");
 await a.getByText("Yönetimden döndüm: aynı bağlantı",{exact:true}).waitFor();
 assert.equal(posts.length,before,"No signaling POST was needed during same-document switching or text delivery");
 if(output)await owner.screenshot({path:join(output,"pair-return-live.png")});
 console.log("PASS actual pair WebRTC: two active rooms, messages/draft/unread while dashboard Home/Rooms/Settings active, browser history, same original document, no reconnect signaling");
 await owner.locator(".room").filter({hasText:second}).click();
 await owner.getByText("Diğer oda yönetim açıkken yazdı",{exact:true}).waitFor();
 owner.once("dialog",d=>d.accept());await owner.click("#leave");
 await b.waitForFunction(()=>document.querySelector("#connection").textContent==="Oda kapandı",null,{timeout:25000});
 await ready(owner);await ready(a);assert.equal(await owner.locator(".room").count(),1);
 // Real navigation/refresh remains a terminal lifecycle boundary even when
 // a dashboard view is visible; do not persist private state beyond the tab.
 await owner.locator('#rail a[href="/"]').click();await dashboard.locator("body[data-view=home]").waitFor();
 await owner.reload();await owner.waitForURL(local+"/");
 await a.waitForFunction(()=>document.querySelector("#connection").textContent==="Oda kapandı",null,{timeout:25000});
 console.log("PASS explicit room close retires only that room; real reload while dashboard visible ends the remaining owner connection");
 // The opt-in two-guest group also retains the same live controller.
 const group=await makePage("/messages-group"),guest=await makePage("/messages");
 await group.click("#create");await group.fill("#label","Yerel grup testi");await group.fill("#origin",fixture.origin);await group.fill("#token",await fixture.issueGrant());await group.click("#start");
 await group.locator("#code").waitFor({state:"visible"});const groupInvite=await group.inputValue("#code");await group.keyboard.press("Escape");
 await guest.click("#join");await guest.fill("#origin",fixture.origin);await guest.fill("#guest-code",groupInvite);await guest.click("#start");await ready(guest);
 await group.locator("#select-misafir-1").waitFor();await group.check("#select-misafir-1");await group.fill("#message","grup taslağı");
 await group.locator('#rail a[href="/#settings"]').click();
 const groupDashboard=group.frameLocator("#uap-live-dashboard");await groupDashboard.locator("body[data-view=settings]").waitFor();
 const groupPosts=posts.length;
 await send(guest,"grup ayarlardayken gelen mesaj");
 await groupDashboard.locator("#messages-link").getByText(/1 yeni/).waitFor();
 await groupDashboard.locator("#messages-link").click();await group.waitForURL(local+"/messages-group");
 await group.getByText("grup ayarlardayken gelen mesaj",{exact:true}).waitFor();
 assert.equal(await group.inputValue("#message"),"grup taslağı");assert.equal(posts.length,groupPosts);
 await group.fill("#message","grup yönetimden geri geldi");await group.click("#send");await guest.getByText("grup yönetimden geri geldi",{exact:true}).waitFor();
 if(output)await group.screenshot({path:join(output,"group-return-live.png")});
 group.once("dialog",d=>d.accept());await group.click("#leave");await guest.waitForFunction(()=>document.querySelector("#connection").textContent==="Oda kapandı",null,{timeout:25000});
 for(const privateValue of [firstOld,firstAway,secondMsg,firstReturn,draft,fixture.operator,"taslak yönetim ekranı boyunca kalır","Aktif odadan yönetim açıkken geldi","Diğer oda yönetim açıkken yazdı","grup taslağı","grup ayarlardayken gelen mesaj"])assert.ok(!JSON.stringify(posts).includes(privateValue));
 assert.deepEqual(errors,[]);
 console.log("PASS actual group WebRTC: private message, draft and selected recipient survive Settings navigation, explicit group close ends connection; no application text in signaling");
}finally{await Promise.allSettled(contexts.map(c=>c.close()));await browser?.close();await fixture?.dispose();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));}
