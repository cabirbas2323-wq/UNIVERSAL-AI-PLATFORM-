/** Real synthetic room/dashboard keyboard and selected non-text contrast checks.
 * This is a focused audit, not a complete WCAG certification. */
import assert from "node:assert/strict";
import { isAbsolute,join } from "node:path";
import { pathToFileURL } from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
const output=process.env.UAP_A11Y_OUTPUT,strict=process.env.UAP_A11Y_BASELINE!=="1";
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1"||
   (output&&!isAbsolute(output)))throw Error("Explicit isolated loopback Chromium fixture required.");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,mcpManager,acpManager}=await import("../dist/server.js");
const owner="room_a11y_fixture";
const ws=store.createWorkspace("Keyboard fixture",owner);
const room=store.createRoom(ws.workspaceId,owner,"Oyun geliştirme fixture");
const other=store.createRoom(ws.workspaceId,owner,"Araştırma fixture");
store.createAgentSession(room.roomId,owner,"gemini","Synthetic session");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
let browser,held=false,releaseOverview,overviewStarted,overviewDone;
const observations=[],errors=[],requests=[];
const observe=(test,ok,detail={})=>{observations.push({test,ok,detail});console.log(JSON.stringify({test,ok,detail}));};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const release=()=>{held=false;releaseOverview?.();};
try {
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  let holdPromise, failSessions=false, holdSessions=false, sessionRelease, sessionEntered;
  await context.route("**/*",async route=>{
    const req=route.request(),url=req.url();
    if(!url.startsWith(origin+"/")){errors.push("unexpected external request");return route.abort();}
    const p=new URL(url).pathname;
    requests.push([req.method(),p]);
    if(req.method()==="GET"&&p.endsWith("/sessions")&&failSessions){
      return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"synthetic session read failure"})});
    }
    if(req.method()==="GET"&&p.endsWith("/sessions")&&holdSessions){
      const response=await route.fetch();sessionEntered?.();
      await new Promise(resolve=>sessionRelease=resolve);
      holdSessions=false;await route.fulfill({response});await response.dispose();return;
    }
    if(held&&req.method()==="GET"&&p.endsWith("/room-overview")){
      const response=await route.fetch();overviewStarted?.();
      await holdPromise;
      await route.fulfill({response});await response.dispose();overviewDone?.();return;
    }
    return route.continue();
  });
  const page=await context.newPage();
  page.on("pageerror",error=>errors.push(error.message));
  page.setDefaultTimeout(12000);
  const cdp=await context.newCDPSession(page);
  await cdp.send("Accessibility.enable");
  const ax=async()=>await cdp.send("Accessibility.getFullAXTree");
  const focus=()=>page.evaluate(()=>{
    const el=document.activeElement;
    return {tag:el?.tagName,id:el?.id||"",name:el?.getAttribute("aria-label")||el?.textContent?.trim().slice(0,150)||"",
      visible:!!el?.getClientRects().length,focusVisible:!!el?.matches(":focus-visible")};
  });
  async function screenshot(name){if(output)await page.screenshot({path:join(output,name+".png")});}
  async function names(label) {
    const tree=await ax();
    const roles=new Set(["button","link","combobox","textbox","checkbox","DisclosureTriangle","menuitem","radio","switch"]);
    const nodes=tree.nodes.filter(n=>!n.ignored&&roles.has(n.role?.value));
    const unnamed=[];
    for(const n of nodes.filter(n=>!String(n.name?.value||"").trim())){
      let dom="";
      if(n.backendDOMNodeId)try{const {node}=await cdp.send("DOM.describeNode",{backendNodeId:n.backendDOMNodeId});dom=node.nodeName+" "+(node.attributes||[]).join(" ").slice(0,100);}catch{}
      unnamed.push({role:n.role?.value,dom});
    }
    observe(label+" accessible names",nodes.length>0&&!unnamed.length,{interactive: nodes.length,unnamed});
  }
  async function tabTo(target,limit=100) {
    for(let i=0;i<limit;i++){
      if(await target.evaluate(el=>document.activeElement===el))return true;
      await page.keyboard.press("Tab");
    }
    return await target.evaluate(el=>document.activeElement===el);
  }
  // Contrast sample at actual rendered controls. Computed RGB(A) solids are
  // composited over ancestor background colors; gradients, all WCAG criteria
  // and every element are intentionally outside this focused measurement.
  async function contrastSample(target,label,{border=true,placeholder=false,labelGap=false}={}) {
    const values=await target.evaluate(el=>{
      const parse=value=>{const match=value.match(/rgba?\(([^)]+)\)/);if(!match)return [0,0,0,0];
        const parts=match[1].split(/[, /]+/).filter(Boolean).map(Number);return [parts[0],parts[1],parts[2],parts[3]??1];};
      const blend=(top,bottom)=>{const a=top[3];return [0,1,2].map(i=>top[i]*a+bottom[i]*(1-a)).concat(1);};
      const bg=node=>{let colors=[];for(let p=node;p;p=p.parentElement)colors.push(parse(getComputedStyle(p).backgroundColor));
        return colors.reverse().reduce((acc,c)=>blend(c,acc),[255,255,255,1]);};
      const lum=color=>color.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;})
        .reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
      const ratio=(a,b)=>{const x=lum(a),y=lum(b);return Math.round((Math.max(x,y)+.05)/(Math.min(x,y)+.05)*100)/100;};
      const css=getComputedStyle(el),fill=bg(el),around=bg(el.parentElement||el);
      const border=blend(parse(css.borderTopColor),fill),ring=blend(parse(css.outlineColor),around);
      const example=parse(getComputedStyle(el,"::placeholder").color);
      let gap=null;
      const label=el.closest("label");
      if(label?.firstChild?.nodeType===Node.TEXT_NODE){
        const range=document.createRange();range.selectNode(label.firstChild);
        gap=Math.round((el.getBoundingClientRect().top-range.getBoundingClientRect().bottom)*100)/100;
      }
      return {border:css.borderTopColor,fill:css.backgroundColor,around,outline:css.outlineColor,
        borderFill:ratio(border,fill),borderAround:ratio(border,around),ringAround:ratio(ring,around),
        placeholder: getComputedStyle(el,"::placeholder").color,placeholderFill:ratio(blend(example,fill),fill),gap,
        outlineOffset:css.outlineOffset,outlineWidth:css.outlineWidth,outlineStyle:css.outlineStyle,focusVisible:el.matches(":focus-visible")};
    });
    if(border)observe(label+" control border",values.borderFill>=3&&values.borderAround>=3,values);
    observe(label+" keyboard outline",values.focusVisible&&values.ringAround>=3&&parseFloat(values.outlineWidth)>=2&&values.outlineStyle==="solid",values);
    if(placeholder)observe(label+" optional placeholder contrast",values.placeholderFill>=4.5,values);
    if(labelGap)observe(label+" focus ring clears visible label",values.gap!==null&&values.gap>=parseFloat(values.outlineWidth)+parseFloat(values.outlineOffset),values);
  }
  async function axStatus(label) {
    const {root}=await cdp.send("DOM.getDocument");
    const {nodeId}=await cdp.send("DOM.querySelector",{nodeId:root.nodeId,selector:"#shell-live-status"});
    let live=false,text="";
    if(nodeId){
      const {node}=await cdp.send("DOM.describeNode",{nodeId});
      const tree=await ax();const found=tree.nodes.find(n=>n.backendDOMNodeId===node.backendNodeId);
      live=!!found&&!found.ignored&&found.role?.value==="status";
      text=await page.locator("#shell-live-status").textContent()||"";
    }
    const technical=await page.locator("#status").textContent()||"";
    observe(label+" live status",live&&!!text&&text===technical,{live,text,technical,consoleHidden:await page.locator("#console-panel").evaluate(el=>el.hidden)});
  }
  await page.goto(origin);
  await page.keyboard.press("Tab");
  const skipBefore=await focus();
  await page.keyboard.press("Enter");
  const skipAfter=await focus();
  observe("Keyboard skip targets visible main",skipBefore.name.includes("Ana içeriğe geç")&&skipAfter.id==="screen"&&skipAfter.visible,
    {before:skipBefore,after:skipAfter,href:await page.locator(".skip-link").getAttribute("href")});
  observe("Skip link semantic target is visible",await page.locator(".skip-link").getAttribute("href")==="#screen",
    {href:await page.locator(".skip-link").getAttribute("href")});
  await names("Home disconnected");
  await page.locator("#settings").click();
  await page.locator(".skip-link").focus();await page.keyboard.press("Enter");
  observe("Settings skip reaches the visible settings content",(await focus()).id==="main-content"&&
    await page.locator(".skip-link").getAttribute("href")==="#main-content",{focus:await focus()});
  await page.keyboard.press("Tab");
  observe("Settings content starts at the category search",(await focus()).id==="pref-search"&&(await focus()).visible,{focus:await focus()});
  observe("Theme remains visible in the selected settings column",await page.locator("#theme-choice").isVisible(),{themeVisible:await page.locator("#theme-choice").isVisible()});
  await page.locator("#actor").fill(owner);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  if(await page.locator("#room").inputValue()!==room.roomId){
    await page.locator("#room").selectOption(room.roomId);
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
  }
  await page.locator("#rooms-page").click();
  await page.waitForTimeout(200);
  await names("Rooms light");
  await screenshot("rooms-light");

  // Deliberately hold a genuine overview response so focus loss from async
  // room row replacement is reproducible independently of network speed.
  let entered,completed;
  const enteredPromise=new Promise(resolve=>entered=resolve);
  const completePromise=new Promise(resolve=>completed=resolve);
  overviewStarted=entered;overviewDone=completed;
  holdPromise=new Promise(resolve=>releaseOverview=resolve);held=true;
  await page.locator("#rooms-page").click();
  await Promise.race([enteredPromise,delay(5000).then(()=>{throw Error("overview not entered");})]);
  const roomCard=page.locator("#screen .roomrow button").filter({hasText:"Oyun geliştirme fixture"}).first();
  const tabbed=await tabTo(roomCard);
  const before=await focus();
  const loadingRoomState=await roomCard.innerText();
  observe("Pending room overview is labelled as loading, not a read error",
    loadingRoomState.includes("Oturum durumu yükleniyor")&&loadingRoomState.includes("Yükleniyor…")&&!loadingRoomState.includes("Bilgi alınamadı"),
    {loadingRoomState});
  release();
  await Promise.race([completePromise,delay(5000).then(()=>{throw Error("overview not released");})]);
  // Verify the new overview actually repopulated the other room before
  // accepting the focus result; a slow browser cannot pass on old DOM.
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("#screen .roomrow button")).some(el=>
    el.textContent.includes("Araştırma fixture")&&el.textContent.includes("Boş")));
  const after=await focus();
  observe("Async room overview preserves keyboard focused room",tabbed&&before.name.includes("Oyun geliştirme fixture")&&after.name.includes("Oyun geliştirme fixture")&&after.tag==="BUTTON",
    {before,after,tabbed});
  overviewStarted=undefined;overviewDone=undefined;

  const create=page.locator("#screen").getByRole("button",{name:"Oda oluştur",exact:true});
  await page.locator("#screen").focus();const reached=await tabTo(create);
  await page.keyboard.press("Enter");
  const creation=page.locator("dialog.room-create"),input=creation.locator("#room-create-name");
  await creation.waitFor();
  observe("Keyboard opens labeled room creation and focuses input",reached&&(await focus()).id==="room-create-name",{focus:await focus()});
  await names("Room creation light");
  await contrastSample(input,"Light create input",{placeholder:true,labelGap:true});
  const postsBeforeInvalidName=requests.filter(([method,path])=>method==="POST"&&path==="/api/workspaces/"+ws.workspaceId+"/rooms").length;
  await input.fill("   ");
  const invalidSubmit=creation.getByRole("button",{name:"Oda oluştur",exact:true});
  const invalidNameState={disabled:await invalidSubmit.isDisabled(),ariaInvalid:await input.getAttribute("aria-invalid"),
    describedBy:await input.getAttribute("aria-describedby"),feedback:await creation.locator("#room-create-feedback").textContent(),
    described:await input.evaluate(el=>el.getAttribute("aria-describedby").split(/\s+/).every(id=>!!document.getElementById(id))),
    postsAfterInvalidName:requests.filter(([method,path])=>method==="POST"&&path==="/api/workspaces/"+ws.workspaceId+"/rooms").length};
  observe("Whitespace-only room name explains the validation and blocks POST",
    invalidNameState.disabled&&invalidNameState.ariaInvalid==="true"&&invalidNameState.feedback.includes("yalnız boşluk")&&
      invalidNameState.described&&invalidNameState.postsAfterInvalidName===postsBeforeInvalidName,
    {...invalidNameState,postsBeforeInvalidName});
  await input.fill("");
  await screenshot("light-create-keyboard");
  await page.keyboard.press("Tab");
  observe("Tab moves to cancel while empty submit disabled",(await focus()).name==="Vazgeç",{focus:await focus()});
  await page.keyboard.press("Escape");await creation.waitFor({state:"detached"});
  const cancelled=await focus();
  observe("Room creation Escape restores keyboard trigger",cancelled.name==="Oda oluştur"&&cancelled.tag==="BUTTON",{focus:cancelled});

  const templateButton=page.locator("#screen").getByRole("button",{name:"Araştırma",exact:true});
  await page.locator("#screen").focus();const reachedTemplate=await tabTo(templateButton);
  await page.keyboard.press("Enter");
  const template=page.locator("dialog.room-template-create");
  await template.locator("#room-template-version").waitFor();
  await names("Template dialog");
  const templateFocus=await focus();
  observe("Template keyboard opens and focuses version",reachedTemplate&&templateFocus.id==="room-template-version",{focus:templateFocus});
  await page.keyboard.press("Escape");await template.waitFor({state:"detached"});await page.waitForTimeout(100);
  const afterTemplate=await focus();
  observe("Template Escape restores re-rendered keyboard trigger",afterTemplate.tag==="BUTTON"&&afterTemplate.name==="Araştırma",{focus:afterTemplate});
  await page.locator("#screen").focus();
  const add=page.locator("#screen").getByRole("button",{name:"Alt Oda Ekle",exact:true});
  const reachedAdd=await tabTo(add);await page.keyboard.press("Enter");
  await creation.waitFor();await page.keyboard.type("Keyboard created fixture");await page.keyboard.press("Enter");
  await creation.waitFor({state:"detached"});await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  observe("Keyboard child room create confirmed with visible main focus",reachedAdd&&(await focus()).id==="screen"&&store.listRooms(ws.workspaceId,owner).some(r=>r.name==="Keyboard created fixture"),{focus:await focus()});
  await axStatus("Room creation completion");
  await names("Room detail dark");

  const detailBanner=page.locator("#screen .banner");
  await page.locator("#settings").click();
  holdSessions=true;let enteredSessionRead;const sessionReadStarted=new Promise(resolve=>enteredSessionRead=resolve);
  sessionEntered=enteredSessionRead;
  await page.locator("#refresh-sessions").click();
  await Promise.race([sessionReadStarted,delay(5000).then(()=>{throw Error("held session read not entered");})]);
  const loadingChoice=await page.locator("#session option").first().textContent();
  observe("Pending session read has an explicit loading choice",loadingChoice==="Oturumlar yükleniyor…",{loadingChoice});
  sessionRelease?.();sessionEntered=undefined;
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));

  failSessions=true;
  await page.locator("#refresh-sessions").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem başarısız"));
  const failedChoice=await page.locator("#session option").first().textContent();
  observe("Failed session read explains why no sessions are shown",failedChoice.includes("Oturum bilgisi alınamadı"),{failedChoice});
  await page.locator("#rooms-page").click();
  await page.locator("#screen .roomrow button").filter({hasText:"Keyboard created fixture"}).first().click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  const failedSessionLabel=await detailBanner.innerText();
  observe("Failed session read is not presented as an empty room",
    failedSessionLabel.includes("Oturum bilgisi alınamadı")&&!failedSessionLabel.includes("Oturum yok"),
    {failedSessionLabel});

  failSessions=false;
  await page.locator("#settings").click();
  await page.locator("#refresh-sessions").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
  await page.locator("#rooms-page").click();
  await page.locator("#screen .roomrow button").filter({hasText:"Keyboard created fixture"}).first().click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  const emptySessionLabel=await detailBanner.innerText();
  observe("Successful empty session read is named as empty",
    emptySessionLabel.includes("Oturum yok")&&!emptySessionLabel.includes("alınamadı"),{emptySessionLabel});

  await page.locator("#rooms-page").click();
  await page.locator("#screen .roomrow button").filter({hasText:"Oyun geliştirme fixture"}).first().click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  const readySessionLabel=await detailBanner.innerText();
  observe("Selected room displays its loaded local session state",
    readySessionLabel.includes("Gemini")&&readySessionLabel.includes("Kayıtlı"),{readySessionLabel});

  const summary=page.locator("#screen .menu summary");
  const reachedMenu=await tabTo(summary);
  await page.keyboard.press("Enter");
  observe("Keyboard opens named details disclosure",reachedMenu&&await summary.evaluate(el=>el.parentElement.open),{focus:await focus()});
  await page.keyboard.press("Tab");
  const itemFocus=await focus();
  observe("Keyboard reaches first enabled room menu item",itemFocus.name==="Odayı düzenle"&&itemFocus.tag==="BUTTON",{focus:itemFocus});
  await names("Open room menu dark");
  await contrastSample(page.locator("#screen .menu .popup").getByRole("button",{name:"Odayı düzenle",exact:true}),"Dark menu item",{border:false});
  await screenshot("dark-menu-keyboard");
  await page.keyboard.press("Escape");
  observe("Menu Escape closes and restores disclosure",!(await summary.evaluate(el=>el.parentElement.open))&&await summary.evaluate(el=>document.activeElement===el),{focus:await focus()});
  await page.keyboard.press("Enter");await page.keyboard.press("Tab");await page.keyboard.press("Enter");
  const edit=page.locator('dialog.admin[aria-label="Odayı düzenle"]');
  await edit.waitFor();await page.keyboard.press("Escape");await edit.waitFor({state:"detached"});
  const afterEdit=await focus();
  observe("Room edit dialog Escape restores three-dot disclosure",await summary.evaluate(el=>document.activeElement===el),
    {focus:afterEdit,open:await summary.evaluate(el=>el.parentElement.open)});

  // Narrow geometry + dark room creation: reference colors remain unchanged.
  await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("dark");
  await page.locator("#rooms-page").click();await page.waitForTimeout(100);
  await page.setViewportSize({width:390,height:844});
  await page.locator("#screen").focus();await tabTo(create);
  await page.keyboard.press("Enter");await creation.waitFor();
  await contrastSample(input,"Dark create input",{placeholder:true,labelGap:true});
  const dialogBounds=await creation.evaluate(el=>({width:el.getBoundingClientRect().width,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth}));
  observe("Narrow room modal fits viewport",dialogBounds.width<=390&&dialogBounds.scrollWidth<=dialogBounds.clientWidth+1,dialogBounds);
  await screenshot("dark-narrow-create-keyboard");
  await page.keyboard.press("Escape");await creation.waitFor({state:"detached"});

  // Force the light theme on room detail as a second focus/keyboard proof.
  await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("light");
  await page.locator("#rooms-page").click();await page.waitForTimeout(100);
  const rowDots=page.locator("#screen").getByRole("button",{name:"Keyboard created fixture yönetimi",exact:true});
  await page.locator("#screen").focus();const reachedDots=await tabTo(rowDots);
  await page.keyboard.press("Enter");await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  observe("Narrow keyboard room-row dots opens management",reachedDots,{focus:await focus()});
  await tabTo(summary);await page.keyboard.press("Enter");await page.keyboard.press("Tab");
  const popup=page.locator("#screen .menu .popup");
  const geometry=await popup.evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,viewport:innerWidth,scroll:document.documentElement.scrollWidth};});
  observe("Narrow light open room menu fits horizontally",geometry.left>=0&&geometry.right<=geometry.viewport+1&&geometry.scroll<=geometry.viewport+1,geometry);
  await names("Narrow light menu");
  await contrastSample(popup.getByRole("button",{name:"Odayı düzenle",exact:true}),"Light shell dark menu item",{border:false});
  await screenshot("light-narrow-menu-keyboard");
  await page.emulateMedia({forcedColors:"active"});
  const forced=await popup.getByRole("button",{name:"Odayı düzenle",exact:true}).evaluate(el=>{
    const style=getComputedStyle(el);return {focused:el.matches(":focus-visible"),width:style.outlineWidth,kind:style.outlineStyle,color:style.outlineColor};
  });
  observe("Forced colors retains keyboard outline",forced.focused&&parseFloat(forced.width)>=2&&forced.kind==="solid",forced);
  await page.emulateMedia({forcedColors:"none"});
  await page.keyboard.press("Escape");
  assert.deepEqual(errors,[]);
  assert.equal(requests.filter(([method,path])=>method==="POST"&&path==="/api/workspaces/"+ws.workspaceId+"/rooms").length,1);
  assert.ok(!requests.some(([method,path])=>method==="POST"&&(/\/acp\/sessions$|\/mcp\/servers$|\/call$/.test(path))));
  console.log("SUMMARY "+JSON.stringify({mode:strict?"strict":"baseline",checks:observations.length,failed:observations.filter(x=>!x.ok).map(x=>x.test)}));
  if(strict)assert.deepEqual(observations.filter(x=>!x.ok),[],"focused accessibility regression");
}finally{
  release();await browser?.close();
  await Promise.allSettled([mcpManager.stopAll(),acpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
