/** Real local room UI, isolated fake provider, no external service/account. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,mkdirSync,copyFileSync,chmodSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,isAbsolute,delimiter} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Isolated loopback fixture and trusted paths required");
const {chromium}=await import(pathToFileURL(mod).href);
const output=process.env.UAP_TASK_UI_OUTPUT;if(output&&!isAbsolute(output))throw Error("Isolated absolute output directory required");
const root=fileURLToPath(new URL("../",import.meta.url)),tmp=mkdtempSync(join(tmpdir(),"uap-handoff-setup-")),bin=join(tmp,"bin");
const actor="handoff_setup_owner",viewer="handoff_setup_viewer";
let server,browser,ended;
try {
  mkdirSync(bin);mkdirSync(join(tmp,"home"));
  writeFileSync(join(bin,"package.json"),'{"type":"module"}');
  copyFileSync(join(root,"src/tests/fixtures/fake-acp-agent.mjs"),join(bin,"fixture.mjs"));
  for(const name of ["gemini","codex-acp","claude-agent-acp"]){const target=join(bin,name);writeFileSync(target,'#!/usr/bin/env node\nawait import("./fixture.mjs");\n');chmodSync(target,0o700)}
  server=spawn(process.execPath,[join(root,"dist/server.js")],{cwd:root,env:{
    PATH:[bin,dirname(process.execPath)].join(delimiter),HOME:join(tmp,"home"),TMPDIR:tmp,NODE_ENV:"development",UAP_ENABLE_INSECURE_DEV_AUTH:"true",
    UAP_STORAGE:"memory",UAP_WORKSPACE_ROOT:join(tmp,"workspaces"),HOST:"127.0.0.1",PORT:"0"
  },stdio:["ignore","pipe","pipe"]});
  let stdout="",stderr="";server.stdout.on("data",c=>stdout+=String(c));server.stderr.on("data",c=>stderr+=String(c));ended=new Promise(r=>server.once("exit",r));
  let port;for(let i=0;i<200&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];if(!port)await new Promise(r=>setTimeout(r,25))}
  assert.ok(port,stderr);const origin="http://127.0.0.1:"+port;
  async function api(method,path,body,as=actor){const r=await fetch(origin+path,{method,headers:{"content-type":"application/json","x-actor-user-id":as},body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,method+" "+path+" "+r.status);return r.status===204?null:r.json()}

  const ws=(await api("POST","/api/workspaces",{name:"Task workspace"})).workspace;
  const room=(await api("POST","/api/workspaces/"+ws.workspaceId+"/rooms",{name:"Task room"})).room;
  const sender=(await api("POST","/api/acp/sessions",{roomId:room.roomId,provider:"codex",label:"Sender fixture"})).session;
  const recipient=(await api("POST","/api/acp/sessions",{roomId:room.roomId,provider:"claude",label:"Recipient fixture"})).session;
  assert.equal(sender.status,"ready");assert.equal(recipient.status,"ready");
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  const requests=[],errors=[];let losePath="";
  await context.route("**/*",async route=>{const r=route.request();if(!r.url().startsWith(origin+"/")){errors.push("external request");return route.abort()};const p=new URL(r.url()).pathname;requests.push([r.method(),p]);
    if(r.method()==="POST"&&p===losePath){losePath="";const response=await route.fetch();assert.equal(response.status(),201);await response.dispose();return route.abort("failed")}
    return route.continue()});
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  await page.goto(origin+"/#settings");await page.locator("#actor").fill(actor);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Task room yönetimi"}).click();
  const main=page.getByRole("main",{name:"Oda yönetimi"});await main.waitFor();
  async function select(name,id){await main.getByRole("button",{name:new RegExp(name)}).click();await page.waitForFunction(id=>document.querySelector("#session").value===id,id)}
  async function enable(){await main.getByRole("button",{name:"Ajan iletişimini aç"}).click();await page.waitForFunction(()=>document.querySelector("#session-detail").textContent.includes("mesajlaşma açık"))}
  await select("Sender fixture",sender.sessionId);
  const add=main.getByRole("button",{name:"Ajan görevi öner",exact:true});assert.equal(await add.isDisabled(),true);
  await enable();assert.equal(await add.isDisabled(),true);
  await select("Recipient fixture",recipient.sessionId);await enable();
  await select("Sender fixture",sender.sessionId);assert.equal(await add.isEnabled(),true);
  const dialog=page.locator("dialog.task-offer"),save=dialog.getByRole("button",{name:"Görev öner"}),target=dialog.locator("#task-offer-target"),note=dialog.locator("#task-offer-body");
  const offerPath="/api/sessions/"+sender.sessionId+"/handoffs";
  await add.click();assert.equal(await target.inputValue(),"");assert.equal(await save.isDisabled(),true);
  await note.fill("Review local fixture");assert.equal(await save.isDisabled(),true);await target.selectOption(recipient.sessionId);assert.equal(await save.isEnabled(),true);
  await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
  assert.equal(requests.filter(([m,p])=>m==="POST"&&p===offerPath).length,0);
  await add.click();await target.selectOption(recipient.sessionId);await note.fill("Review local fixture");
  if(output)await page.screenshot({path:join(output,"task-offer-dialog.png")});
  await save.click();await dialog.waitFor({state:"detached"});
  await main.getByText(/Kabul bekliyor · Review local fixture/).waitFor();
  let offered=(await api("GET",offerPath)).tasks;assert.equal(offered.length,1);assert.equal(offered[0].state,"offered");
  assert.ok(!requests.some(([m,p])=>m==="POST"&&p.endsWith("/prompt")));
  console.log("PASS direct explicit task offer, no automatic AI execution, cancel no write, exact readback");
  await select("Recipient fixture",recipient.sessionId);
  await main.getByRole("button",{name:"Görevleri yenile"}).click();
  await main.getByRole("button",{name:"Görevi kabul et"}).click();
  await main.getByText(/Kabul edildi · Review local fixture/).waitFor();
  await main.getByLabel("Görev sonucu").fill("Fixture review complete");
  await main.getByRole("button",{name:"Sonucu bildir"}).click();
  await main.getByText("Sonuç: Fixture review complete",{exact:true}).waitFor();
  await select("Sender fixture",sender.sessionId);await main.getByRole("button",{name:"Görevleri yenile"}).click();
  await main.getByText("Sonuç: Fixture review complete",{exact:true}).waitFor();
  assert.equal((await api("GET",offerPath)).tasks[0].state,"completed");
  if(output)await page.screenshot({path:join(output,"task-result-room.png")});
  console.log("PASS recipient directly accepts and reports result; sender explicit refresh shows actual result");
  await add.click();await target.selectOption(recipient.sessionId);await note.fill("lost response task");losePath=offerPath;
  await save.click();await dialog.getByRole("status").getByText(/doğrulanamadı/).waitFor();
  assert.equal(await save.isDisabled(),true);assert.equal((await api("GET",offerPath)).tasks.length,2);
  await dialog.getByRole("button",{name:"Kapat"}).click();await dialog.waitFor({state:"detached"});
  await main.getByRole("button",{name:"Görevleri yenile"}).click();await main.getByText(/lost response task/).waitFor();
  assert.equal(requests.filter(([m,p])=>m==="POST"&&p===offerPath).length,2);
  await main.getByRole("button",{name:"Ajan iletişimini kapat"}).click();
  await page.waitForFunction(()=>document.querySelector("#session-detail").textContent.includes("mesajlaşma kapalı"));
  assert.equal(await add.isDisabled(),true);assert.equal(await main.getByText("Sonuç: Fixture review complete",{exact:true}).count(),0);
  assert.deepEqual(errors,[]);
  console.log("PASS unknown task response no duplicate; explicit consent withdrawal clears private tasks and disables offer");
}finally{
  await browser?.close();if(server&&server.exitCode===null){server.kill("SIGTERM");await Promise.race([ended,new Promise(r=>setTimeout(r,5000))]);if(server.exitCode===null){server.kill("SIGKILL");await ended}}
  rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
