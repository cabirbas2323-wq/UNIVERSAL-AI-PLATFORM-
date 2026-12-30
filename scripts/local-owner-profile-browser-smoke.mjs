/** Actual Chromium + two separate local runtime starts with a synthetic profile.
 * No account, external network, existing profile, provider or personal files. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath,pathToFileURL } from "node:url";
import { initializeLocalOwnerProfile } from "./local-owner-profile.mjs";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_PROFILE_UI_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(output&&!isAbsolute(output)))throw Error("Trusted explicit local Chromium fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const scratch=await realpath(await mkdtemp(join(tmpdir(),"uap-profile-browser-")));
const profile=join(scratch,"Profile Ö synthetic");
const {token}=initializeLocalOwnerProfile(profile);
const entry=fileURLToPath(new URL("./launch-local.mjs",import.meta.url));
const env={PATH:process.env.PATH,HOME:scratch,USERPROFILE:scratch,SystemRoot:process.env.SystemRoot,HOST:"127.0.0.1",PORT:"0",TMPDIR:scratch};
let browser,child,done,log="",workspace,room;const errors=[];
async function start(){
 child=spawn(process.execPath,[entry,"--profile",profile],{cwd:scratch,env,stdio:["ignore","pipe","pipe"]});
 log="";for(const stream of [child.stdout,child.stderr])stream.on("data",part=>{log+=String(part);if(log.length>64000){errors.push("oversize server log");child.kill();}});
 done=new Promise(resolve=>child.once("close",resolve));
 const until=Date.now()+15000;
 while(Date.now()<until){const match=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(log);if(match)return "http://127.0.0.1:"+match[1];
  if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,40));}
 throw Error("synthetic server startup failure");
}
async function stop(){
 if(!child)return;
 if(child.exitCode===null&&child.signalCode===null)child.kill("SIGTERM");
 const force=setTimeout(()=>child.kill("SIGKILL"),8000);
 try{assert.equal(await done,0);assert.ok(!log.includes(token));}finally{clearTimeout(force);child=undefined;}
}
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 for(let run=0;run<2;run++){
  const origin=await start();
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  await context.route("**/*",route=>{
   const r=route.request();if(!r.url().startsWith(origin+"/")){errors.push("external request");return route.abort();}
   return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
  await page.goto(origin+"/#settings");
  await page.locator("#auth-mode").selectOption("bearer");
  await page.locator("#token").fill(token);
  await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  assert.equal(await page.locator("#token").inputValue(),"");
  assert.equal(await page.locator("#bar").getByRole("button",{name:"Yerel anahtar doğrulandı",exact:true}).count(),1);
  assert.match(await page.locator("#signals").textContent(),/Yerel anahtar doğrulandı/);
  assert.doesNotMatch(await page.locator("#bar").textContent(),/güvensiz/);
  assert.ok(!await page.evaluate(t=>JSON.stringify(localStorage).includes(t)||JSON.stringify(sessionStorage).includes(t),token));
  await page.locator("#rooms-page").click();
  if(run===0){
   const create=page.locator("#screen").getByRole("button",{name:"Oda oluştur",exact:true});
   await create.click();await page.locator("#room-create-name").fill("Sentetik kalıcı çalışma");
   await page.locator("#room-create-name").press("Enter");
   await page.locator("dialog.room-create").waitFor({state:"detached"});
   workspace=await page.locator("#workspace").inputValue();
   await page.locator("#screen").getByRole("button",{name:"Alt Oda Ekle",exact:true}).click();
   await page.locator("#room-create-name").fill("Sentetik kalıcı oda");await page.locator("#room-create-name").press("Enter");
   await page.locator("dialog.room-create").waitFor({state:"detached"});
   room=await page.locator("#room").inputValue();assert.ok(workspace&&room);
   await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
   if(output)await page.screenshot({path:join(output,"persistent-profile-room.png")});
  }else{
   await page.locator("#screen").getByRole("button",{name:/Sentetik kalıcı çalışma/}).click();
   await page.locator("#screen").getByRole("button",{name:/Sentetik kalıcı oda/}).first().waitFor();
   const headers={Authorization:"Bearer "+token};
   const ws=await(await fetch(origin+"/api/workspaces",{headers})).json();
   assert.ok(ws.workspaces.some(x=>x.workspaceId===workspace&&x.name==="Sentetik kalıcı çalışma"));
   const rooms=await(await fetch(origin+"/api/workspaces/"+encodeURIComponent(workspace)+"/rooms",{headers})).json();
   assert.ok(rooms.rooms.some(x=>x.roomId===room&&x.name==="Sentetik kalıcı oda"));
   if(output)await page.screenshot({path:join(output,"persistent-profile-restart.png")});
  }
  assert.deepEqual(errors,[]);
  await context.close();await stop();
 }
 console.log("PASS actual Chromium Bearer login, cleared token input/no Web Storage, normal workspace+room creation and verified persistent records on independent restart; no real AI or external request");
}catch(e){console.error("Synthetic profile browser fixture failed: "+String(e?.message??e).split(token).join("[redacted]"));process.exitCode=1;}
finally{if(browser)await browser.close();if(child)await stop().catch(()=>{process.exitCode=1;});await rm(scratch,{recursive:true,force:true});}
