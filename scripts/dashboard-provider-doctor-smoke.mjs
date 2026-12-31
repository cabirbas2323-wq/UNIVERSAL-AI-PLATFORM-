/** Actual CLI metadata report + local Chromium dashboard; no real provider
 * launch, login, command path disclosure, environment upload or network. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {mkdtempSync,writeFileSync,rmSync,chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_PROVIDER_DOCTOR_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Explicit isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const temp=mkdtempSync(join(tmpdir(),"uap-provider-doctor-report-"));
let browser,server,acpManager,mcpManager;
try{
 // These fixture files are metadata candidates only; no executable runs.
 const windows=process.platform==="win32";
 const fake=join(temp,windows?"codex-acp.cmd":"codex-acp");writeFileSync(fake,"PRIVATE-FIXTURE-NOT-EXECUTED");if(!windows)chmodSync(fake,0o700);
 const agy=join(temp,windows?"agy.cmd":"agy");writeFileSync(agy,"PRIVATE-AGY-FIXTURE-NOT-EXECUTED");if(!windows)chmodSync(agy,0o700);
 const wrong=join(temp,windows?"gemini.cmd":"gemini");writeFileSync(wrong,"PRIVATE-NONEXECUTABLE-FIXTURE");if(!windows)chmodSync(wrong,0o600);
 const cli=fileURLToPath(new URL("./acp-provider-doctor.mjs",import.meta.url));
 const run=spawnSync(process.execPath,[cli,"--trusted-local-path","--json"],{encoding:"utf8",env:{PATH:temp,...(windows?{PATHEXT:".CMD",SystemRoot:process.env.SystemRoot}:{}),HOME:temp},timeout:10000});
 assert.equal(run.status,0);assert.doesNotMatch(run.stdout,/PRIVATE|uap-provider-doctor-report/);
 const report=JSON.parse(run.stdout);assert.equal(report.results[0].status,"candidate_present");assert.equal(report.results[1].status,"not_found");
 process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
 const imported=await import("../dist/server.js");({acpManager,mcpManager}=imported);
 server=imported.app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j);});
 const origin="http://127.0.0.1:"+server.address().port;
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 const requests=[],errors=[];
 await context.route("**/*",async route=>{const q=route.request(),u=new URL(q.url());if(u.origin!==origin){errors.push("external request");return route.abort();}requests.push([q.method(),u.pathname]);return route.continue();});
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));await page.goto(origin+"/#settings");
 const detail=page.locator("#provider-doctor-ui"),field=page.locator("#provider-doctor-report"),results=page.locator("#provider-doctor-results"),feedback=page.locator("#provider-doctor-status"),inspect=page.locator("#provider-doctor-check");
 await detail.locator("summary").click();
 const command=page.locator("#provider-doctor-command"),copy=page.locator("#provider-doctor-select"),before=requests.length;
 await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{window.__uapCopiedCommand=text;}}}));
 await copy.click();await feedback.getByText(/Komut panoya kopyalandı/).waitFor();
 assert.equal(await page.evaluate(()=>window.__uapCopiedCommand),await command.inputValue());
 assert.match(await page.locator("#provider-doctor-command-help").innerText(),/UAP kaynak klasöründeki terminale/);
 await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async()=>{throw Error("clipboard-denied");}}}));
 await copy.click();await feedback.getByText(/Ctrl\+C ile kopyalayıp/).waitFor();
 assert.equal(await command.evaluate(el=>el.selectionStart===0&&el.selectionEnd===el.value.length),true);
 assert.equal(requests.length,before,"copying or selecting the fixed command makes no API request");
 await field.fill(run.stdout);await inspect.click();await feedback.getByText(/Rapor biçimi doğrulandı/).waitFor();
 assert.equal(await field.inputValue(),"");assert.equal(await results.locator("li").count(),4);
 assert.match(await results.innerText(),/Codex · Komut adayı bulundu/);
 assert.match(await results.innerText(),/Antigravity · Komut adayı bulundu/);
 assert.match(await results.innerText(),/Claude · İncelenen PATH'te aday yok/);
 assert.doesNotMatch(await results.innerText(),/PRIVATE|uap-provider-doctor-report/);assert.equal(requests.length,before);
 assert.equal(await page.evaluate(()=>Object.values(localStorage).some(v=>String(v).includes("explicit-local-path-metadata"))),false);
 if(output)await page.screenshot({path:join(output,"provider-doctor-report.png")});
 console.log("PASS actual standalone CLI metadata result rendered locally, candidate only, no requests/provider launch or raw path");
 for(const raw of ["{\"secret\":\"PRIVATE-PASTE-FIXTURE\"}",JSON.stringify({...report,verified:true}),JSON.stringify(report).replace('"verified":false','"verified":true,"verified":false'),JSON.stringify(report).replace('"not_found"','"candidate_present"')]){
  await field.fill(raw);await inspect.click();await feedback.getByText(/biçimi doğrulanamadı/).waitFor();assert.equal(await field.inputValue(),"");assert.equal(await results.locator("li").count(),0);
 }
 assert.doesNotMatch(await page.locator("body").innerText(),/PRIVATE-PASTE-FIXTURE/);assert.equal(requests.length,before);
 await field.fill(run.stdout);await inspect.click();await feedback.getByText(/Rapor biçimi doğrulandı/).waitFor();
 await page.locator("#home").click();await page.locator("#settings").click();
 assert.equal(await results.locator("li").count(),0);assert.equal(await field.inputValue(),"");
 assert.deepEqual(errors,[]);assert.equal(requests.filter(([method])=>method!=="GET").length,0);
 console.log("PASS fabricated readiness, duplicate keys, arbitrary pasted secrets and contradictory statuses rejected; navigation clears report");
 await context.close();
}finally{
 if(browser)await browser.close();if(acpManager)await acpManager.stopAll();if(mcpManager)await mcpManager.stopAll();
 if(server)await new Promise(r=>{server.closeAllConnections();server.close(r);});rmSync(temp,{recursive:true,force:true});
}
