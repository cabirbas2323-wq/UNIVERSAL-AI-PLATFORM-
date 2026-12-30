/** Real Chromium + actual local API with explicit synthetic ACP provider.
 * No external account, live provider, automatic launch or model quota. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,mkdirSync,copyFileSync,chmodSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,isAbsolute,delimiter} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit isolated local browser fixture required");
const {chromium}=await import(pathToFileURL(mod).href);
const root=fileURLToPath(new URL("../",import.meta.url)),tmp=mkdtempSync(join(tmpdir(),"uap-acp-cap-")),bin=join(tmp,"bin");
let server,browser,ended;
try{
 mkdirSync(bin);mkdirSync(join(tmp,"home"));
 writeFileSync(join(bin,"package.json"),'{"type":"module"}');
 copyFileSync(join(root,"src/tests/fixtures/fake-acp-agent.mjs"),join(bin,"fixture.mjs"));
 const provider=join(bin,"codex-acp");writeFileSync(provider,'#!/usr/bin/env node\nawait import("./fixture.mjs");\n');chmodSync(provider,0o700);
 server=spawn(process.execPath,[join(root,"dist/server.js")],{cwd:root,env:{
  PATH:[bin,dirname(process.execPath)].join(delimiter),HOME:join(tmp,"home"),TMPDIR:tmp,NODE_ENV:"development",UAP_ENABLE_INSECURE_DEV_AUTH:"true",
  UAP_STORAGE:"memory",UAP_WORKSPACE_ROOT:join(tmp,"workspaces"),HOST:"127.0.0.1",PORT:"0",UAP_ACP_MAX_SESSIONS:"50",UAP_ACP_MAX_SESSIONS_PER_ROOM:"2"
 },stdio:["ignore","pipe","pipe"]});
 let stdout="";server.stdout.on("data",c=>stdout+=String(c));server.stderr.resume();ended=new Promise(r=>server.once("exit",r));
 let port;for(let i=0;i<200&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];if(!port)await new Promise(r=>setTimeout(r,25))}
 assert.ok(port);const origin="http://127.0.0.1:"+port,actor="user_owner",path="/api/rooms/room_default/acp-capacity";
 async function api(method,path,body,as=actor){const r=await fetch(origin+path,{method,headers:{"content-type":"application/json","x-actor-user-id":as},body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok);return r.status===204?null:r.json()}
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 const requests=[],errors=[];await context.route("**/*",route=>{
  const r=route.request();if(!r.url().startsWith(origin+"/")){errors.push("external");return route.abort();}
  requests.push([r.method(),new URL(r.url()).pathname]);return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 await page.goto(origin+"/#settings");await page.locator("#actor").fill(actor);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await page.locator("#home").click();await page.getByRole("button",{name:"Yönet",exact:true}).click();
 const modal=page.getByRole("dialog",{name:"AI oturumlarını yönet"});await modal.waitFor();
 const cap=modal.getByRole("button",{name:"Yerel kapasiteyi kontrol et"}),info=modal.locator("#provider-manager-capacity-status");
 const hits=()=>requests.filter(([m,p])=>m==="GET"&&p===path).length;
 assert.ok(await cap.isDisabled());await modal.locator("#provider-manager-room").selectOption("room_default");assert.equal(hits(),0);
 await cap.click();await info.getByText(/0 \/ 50.*0 \/ 2.*Kullanılabilir: 2/).waitFor();assert.equal(hits(),1);
 assert.match(await info.textContent(),/model kotası değildir/);
 const fixture=await api("POST","/api/acp/sessions",{roomId:"room_default",provider:"codex",label:"Synthetic capacity fixture"});
 await cap.click();await info.getByText(/1 \/ 50.*1 \/ 2.*Kullanılabilir: 1/).waitFor();assert.equal(hits(),2);
 await api("PATCH","/api/sessions/"+fixture.session.sessionId+"/status",{status:"stopped"});
 await cap.click();await info.getByText(/0 \/ 50.*0 \/ 2.*Kullanılabilir: 2/).waitFor();
 assert.equal(hits(),3);assert.equal(requests.filter(([m])=>m==="POST").length,0,"UI read must not launch a provider");
 assert.deepEqual(errors,[]);await context.close();
 console.log("PASS real local capacity UI: explicit read, configured 50 (not 50 verified models), actual synthetic process reserves/releases, no UI start");
}finally{
 await browser?.close();if(server&&server.exitCode===null){server.kill("SIGTERM");await Promise.race([ended,new Promise(r=>setTimeout(r,5000))]);if(server.exitCode===null){server.kill("SIGKILL");await ended}}
 rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
