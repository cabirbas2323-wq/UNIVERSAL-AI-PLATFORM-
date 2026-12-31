/** Actual local Chromium settings category-focus workflow; no accounts or remote calls. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,rmSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,isAbsolute,dirname} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_SETTINGS_FOCUS_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required.");
if(output)mkdirSync(output,{recursive:true});
const {chromium}=await import(pathToFileURL(mod).href);
const root=fileURLToPath(new URL("../",import.meta.url)),tmp=mkdtempSync(join(tmpdir(),"uap-settings-focus-"));
let server,browser,ended;
try{
 mkdirSync(join(tmp,"home"));
 server=spawn(process.execPath,[join(root,"dist/server.js")],{cwd:root,env:{
  PATH:dirname(process.execPath),HOME:join(tmp,"home"),TMPDIR:tmp,NODE_ENV:"development",UAP_ENABLE_INSECURE_DEV_AUTH:"true",
  UAP_STORAGE:"memory",UAP_WORKSPACE_ROOT:join(tmp,"workspaces"),HOST:"127.0.0.1",PORT:"0"
 },stdio:["ignore","pipe","pipe"]});
 let startup="";server.stdout.on("data",chunk=>startup+=String(chunk));ended=new Promise(resolve=>server.once("exit",resolve));
 let port;for(let i=0;i<200&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(startup)?.[1];if(!port)await new Promise(resolve=>setTimeout(resolve,25));}
 assert.ok(port,"Disposable local server did not start");const origin="http://127.0.0.1:"+port;
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 for(const viewport of [{width:390,height:812},{width:1440,height:900}]){
  const context=await browser.newContext({viewport,serviceWorkers:"block"}),errors=[],requests=[];
  await context.route("**/*",async route=>{const request=route.request(),url=new URL(request.url());
   if(url.origin!==origin){errors.push("external request");return route.abort();}
   requests.push([request.method(),url.pathname]);return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));
  await page.goto(origin+"/#settings");await page.locator("#pref-search").waitFor();
  const panels=page.locator("#console-panel .pref-body>section[aria-labelledby]");
  const visibleSections=()=>panels.evaluateAll(items=>items.filter(item=>!item.hidden).length);
  assert.equal(await page.locator("#pref-show-all").isHidden(),true,"All remains available on first entry");
  assert.equal(await page.locator("#theme-choice").isVisible(),true);
  assert.equal(await visibleSections(),7);
  const fullHeight=await page.evaluate(()=>document.documentElement.scrollHeight);
  const historyBefore=await page.evaluate(()=>history.length),hashBefore=await page.evaluate(()=>location.hash);
  assert.equal(hashBefore,"#settings");
  await page.locator("#provider-doctor-ui").evaluate(node=>node.open=true);
  await page.locator("#provider-doctor-report").fill('{"synthetic":"draft-kept"}');
  const draft=await page.locator("#provider-doctor-report").inputValue();
  const identityStatus=await page.locator("#identity-detail").textContent();
  await page.locator("#pref-search").fill("izin");await page.keyboard.press("Enter");
  await page.waitForFunction(()=>document.activeElement?.id==="prompt-title");
  assert.equal(await visibleSections(),1);assert.equal(await page.locator("#pref-results [aria-current=location]").textContent(),"İstemler ve izinler");
  assert.match(await page.locator("#pref-view-status").textContent(),/Odaklı görünüm: İstemler ve izinler/);
  assert.equal(await page.locator("#pref-show-all").isVisible(),true);
  const focusedHeight=await page.evaluate(()=>document.documentElement.scrollHeight);
  assert.ok(focusedHeight<fullHeight,"Focused view reduces document height");
  assert.equal(await page.evaluate(()=>location.hash),"#settings");
  assert.equal(await page.evaluate(()=>history.length),historyBefore,"Category choice does not add browser history entries");
  assert.equal(await page.locator("#identity-detail").textContent(),identityStatus,"Authority/status remains in DOM unchanged");
  assert.equal(await page.locator("#provider-doctor-report").inputValue(),draft,"Hidden section keeps form draft");
  const focusMetrics={viewport:viewport.width,fullHeight,focusedHeight,reduction:fullHeight-focusedHeight};
  console.log("FOCUS-MEASURE",JSON.stringify(focusMetrics));
  if(output&&viewport.width===390)await page.screenshot({path:join(output,"settings-focused-prompt-before-theme.png"),fullPage:true});
  await page.locator("#pref-show-all").click();
  assert.equal(await visibleSections(),7);assert.equal(await page.locator("#pref-show-all").isHidden(),true);
  assert.equal(await page.evaluate(()=>document.activeElement.id),"prompt-title","Show-all action restores focus to the selected section");
  assert.equal(await page.locator("#provider-doctor-report").inputValue(),draft);
  await page.locator("#pref-search").fill("rss");assert.equal(await page.locator("#pref-results button").count(),1);
  assert.equal(await page.locator("#pref-results button").textContent(),"Durum ve denetim");
  await page.keyboard.press("Enter");await page.waitForFunction(()=>document.activeElement?.id==="inspection-title");
  assert.equal(await visibleSections(),1);assert.match(await page.locator("#pref-view-status").textContent(),/Odaklı görünüm: Durum ve denetim/);
  await page.locator("#pref-search").fill("izin");await page.keyboard.press("Enter");
  await page.waitForFunction(()=>document.activeElement?.id==="prompt-title");
  await page.locator("#pref-search").fill("tema");assert.equal(await page.locator("#pref-results button").count(),1);
  await page.keyboard.press("Enter");await page.waitForFunction(()=>document.activeElement?.id==="theme-choice");
  assert.equal(await page.locator("#theme-choice").isVisible(),true);assert.equal(await visibleSections(),0);
  assert.match(await page.locator("#pref-view-status").textContent(),/Odaklı görünüm: Görünüm/);
  for(const palette of ["dark","light"]){
   await page.locator("#pref-search").fill("tema");await page.keyboard.press("Enter");
   await page.waitForFunction(()=>document.activeElement?.id==="theme-choice");
   await page.locator("#theme-choice").selectOption(palette);
   await page.waitForFunction(value=>document.body.classList.contains("light")===(value==="light"),palette);
   const layout=await page.evaluate(()=>{
    const index=document.querySelector("#pref-index").getBoundingClientRect();
    const panel=document.querySelector(".pref-appearance").getBoundingClientRect();
    return {viewport:innerWidth,index:{x:index.x,y:index.y,right:index.right,bottom:index.bottom},panel:{x:panel.x,y:panel.y,right:panel.right,bottom:panel.bottom},documentWidth:document.documentElement.scrollWidth};
   });
   assert.equal(layout.documentWidth,viewport.width,"settings layout fits viewport");
   if(viewport.width>860)assert.ok(layout.panel.x>=layout.index.right-1&&layout.panel.y<layout.index.bottom,"wide settings panel sits beside the navigator");
   else assert.ok(layout.panel.y>layout.index.bottom,"narrow settings panel follows the navigator");
   console.log("SETTINGS-LAYOUT",JSON.stringify({...layout,palette}));
   if(output)await page.screenshot({path:join(output,`settings-appearance-${viewport.width}-${palette}.png`),fullPage:true});
   await page.locator("#pref-search").fill("izin");await page.keyboard.press("Enter");
   await page.waitForFunction(()=>document.activeElement?.id==="prompt-title");
   assert.equal(await visibleSections(),1);assert.equal(await page.locator("#theme-choice").isVisible(),false);
   assert.equal(await page.evaluate(()=>location.hash),"#settings");assert.equal(await page.evaluate(()=>history.length),historyBefore);
   if(output)await page.screenshot({path:join(output,`settings-focused-${viewport.width}-${palette}.png`),fullPage:true});
   await page.locator("#pref-search").fill("rss");assert.equal(await page.locator("#pref-results button").count(),1);
   assert.match(await page.locator("#pref-view-status").textContent(),/Odaklı görünüm: İstemler ve izinler/,"Search results preserve the focused section");
   assert.equal(await panels.filter({has:page.locator("#inspection-title")}).count(),1);
   assert.equal(await visibleSections(),1,"Search results do not replace or clear the selected view");
   await page.locator("#pref-search").fill("izin");await page.keyboard.press("Enter");
   assert.equal(await page.locator("#provider-doctor-report").inputValue(),draft);
   await page.locator("#pref-show-all").click();assert.equal(await visibleSections(),7);
  }
  assert.deepEqual(errors,[]);assert.equal(requests.some(([method,path])=>method!=="GET"||path.startsWith("/api/")),false,"View/search/theme interactions do not call APIs");
  await page.reload();await page.waitForFunction(()=>document.querySelector("#pref-search"));
  assert.equal(await page.evaluate(()=>location.hash),"#settings");assert.equal(await page.locator("#pref-show-all").isHidden(),true);
  assert.equal(await visibleSections(),7,"Reload returns to the intact all-sections route");
  assert.equal(await page.locator("#theme-choice").inputValue(),"light","Only selected appearance preference persists");
  console.log("PASS settings focus "+viewport.width+"px: category focus, show-all, Turkish search, preserved draft/status, theme, unchanged hash/history, reload and no API mutation");
  await context.close();
 }
}finally{
 if(browser)await browser.close();
 if(server){server.kill("SIGTERM");await Promise.race([ended,new Promise(resolve=>setTimeout(resolve,5000))]);if(server.exitCode===null&&server.signalCode===null)server.kill("SIGKILL");}
 rmSync(tmp,{recursive:true,force:true});
}
