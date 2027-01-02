/** Actual loopback Settings keyboard workflow with disposable development identity. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,rmSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,isAbsolute,dirname} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_SETTINGS_A11Y_OUTPUT;
if(output&&!isAbsolute(output)) throw Error("Absolute screenshot fixture output required.");
if(output)mkdirSync(output,{recursive:true});
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1") throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const root=fileURLToPath(new URL("../",import.meta.url)),tmp=mkdtempSync(join(tmpdir(),"uap-settings-keyboard-"));
let server,browser,ended;
try{
 mkdirSync(join(tmp,"home"));
 server=spawn(process.execPath,[join(root,"dist/server.js")],{cwd:root,env:{
  PATH:dirname(process.execPath),HOME:join(tmp,"home"),TMPDIR:tmp,NODE_ENV:"development",UAP_ENABLE_INSECURE_DEV_AUTH:"true",
  UAP_STORAGE:"memory",UAP_WORKSPACE_ROOT:join(tmp,"workspaces"),HOST:"127.0.0.1",PORT:"0"
 },stdio:["ignore","pipe","pipe"]});
 let startup="";server.stdout.on("data",c=>startup+=String(c));ended=new Promise(r=>server.once("exit",r));
 let port;for(let i=0;i<200&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(startup)?.[1];if(!port)await new Promise(r=>setTimeout(r,25))}
 assert.ok(port,"Disposable local server did not start");
 const origin="http://127.0.0.1:"+port;
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 for(const viewport of [{width:1280,height:900},{width:375,height:812}]){
  const context=await browser.newContext({viewport,serviceWorkers:"block"}),requests=[],errors=[];
  let holdIdentity=false,releaseIdentity,identityArrived;
  await context.route("**/*",async route=>{
   const r=route.request(),url=new URL(r.url());
   if(url.origin!==origin){errors.push("external request");return route.abort()}
   requests.push([r.method(),url.pathname]);
   if(holdIdentity&&url.pathname==="/api/identity"){identityArrived?.();await new Promise(resolve=>releaseIdentity=resolve);holdIdentity=false;}
   return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  const focused=()=>page.evaluate(()=>document.activeElement.id||document.activeElement.tagName);
  const press=async(selector,key="Enter")=>{await page.locator(selector).focus();await page.keyboard.press(key);};
  await page.goto(origin+"/");await page.locator("#astra").waitFor();
  await press("#settings");assert.equal(await focused(),"main-content");
  // Skip the navigation and land at the settings content navigator.
  await press(".skip-link");assert.equal(await focused(),"main-content");
  await page.keyboard.press("Tab");assert.equal(await focused(),"pref-search");
  assert.equal(await page.getByRole("searchbox",{name:"Ayar ara"}).count(),1);
  assert.equal(await page.getByRole("combobox",{name:"Tema"}).count(),1);
  assert.match(await page.locator("#main-content").ariaSnapshot(),/navigation "Ayar bölümleri".*\n[\s\S]*heading "Görünüm".*\n[\s\S]*combobox "Tema"/);
  await page.keyboard.press("Tab");assert.equal(await page.locator("#pref-results button").first().evaluate(el=>el===document.activeElement),true);
  assert.equal(await page.getByRole("searchbox",{name:"Ayar ara"}).count(),1);
  assert.equal(await page.locator("#pref-results button").count(),8);
  await page.locator("#pref-search").focus();
  await page.keyboard.type("olmayan-fixture");assert.equal(await page.locator("#pref-results button").count(),0);
  assert.match(await page.locator("#pref-match").textContent(),/Eşleşme yok/);
  await page.keyboard.press("Escape");assert.equal(await page.locator("#pref-results button").count(),8);
  await page.keyboard.type("izin");await page.keyboard.press("Enter");
  assert.equal(await focused(),"prompt-title");assert.equal(await page.locator("#pref-results [aria-current=location]").textContent(),"İstemler ve izinler");
  assert.equal(await page.locator("#pref-show-all").isVisible(),true,"Selecting a category enters the focused section view");
  assert.equal(await page.locator("#theme-choice").isVisible(),false,"Other sections are intentionally hidden in focused view");
  assert.equal(await page.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle),"solid");
  await page.locator("#pref-show-all").click();assert.equal(await focused(),"prompt-title");
  assert.equal(await page.locator("#theme-choice").isVisible(),true,"Show-all restores the full settings view");
  for(const palette of ["light","dark"]){
   await page.locator("#theme-choice").selectOption(palette);
   await page.waitForFunction(value=>document.body.classList.contains("light")===(value==="light"),palette);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),viewport.width);
   assert.match(await page.locator("#main-content").ariaSnapshot(),/heading "Yerel bağlantı"/);
   if(output)await page.screenshot({path:join(output,`settings-${viewport.width}-${palette}.png`)});
  }
  assert.equal(requests.some(([method,url])=>method!=="GET"||url.startsWith("/api/")),false,"Presentation navigation must not invoke local API");
  // Successful activation does not strand focus on body while the button is disabled.
  await press("#connect");await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  assert.equal(await focused(),"disconnect");
  assert.equal(await page.getByRole("button",{name:"Bağlantıyı kes",exact:true}).count(),1);
  const count=requests.length;await press("#disconnect");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Bağlantı kesildi"));
  assert.equal(await focused(),"connect");assert.equal(await page.locator("#disconnect").isHidden(),true);assert.equal(requests.length,count);
  // If the user deliberately leaves while the read is in-flight, completion
  // must not force the old connection controls back into focus.
  holdIdentity=true;const arrived=new Promise(resolve=>identityArrived=resolve);
  await press("#connect");await arrived;await page.locator("#pref-search").focus();releaseIdentity();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  assert.equal(await focused(),"pref-search");
  await press("#disconnect");
  await page.locator("#actor").fill("");await press("#connect");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Bağlantı kurulamadı"));
  assert.equal(await focused(),"identity-title","Failed connection keeps focus in its section");
  assert.equal(await page.locator("#status").getAttribute("data-error"),"true","Connection error stays styled even when the explanation has no error keyword");
  await page.locator("#actor").fill("user_owner");await press("#connect");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  assert.equal(await page.locator("#status").getAttribute("data-error"),"false","Successful retry clears error styling");
  assert.deepEqual(errors,[]);
  console.log("PASS "+viewport.width+"x"+viewport.height+": named theme/search controls, skip to first setting, search empty/Escape/jump, focus ring, both themes, focus recovery and no focus stealing during in-flight identity read");
  await context.close();
 }
}finally{
 if(browser)await browser.close();if(server){server.kill("SIGTERM");await Promise.race([ended,new Promise(r=>setTimeout(r,5000))]);if(server.exitCode===null&&server.signalCode===null)server.kill("SIGKILL")}
 rmSync(tmp,{recursive:true,force:true});
}
