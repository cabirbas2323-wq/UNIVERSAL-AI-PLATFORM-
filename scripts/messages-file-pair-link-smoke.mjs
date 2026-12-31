/** Actual messaging -> independent file-pair launch; local Chromium/Workerd
 * synthetic text/group rooms only. No file-pair submission or real network. */
import assert from "node:assert/strict";
import { isAbsolute,join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";
import { createLocalWorkerFixture } from "./cloudflare-local-runtime-smoke.mjs";
const out=process.env.UAP_MESSAGE_FILE_LINK_OUTPUT, modulePath=process.env.PLAYWRIGHT_MODULE,
  executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(process.env.UAP_MESSAGE_FILE_LINK_SMOKE!=="1"||process.env.UAP_RTC_LOOPBACK!=="1"||
  !out||!modulePath||!executablePath||![out,modulePath,executablePath].every(isAbsolute))
  throw Error("Explicit local messaging file-link fixture and absolute tool paths required.");
await mkdir(out,{recursive:true});
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,acpManager,mcpManager}=await import("../dist/server.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const local="http://127.0.0.1:"+server.address().port;
let browser,fixture;
const contexts=[],signals=[],unexpected=[],pageErrors=[],fileNavigations=[];
const syntheticMessages=["UAP SYNTHETIC TEXT BEFORE LINK","UAP SYNTHETIC TEXT AFTER LINK",
  "UAP SYNTHETIC GROUP BEFORE LINK","UAP SYNTHETIC GROUP AFTER LINK"];
const drafts=["SYNTHETIC TEXT DRAFT PRIVATE","SYNTHETIC GROUP DRAFT PRIVATE"];
const localMarkers=["SYNTHETIC SESSION STORAGE","SYNTHETIC WINDOW NAME","SYNTHETIC PREVIEW ONLY",...syntheticMessages,...drafts];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function quiet(){
  for(let i=0;i<12;i++){const n=signals.length;await sleep(300);if(signals.length===n)return n;}
  throw Error("Existing signaling did not settle.");
}
async function routeRequest(route){
  const req=route.request(),url=new URL(req.url());
  const method=req.method(),headers=await req.allHeaders();
  if(url.origin===local){
    if(method!=="GET"||url.pathname.startsWith("/api/")){unexpected.push("unexpected local API/mutation");return route.abort();}
    if(url.pathname==="/file-pair"&&req.isNavigationRequest()){
      assert.equal(url.search,"");assert.equal(url.hash,"");
      assert.equal(headers.referer,undefined,"noopener noreferrer navigation must omit referrer");
      fileNavigations.push("exact /file-pair");
    }
    return route.continue();
  }
  if(url.origin!==fixture.origin||!url.pathname.startsWith("/v1/signaling/")){unexpected.push("unexpected external origin");return route.abort();}
  const body=req.postData()||"";
  assert.ok(headers.authorization!=="Bearer "+fixture.operator,"operator master must remain Node fixture only");
  for(const marker of localMarkers)assert.ok(!body.includes(marker),"private text/draft/preview never in signaling");
  signals.push({method,route:url.pathname.split("/").at(-1)});
  const forwarded={};for(const name of ["origin","authorization","content-type","access-control-request-method","access-control-request-headers"])
    if(headers[name]!==undefined)forwarded[name]=headers[name];
  const response=await fixture.worker.dispatchFetch(req.url(),{method,headers:forwarded,...(method==="POST"?{body}:{})});
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
}
async function makePage(path="/messages"){
  const context=await browser.newContext({serviceWorkers:"block",permissions:["microphone"],viewport:{width:1600,height:900}});
  contexts.push(context);
  await context.route("**/*",routeRequest);
  context.on("page",p=>p.on("pageerror",error=>{
    let message=String(error?.message??"page error");
    for(const value of [fixture?.operator,...(fixture?.issuedGrants??[]),...localMarkers].filter(Boolean))message=message.split(value).join("[redacted]");
    const path=new URL(p.url()).pathname;
    pageErrors.push({path,type:error?.name??"Error",message:message.slice(0,180)});
  }));
  await context.addInitScript(()=>{
    // Chromium can evaluate a context init script twice for the initial
    // about:blank popup/navigation. Instrument exactly once per global.
    if(Object.hasOwn(window,"__fileLinkFixture"))return;
    const trace={rtc:0,fetch:0,storageRead:0};
    Object.defineProperty(window,"__fileLinkFixture",{value:trace});
    const Original=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends Original{constructor(...args){super(...args);trace.rtc++;}};
    const fetch=window.fetch;
    window.fetch=function(...args){trace.fetch++;return fetch.apply(this,args);};
    const get=Storage.prototype.getItem;
    Storage.prototype.getItem=function(...args){trace.storageRead++;return get.apply(this,args);};
  });
  const page=await context.newPage();
  page.setDefaultTimeout(20000);await page.goto(local+path);
  await page.locator("#file-pair-link").waitFor();
  return page;
}
const awaitReady=async p=>p.waitForFunction(()=>document.querySelector("#connection")?.textContent==="P2P bağlı");
async function connectGuest(guest,invite){
  await guest.locator("#join").click();
  await guest.locator("#origin").fill(fixture.origin);
  await guest.locator("#guest-code").fill(invite);
  await guest.locator("#start").click();
  await awaitReady(guest);
}
async function sendText(from,to,text){
  await from.locator("#message").fill(text);await from.locator("#send").click();
  await to.getByText(text,{exact:true}).first().waitFor();
}
async function checkViewport(page,width,file){
  await page.setViewportSize({width,height:width<500?844:900});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,"no horizontal overflow");
  const link=page.locator("#file-pair-link");await link.scrollIntoViewIfNeeded();
  const box=await link.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=width+1&&box.width>80);
  if(width<761)assert.ok(box.height>=42,"touch target remains 42px");
  if(file)await page.screenshot({path:join(out,file),fullPage:width<500});
}
async function linkContrast(page){
  const ratio=await page.locator("#file-pair-link").evaluate(el=>{
    const style=getComputedStyle(el);
    function rgb(s){
      if(s.startsWith("#"))return [s.slice(1,3),s.slice(3,5),s.slice(5,7)].map(x=>parseInt(x,16)/255);
      return (s.match(/[\d.]+/g)||[]).slice(0,3).map(x=>Number(x)/255);
    }
    const lum=s=>rgb(s).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4).reduce((n,c,i)=>n+c*[0.2126,0.7152,0.0722][i],0);
    const fg=lum(style.color),bg=lum(style.getPropertyValue("--card").trim());
    return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
  });
  assert.ok(ratio>=4.5,"link text contrast with card base");
  return Number(ratio.toFixed(2));
}
async function launchSeparate(page,draft,keyboard){
  const context=page.context(),link=page.getByRole("link",{name:"Ayrı dosya aktarımı (yeni sekme)"});
  const mainUrl=page.url(),mainTitle=await page.locator("#room-title").textContent(),log=await page.locator("#log").textContent();
  assert.ok(await page.locator('button[aria-label="Dosya gönderme"]').isDisabled(),"chat attachment remains disabled");
  assert.ok(await page.locator("#preview").isEnabled(),"local preview preserved");
  assert.match(await page.locator("#file-pair-hint").textContent(),/Deneysel 1:1.*bu metin veya grup odası değişmez/);
  assert.equal(await link.getAttribute("href"),"/file-pair");assert.equal(await link.getAttribute("target"),"_blank");
  assert.equal(await link.getAttribute("rel"),"noopener noreferrer");
  assert.equal(await link.getAttribute("referrerpolicy"),"no-referrer");
  assert.match(await page.locator("#limits").textContent(),/sohbet içi dosya ekleme desteklenmiyor/);
  await page.locator("#message").fill(draft);
  await page.evaluate(()=>{
    sessionStorage.setItem("uap-file-link-fixture","SYNTHETIC SESSION STORAGE");
    window.name="SYNTHETIC WINDOW NAME";
  });
  const before=await quiet(),tabs=context.pages().length,rtcBefore=await page.evaluate(()=>window.__fileLinkFixture.rtc);
  const popupEvent=context.waitForEvent("page");
  if(keyboard){
    await page.locator("#send").focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"file-pair-link","native keyboard tab order");
    assert.equal(await link.evaluate(el=>el.matches(":focus-visible")),true);
    assert.ok(await link.evaluate(el=>parseFloat(getComputedStyle(el).outlineWidth)>=2),"visible keyboard outline");
    await page.keyboard.press("Enter");
  }else await link.click();
  const popup=await popupEvent;
  await popup.waitForURL(local+"/file-pair");
  await popup.locator("#status").waitFor();
  // Wait for the static module graph to finish, then no calls should occur
  // until the USER submits the independent setup, which this smoke never does.
  await popup.waitForLoadState("networkidle");
  await sleep(150);
  const state=await popup.evaluate(()=>{
    const keys=["origin","provision","guest-invite","owner-invite"];
    return {noOpener:window.opener===null,noReferrer:document.referrer==="",
      noName:window.name==="",noQuery:location.search===""&&location.hash==="",
      emptyFields:keys.every(id=>document.getElementById(id).value===""),
      noFile:document.querySelector("#file").files.length===0,
      noSessionCopy:sessionStorage.getItem("uap-file-link-fixture")===null,
      transferDisabled:document.querySelector("#enable").disabled,
      neutralStatus:document.querySelector("#status").textContent==="Hazır değil",
      noOffer:document.querySelector("#offer-card").hidden,
      trace:{...window.__fileLinkFixture}};
  });
  assert.ok(state.noOpener&&state.noReferrer&&state.noName&&state.noQuery&&state.emptyFields&&state.noFile&&
    state.noSessionCopy&&state.transferDisabled&&state.neutralStatus&&state.noOffer);
  assert.equal(state.trace.rtc,0);assert.equal(state.trace.fetch,0);
  // Exactly the test's own sessionStorage read, no app preference read.
  assert.equal(state.trace.storageRead,1);
  assert.equal(context.pages().length,tabs+1);
  assert.equal(signals.length,before,"no new signaling from link or idle file-pair");
  assert.equal(page.url(),mainUrl);assert.equal(await page.locator("#room-title").textContent(),mainTitle);
  assert.equal(await page.locator("#message").inputValue(),draft);
  assert.equal(await page.locator("#log").textContent(),log);
  assert.equal(await page.locator("#connection").textContent(),"P2P bağlı");
  assert.equal(await page.evaluate(()=>window.__fileLinkFixture.rtc),rtcBefore);
  await popup.screenshot({path:join(out,keyboard?"03-independent-file-pair-empty.png":"05-group-to-file-pair-empty.png"),fullPage:true});
  await popup.close();
  assert.equal(context.pages().length,tabs);assert.equal(await page.locator("#message").inputValue(),draft);
  return {openerNull:true,referrerEmpty:true,sessionNotCopied:true,emptyInput:true,rtc:0,fetch:0,signalingDelta:signals.length-before};
}
try{
  fixture=await createLocalWorkerFixture(local);
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath,
    args:["--use-fake-device-for-media-stream","--allow-loopback-in-peer-connection","--disable-background-networking",
      "--disable-component-update","--disable-sync","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]});
  const owner=await makePage(),guest=await makePage();
  assert.equal(owner.context().pages().length,1);assert.equal(signals.length,0);
  await owner.locator("#create").click();await owner.locator("#label").fill("Synthetic room A");
  await owner.locator("#origin").fill(fixture.origin);await owner.locator("#remember-origin").check();
  await owner.locator("#token").fill(await fixture.issueGrant());await owner.locator("#start").click();
  await owner.locator("#code").waitFor({state:"visible"});
  const invite=await owner.locator("#code").inputValue();assert.ok(invite);
  await connectGuest(guest,invite);await awaitReady(owner);
  assert.equal(await owner.evaluate(()=>localStorage.getItem("uap.messaging.trusted-origin.v1")),fixture.origin);
  assert.equal(await owner.locator("#code").inputValue(),"");
  await sendText(owner,guest,syntheticMessages[0]);
  const darkContrast=await linkContrast(owner);
  await checkViewport(owner,1600,"01-messages-dark.png");
  await owner.locator("#theme").selectOption("light");
  const lightContrast=await linkContrast(owner);
  await checkViewport(owner,1600,"02-messages-light.png");
  for(const width of [320,390,768,1024])await checkViewport(owner,width,width===390?"04-messages-narrow.png":undefined);
  await checkViewport(owner,1600);
  const text=await launchSeparate(owner,drafts[0],true);
  await sendText(owner,guest,syntheticMessages[1]);
  await owner.locator("#preview").click();
  await owner.locator("#file").setInputFiles({name:"synthetic-preview.json",mimeType:"application/json",
    buffer:Buffer.from('{"note":"SYNTHETIC PREVIEW ONLY"}')});
  await owner.getByText(/SYNTHETIC PREVIEW ONLY/).waitFor();
  assert.ok(!(await guest.locator("#log").textContent()).includes("SYNTHETIC PREVIEW ONLY"));
  await owner.keyboard.press("Escape");await owner.waitForFunction(()=>!document.querySelector("#file").files.length);
  console.log(JSON.stringify({textPair:{...text,beforeAndAfterText:true,localPreviewOnly:true,contrast:{dark:darkContrast,light:lightContrast},
    responsiveWidths:[320,390,768,1024,1600],visibleKeyboard:true}}));
  await owner.context().close();await guest.context().close();await quiet();

  const group=await makePage("/messages-group"),groupGuest=await makePage();
  await group.locator("#create").click();await group.locator("#label").fill("Synthetic group B");
  await group.locator("#origin").fill(fixture.origin);await group.locator("#token").fill(await fixture.issueGrant());
  await group.locator("#start").click();await group.locator("#code").waitFor({state:"visible"});
  const groupInvite=await group.locator("#code").inputValue();assert.ok(groupInvite);
  await group.keyboard.press("Escape");
  await connectGuest(groupGuest,groupInvite);await awaitReady(group);
  await group.waitForSelector("#select-misafir-1:enabled");
  await group.locator("#select-misafir-1").check();
  await sendText(group,groupGuest,syntheticMessages[2]);
  // Existing group sender deliberately clears selection after each send.
  await group.waitForSelector("#select-misafir-1:enabled");
  await group.locator("#select-misafir-1").check();
  const targetText=await group.locator("#targets").textContent();
  await group.screenshot({path:join(out,"06-active-group.png")});
  const groupResult=await launchSeparate(group,drafts[1],false);
  assert.equal(await group.locator("#select-misafir-1").isChecked(),true);
  assert.equal(await group.locator("#targets").textContent(),targetText);
  await sendText(group,groupGuest,syntheticMessages[3]);
  assert.deepEqual(unexpected,[]);assert.deepEqual(pageErrors,[]);assert.equal(fileNavigations.length,2);
  console.log(JSON.stringify({passed:true,group:{...groupResult,selectedRecipientPreserved:true,beforeAndAfterText:true},
    exactIndependentNavigations:fileNavigations.length,noExternalHttp:true,realChromiumRtc:true,realWorkerdSqlite:true,
    noFilePairSubmission:true,syntheticOnly:true,realAccounts:false,wan:false}));
} catch(error){
  let message=String(error?.message??"fixture failed");
  for(const value of [fixture?.operator,...(fixture?.issuedGrants??[])].filter(Boolean))message=message.split(value).join("[redacted]");
  console.error("Messaging file-link fixture failed: "+message.slice(0,1000));process.exitCode=1;
} finally {
  await Promise.allSettled(contexts.map(c=>c.close()));
  await browser?.close();await fixture?.dispose();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
