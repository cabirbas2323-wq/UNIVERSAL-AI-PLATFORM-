/** Real browser with synthetic user-selected file buffers. No disk discovery,
 * upload, AI request, clipboard transfer or persistence in this feature. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
const output=process.env.UAP_LOCAL_FILE_OUTPUT;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||
   process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const owner="file_fixture_owner", outsider="file_fixture_other";
const ws=store.createWorkspace("Dosya fixture",owner);
const room=store.createRoom(ws.workspaceId,owner,"Kod fixture");
const privateWs=store.createWorkspace("Other fixture",outsider);
store.createRoom(privateWs.workspaceId,outsider,"Other room");
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port;
let browser;
const requests=[],errors=[];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  // Count actual Blob reads only within disposable fixture. A held promise
  // reproduces selecting/closing before a local asynchronous read completes.
  await context.addInitScript(()=>{
    const original=File.prototype.arrayBuffer;
    window.__fixtureFileReads=0;window.__fixtureHold=false;
    File.prototype.arrayBuffer=async function(){
      window.__fixtureFileReads++;
      const result=await original.call(this);
      if(window.__fixtureHold){await new Promise(resolve=>window.__fixtureReleaseRead=resolve);}
      return result;
    };
  });
  await context.route("**/*",route=>{
    const req=route.request();
    if(!req.url().startsWith(origin+"/")){errors.push("unexpected external destination");return route.abort()}
    requests.push([req.method(),new URL(req.url()).pathname,req.postData()]);
    return route.continue();
  });
  const page=await context.newPage();page.setDefaultTimeout(12000);page.on("pageerror",e=>errors.push(e.message));
  const screen=page.locator("#screen"),modal=page.getByRole("dialog",{name:"Yerel kod ve dosya önizlemesi"});
  const input=modal.locator("#local-code-file"),choose=modal.getByRole("button",{name:"Yerel metin veya kod dosyası seç",exact:true}),preview=modal.getByRole("button",{name:"Önizle",exact:true}),
    result=modal.getByLabel("Yerel metin veya kod",{exact:true}),status=modal.locator(".local-file-status");
  const readCount=()=>page.evaluate(()=>window.__fixtureFileReads);
  const setFile=(name,data,type="text/plain")=>input.setInputFiles({name,mimeType:type,buffer:Buffer.isBuffer(data)?data:Buffer.from(data)});
  const close=async()=>{await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"})};
  async function connect(actor){
    await page.locator("#settings").click();await page.locator("#actor").fill(actor);await page.locator("#connect").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    await page.locator("#rooms-page").click();
  }
  await page.goto(origin);await connect(owner);
  await screen.getByRole("button",{name:/Dosya fixture/}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
  await page.waitForFunction(()=>Array.from(document.querySelectorAll(".subrooms .roomrow")).some(x=>x.textContent.includes("Boş")));
  // Use a real dark theme for the first screenshot, then light/mobile below.
  await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("dark");
  await page.locator("#rooms-page").click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll(".subrooms .roomrow")).some(x=>x.textContent.includes("Boş")));
  // Quick action in main-room overview.
  await screen.getByRole("button",{name:"Dosya önizle",exact:true}).click();await modal.waitFor();
  assert.equal(await choose.evaluate(el=>document.activeElement===el),true);
  const requestBefore=requests.length;
  const source='// fixture only\nconst value = "<img src=x onerror=alert(1)>";\n';
  await setFile("fixture.ts",source);
  assert.equal(await readCount(),0);
  assert.equal(await result.textContent(),"Henüz dosya okunmadı.");
  await preview.click();await page.waitForFunction(()=>document.querySelector(".local-file-status").textContent.includes("Yerel önizleme hazır"));
  assert.equal(await readCount(),1);assert.equal(await result.textContent(),source);
  assert.equal(await result.locator("img").count(),0);
  assert.match(await modal.locator(".local-file-metadata").textContent(),/fixture.ts.*bayt.*3 satır/);
  assert.equal(requests.length,requestBefore);
  if(output)await page.screenshot({path:join(output,"room-local-code-dark.png")});
  console.log("PASS explicit select then read, literal safe code text, no upload, prompt or network request");
  await setFile("fixture.exe","dummy");
  assert.equal(await readCount(),1);assert.equal(await preview.isDisabled(),true);
  assert.equal(await result.textContent(),"Henüz dosya okunmadı.");
  await setFile("oversize.txt",Buffer.alloc(128*1024+1,65));
  assert.equal(await readCount(),1);assert.equal(await preview.isDisabled(),true);
  await setFile("invalid.txt",Buffer.from([0xff,0xfe,0xfd]));
  await preview.click();await page.waitForFunction(()=>document.querySelector(".local-file-status").textContent.includes("Geçerli UTF-8"));
  assert.equal(await result.textContent(),"Dosya önizlenemedi.");
  await setFile("binary.txt",Buffer.from([65,0,66]));
  await preview.click();await page.waitForFunction(()=>document.querySelector(".local-file-status").textContent.includes("Geçerli UTF-8"));
  assert.equal(await result.textContent(),"Dosya önizlenemedi.");
  assert.equal(requests.length,requestBefore);
  console.log("PASS extension and byte cap rejected before read; malformed UTF-8 and binary control rejected after explicit read");
  await setFile("unicode.txt","a\u202eb");
  await preview.click();await page.waitForFunction(()=>document.querySelector(".local-file-status").textContent.includes("kaçış"));
  assert.equal(await result.textContent(),"a\\u{202E}b");
  await modal.getByRole("button",{name:"Seçimi temizle"}).click();
  assert.equal(await result.textContent(),"Henüz dosya okunmadı.");
  assert.equal(await choose.evaluate(el=>el===document.activeElement),true);
  assert.equal(await input.evaluate(el=>el.files.length===0),true);
  console.log("PASS bidi control visible as escape and clear removes selected bytes/focus returns");
  // Hold one synthetic file read, replace selection while it is pending.
  await page.evaluate(()=>window.__fixtureHold=true);
  await setFile("old.txt","STALE-FILE-BYTES");await preview.click();
  await page.waitForFunction(()=>typeof window.__fixtureReleaseRead==="function");
  await setFile("fresh.txt","FRESH-FILE-BYTES");
  await page.evaluate(()=>{window.__fixtureHold=false;window.__fixtureReleaseRead();delete window.__fixtureReleaseRead;});
  await preview.click();await page.waitForFunction(()=>document.querySelector(".local-file-output").textContent==="FRESH-FILE-BYTES");
  assert.doesNotMatch(await modal.textContent(),/STALE-FILE-BYTES/);
  await page.evaluate(()=>window.__fixtureHold=true);
  await setFile("closed.txt","CLOSED-FILE-BYTES");await preview.click();
  await page.waitForFunction(()=>typeof window.__fixtureReleaseRead==="function");
  await close();
  await page.evaluate(()=>{window.__fixtureHold=false;window.__fixtureReleaseRead();delete window.__fixtureReleaseRead;});
  await screen.getByRole("button",{name:"Dosya önizle",exact:true}).click();await modal.waitFor();
  assert.equal(await result.textContent(),"Henüz dosya okunmadı.");
  assert.equal(await input.evaluate(el=>el.files.length),0);
  assert.equal(await preview.isDisabled(),true);assert.equal(requests.length,requestBefore);
  console.log("PASS late read cannot overwrite reselected file or reopen closed preview; no network");
  await close();
  // Direct room UI and narrow light theme.
  await screen.locator(".roomrow button").filter({hasText:"Kod fixture"}).first().click();
  await page.waitForFunction(()=>document.querySelector("#screen").getAttribute("aria-label")==="Oda yönetimi");
  await page.locator("#settings").click();await page.locator("#theme-choice").selectOption("light");
  await page.locator("#rooms-page").click();
  await screen.locator(".roomrow button").filter({hasText:"Kod fixture"}).first().click();
  await page.waitForFunction(()=>document.querySelector("#screen").getAttribute("aria-label")==="Oda yönetimi");
  await page.setViewportSize({width:320,height:800});
  await screen.getByRole("button",{name:"Kod / Dosyalar",exact:true}).click();await modal.waitFor();
  assert.equal(await modal.evaluate(el=>el.getBoundingClientRect().width<=320&&el.scrollWidth<=el.clientWidth+1),true);
  assert.equal(await modal.getByRole("button",{name:"Kapat",exact:true}).evaluate(el=>getComputedStyle(el).whiteSpace),"nowrap");
  assert.equal(await page.locator("body").evaluate(el=>el.classList.contains("light")),true);
  await setFile("mobile.md","# Yerel fixture");await preview.click();
  await page.waitForFunction(()=>document.querySelector(".local-file-output").textContent==="# Yerel fixture");
  if(output)await page.screenshot({path:join(output,"room-local-code-mobile-light.png")});
  await page.keyboard.press("Escape");await modal.waitFor({state:"detached"});
  assert.equal((await screen.textContent()).includes("Yerel fixture"),false);
  console.log("PASS room entry, mobile light layout, Escape clears local code rather than sharing with room");
  await page.setViewportSize({width:1280,height:900});
  await screen.getByRole("button",{name:"Kod / Dosyalar",exact:true}).click();await modal.waitFor();
  await page.evaluate(()=>window.__fixtureHold=true);
  await setFile("revoked.txt","REVOKED-FILE-BYTES");await preview.click();
  await page.waitForFunction(()=>typeof window.__fixtureReleaseRead==="function");
  // Test-only programmatic local disconnect while the native modal is open.
  await page.evaluate(()=>document.querySelector("#disconnect").click());
  await page.waitForFunction(()=>document.querySelector(".local-file-status")?.textContent.includes("kimlik değişti"));
  await page.evaluate(()=>{window.__fixtureHold=false;window.__fixtureReleaseRead();delete window.__fixtureReleaseRead;});
  assert.equal(await preview.isDisabled(),true);assert.equal(await input.evaluate(el=>el.files.length),0);
  assert.doesNotMatch(await modal.textContent(),/REVOKED-FILE-BYTES/);
  await close();
  console.log("PASS test-only identity invalidation during held file read clears the private result and disables preview");
  await connect(outsider);
  assert.equal((await screen.textContent()).includes("Kod fixture"),false);
  assert.equal((await screen.textContent()).includes("FRESH-FILE-BYTES"),false);
  assert.equal(requests.some(x=>x[0]!=="GET"&&x[0]!=="HEAD"),false);
  assert.equal(JSON.stringify(requests).includes("FILE-BYTES"),false);
  assert.deepEqual(errors,[]);
  console.log("PASS identity isolation, no file bytes in any request, zero writes or external requests");
}finally{
  if(browser)await browser.close();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(r=>server.close(r));
}
