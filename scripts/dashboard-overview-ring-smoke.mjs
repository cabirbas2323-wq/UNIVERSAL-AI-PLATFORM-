/** Real local Chromium dashboard; ephemeral synthetic room/session metadata only. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdirSync} from "node:fs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_OVERVIEW_RING_OUTPUT;
const baseline=process.env.UAP_OVERVIEW_RING_BASELINE==="1";
if(!mod||!isAbsolute(mod)||!exe||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit local loopback Chromium fixture required.");
if(output)mkdirSync(output,{recursive:true});
const {chromium}=await import(pathToFileURL(mod).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {SessionStatus}=await import("../dist/platform/models.js");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin="http://127.0.0.1:"+server.address().port;let browser;const external=[],errors=[],records=[];const actor="user_owner";
function addSession(room,provider,status,sessionId){
 const session=store.createAgentSession(room.roomId,actor,provider,"Synthetic session",{sessionId});
 const move=next=>store.updateAgentSessionStatus(session.sessionId,actor,next);
 if(status===SessionStatus.CONNECTING)move(SessionStatus.CONNECTING);
 else if(status===SessionStatus.READY||status===SessionStatus.BUSY){move(SessionStatus.CONNECTING);move(SessionStatus.READY);if(status===SessionStatus.BUSY)move(SessionStatus.BUSY)}
 else if(status===SessionStatus.FAILED){move(SessionStatus.CONNECTING);move(SessionStatus.FAILED)}
 else if(status===SessionStatus.STOPPED)move(SessionStatus.STOPPED);
 else if(status!==SessionStatus.CREATED)throw Error("Bad synthetic status");
 return session;
}
function makeWorkspace(key,definitions){
 const workspace=store.createWorkspace("Synthetic overview "+key,actor,{workspaceId:"ws-ring-"+key});
 for(let i=0;i<definitions.length;i++){
  const room=store.createRoom(workspace.workspaceId,actor,"Synthetic room "+i,{roomId:"room-ring-"+key+"-"+i});
  for(let j=0;j<definitions[i].length;j++){
   const item=definitions[i][j];addSession(room,item.provider,item.status,item.id||`session-ring-${key}-${i}-${j}`);
  }
 }
 return workspace;
}
const scenarios=[
 {key:"zero-zero",defs:[]},
 {key:"zero-n",defs:[[ {provider:"gemini",status:SessionStatus.CREATED},{provider:"claude",status:SessionStatus.FAILED},{provider:"codex",status:SessionStatus.STOPPED} ],[],[]]},
 {key:"one-n",defs:[[ {provider:"codex",status:SessionStatus.READY} ],[ {provider:"gemini",status:SessionStatus.CREATED} ],[ {provider:"claude",status:SessionStatus.FAILED} ]]},
 {key:"n-n",defs:[[ {provider:"codex",status:SessionStatus.READY} ],[ {provider:"claude",status:SessionStatus.BUSY} ],[ {provider:"gemini",status:SessionStatus.READY} ]]},
 {key:"partial",defs:[[ {provider:"codex",status:SessionStatus.READY,id:"a-active"},...Array.from({length:10},(_,i)=>({provider:"gemini",status:SessionStatus.CREATED,id:`z-created-${i}`})) ]]},
 {key:"error",defs:[[ {provider:"codex",status:SessionStatus.READY} ]]},
];
const workspaces=new Map(scenarios.map(item=>[item.key,makeWorkspace(item.key,item.defs)]));
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 for(const scenario of scenarios)for(const {width,height} of [{width:390,height:844},{width:1440,height:900}])for(const theme of ["dark","light"]){
  const workspace=workspaces.get(scenario.key),context=await browser.newContext({viewport:{width,height},colorScheme:theme,serviceWorkers:"block"});
  await context.route("**/*",async route=>{const url=new URL(route.request().url());if(url.origin!==origin){external.push(url.href);return route.abort()}if(scenario.key==="error"&&url.pathname===`/api/workspaces/${workspace.workspaceId}/room-overview`)return route.fulfill({status:503,contentType:"application/json",body:'{"error":"synthetic local fixture failure"}'});return route.continue()});
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));await page.goto(origin+"/");await page.waitForFunction(()=>document.querySelector("#astra")&&!document.querySelector("#astra").hidden);
  assert.equal(await page.locator("body").evaluate(el=>el.classList.contains("light")),theme==="light");
  await page.locator("#screen").getByRole("button",{name:"Yerel bağlantıyı kur",exact:true}).click();await page.locator("#connect").waitFor({state:"visible"});
  await page.locator("#connect").click();await page.waitForFunction(({workspaceId})=>!document.querySelector("#disconnect")?.disabled&&[...document.querySelectorAll("#workspace option")].some(o=>o.value===workspaceId),{workspaceId:workspace.workspaceId});
  await page.locator("#pref-show-all").click();await page.locator("#workspace").selectOption(workspace.workspaceId);await page.locator("#home").click();
  const expected={"zero-zero":"0 / 0","zero-n":"0 / 3","one-n":"1 / 3","n-n":"3 / 3",partial:"— / —",error:"— / —"}[scenario.key];
  await page.waitForFunction(expected=>document.querySelector("#screen .ring")?.textContent.trim()===expected,expected);
  const ring=page.locator("#screen .ring");
  if(!baseline){
   const label=await ring.getAttribute("aria-label");assert.ok(label,"Ring has a screen-reader label");assert.equal(await ring.getAttribute("role"),"img");
   if(scenario.key==="zero-zero")assert.match(label,/0 \/ 0.*etkinlik oranı hesaplanamaz/i);
   if(scenario.key==="zero-n")assert.match(label,/0 \/ 3.*etkin/i);
   if(scenario.key==="one-n")assert.match(label,/1 \/ 3.*etkin/i);
   if(scenario.key==="n-n")assert.match(label,/3 \/ 3.*etkin/i);
   if(scenario.key==="partial"||scenario.key==="error")assert.match(label,/oran bilinmiyor|doğrulanmadı/i);
   const state=await ring.evaluate(el=>({fill:getComputedStyle(el).getPropertyValue("--ring-fill").trim(),neutral:el.classList.contains("ring-neutral")}));
   if(["zero-zero","zero-n","partial","error"].includes(scenario.key))assert.equal(state.neutral,true);
   if(scenario.key==="one-n")assert.ok(parseFloat(state.fill)>33&&parseFloat(state.fill)<34);
   if(scenario.key==="n-n")assert.equal(parseFloat(state.fill),100);
   assert.match(await page.locator("#screen").textContent(),/Yerel sağlayıcı oturum kayıtları/i);
   assert.match(await page.locator("#screen").textContent(),/Yalnız yerel kayıt sayısı; sağlayıcı hesabı bağlantısı veya kurulum durumu değildir/i);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  }
  const data=await page.evaluate(()=>{const el=document.querySelector("#screen .ring"),panel=[...document.querySelectorAll("#screen .panel")].find(p=>p.textContent.includes("oturum"));return {document:{width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight},ringText:el?.textContent.trim(),ringClass:el?.className,ringAria:el?.getAttribute("aria-label"),ringFill:el?getComputedStyle(el).getPropertyValue("--ring-fill").trim():null,providerPanel:panel?.innerText?.slice(0,180)}});
  records.push({scenario:scenario.key,width,theme,...data});if(output)await page.screenshot({path:join(output,`${scenario.key}-${width}-${theme}.png`),fullPage:true});await context.close();
 }
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);console.log(JSON.stringify({baseline,passed:true,records,externalRequests:external.length,pageErrors:errors.length}));
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
