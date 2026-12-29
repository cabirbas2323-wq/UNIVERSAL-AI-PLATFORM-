/** Actual local Chromium + SQLite + synthetic ACP only; no real account/network. */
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
const root=fileURLToPath(new URL("../",import.meta.url)),tmp=mkdtempSync(join(tmpdir(),"uap-handoff-execution-ui-")),bin=join(tmp,"bin");
const alice="execution_fixture_alice",bob="execution_fixture_bob";
let server,browser,ended;
try{
 mkdirSync(bin);mkdirSync(join(tmp,"home"));writeFileSync(join(bin,"package.json"),'{"type":"module"}');
 copyFileSync(join(root,"src/tests/fixtures/fake-acp-agent.mjs"),join(bin,"fixture.mjs"));
 for(const name of ["gemini","codex-acp","claude-agent-acp"]){const target=join(bin,name);writeFileSync(target,'#!/usr/bin/env node\nawait import("./fixture.mjs");\n');chmodSync(target,0o700);}
 server=spawn(process.execPath,[join(root,"dist/server.js")],{cwd:root,env:{PATH:[bin,dirname(process.execPath)].join(delimiter),HOME:join(tmp,"home"),TMPDIR:tmp,NODE_ENV:"development",UAP_ENABLE_INSECURE_DEV_AUTH:"true",UAP_DB_PATH:join(tmp,"fixture.sqlite"),UAP_WORKSPACE_ROOT:join(tmp,"workspaces"),HOST:"127.0.0.1",PORT:"0"},stdio:["ignore","pipe","pipe"]});
 let stdout="",stderr="";server.stdout.on("data",c=>stdout+=String(c));server.stderr.on("data",c=>stderr+=String(c));ended=new Promise(r=>server.once("exit",r));
 let port;for(let i=0;i<400&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];if(!port)await new Promise(r=>setTimeout(r,25));}assert.ok(port,stderr);
 const origin="http://127.0.0.1:"+port;
 async function api(method,p,body,as=alice){const r=await fetch(origin+p,{method,headers:{"content-type":"application/json","x-actor-user-id":as},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});assert.ok(r.ok,method+" "+p+" "+r.status);return r.status===204?null:r.json();}
 const ws=(await api("POST","/api/workspaces",{name:"Execution workspace"})).workspace;
 const room=(await api("POST","/api/workspaces/"+ws.workspaceId+"/rooms",{name:"Execution room"})).room;
 const otherRoom=(await api("POST","/api/workspaces/"+ws.workspaceId+"/rooms",{name:"Other execution room"})).room;
 await api("POST","/api/workspaces/"+ws.workspaceId+"/members",{memberUserId:bob,role:"editor"});
 await api("POST","/api/rooms/"+room.roomId+"/members",{memberUserId:bob,role:"editor"});
 await api("POST","/api/rooms/"+otherRoom.roomId+"/members",{memberUserId:bob,role:"editor"});
 const a=(await api("POST","/api/acp/sessions",{roomId:room.roomId,provider:"codex",label:"Sender fixture"})).session;
 const b=(await api("POST","/api/acp/sessions",{roomId:room.roomId,provider:"claude",label:"Recipient fixture"},bob)).session;
 await api("PATCH",`/api/sessions/${a.sessionId}/messaging`,{enabled:true});await api("PATCH",`/api/sessions/${b.sessionId}/messaging`,{enabled:true},bob);
 const offerPath=`/api/sessions/${a.sessionId}/handoffs`,recvPath=`/api/sessions/${b.sessionId}/handoffs`,activePath=`/api/acp/sessions/${b.sessionId}/active-prompt`;
 async function accepted(body){const task=(await api("POST",offerPath,{recipientSessionId:b.sessionId,body})).task;await api("POST",recvPath+"/"+task.taskId+"/decision",{decision:"accept"},bob);return task;}
 async function receipt(task){return (await api("GET",recvPath+"/"+task.taskId+"/execution",undefined,bob)).execution;}
 async function awaitActive(){for(let i=0;i<100;i++){const r=(await api("GET",activePath,undefined,bob)).activePrompt;if(r)return r;await new Promise(r=>setTimeout(r,30));}throw Error("No active fake provider prompt");}
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 const requests=[],errors=[];let mismatch=false,delayRead=false,entered,release,loseExecute="",dropBefore="",denyReads=false;
 await context.route("**/*",async route=>{const request=route.request();if(!request.url().startsWith(origin+"/")){errors.push("external request");return route.abort();}
  const p=new URL(request.url()).pathname,m=request.method();requests.push({p,m,body:m==="POST"?request.postDataJSON():null});
  if(m==="POST"&&p===dropBefore){dropBefore="";return route.abort("failed");}
  if(m==="POST"&&p===loseExecute){loseExecute="";const r=await route.fetch();assert.equal(r.status(),200);await r.dispose();denyReads=true;return route.abort("failed");}
  if(m==="GET"&&denyReads&&(p===recvPath||p.endsWith("/execution")))return route.abort("failed");
  if(m==="GET"&&p===activePath&&delayRead){delayRead=false;const r=await route.fetch();entered();await new Promise(r=>release=r);try{return await route.fulfill({response:r});}catch{return;}}
  if(m==="GET"&&p===activePath&&mismatch){const r=await route.fetch(),j=await r.json();if(j.activePrompt)j.activePrompt.clientRequestId="unrelated-request";return route.fulfill({response:r,json:j});}
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));const main=page.getByRole("main",{name:"Oda yönetimi"});
 async function login(actor,label,id){await page.goto(origin+"/#settings");await page.locator("#settings").click();if(await page.locator("#disconnect").isEnabled())await page.locator("#disconnect").click();await page.locator("#actor").fill(actor);await page.locator("#connect").click();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Execution room yönetimi",exact:true}).click();await main.waitFor();await main.getByRole("button",{name:new RegExp(label)}).click();await page.waitForFunction(id=>document.querySelector("#session").value===id,id);}
 async function refresh(){await main.getByRole("button",{name:"Görevleri yenile"}).click();await page.waitForFunction(()=>!document.querySelector("#handoff-refresh").disabled);}
 const row=body=>main.locator(".direct-handoffs .handoff-row").filter({hasText:body.replace(/\s+/g," ")});
 const execPath=t=>recvPath+"/"+t.taskId+"/execute",cancelPath=t=>recvPath+"/"+t.taskId+"/cancel-execution";
 const posts=p=>requests.filter(x=>x.m==="POST"&&x.p===p);
 async function execute(task,accept=true){await refresh();const card=row(task.body).filter({hasText:"Kabul edildi"});try{await card.waitFor({timeout:10000});}catch(error){console.error("TASK PANEL",await page.locator("#handoff-status").textContent(),await main.locator(".direct-handoffs").textContent().catch(()=>"no rows"));throw error;}const button=card.getByRole("button",{name:"AI ile çalıştır",exact:true});await button.waitFor();let dialogText="";page.once("dialog",async d=>{dialogText=d.message();if(accept)await d.accept();else await d.dismiss();});await button.click();assert.ok(dialogText.includes("\n\n"+task.body+"\n\n"),"confirmation contains exact selected body");return card;}
 const completed=await accepted("Exact selected body\nsecond line");
 await login(bob,"Recipient fixture",b.sessionId);await execute(completed,false);assert.equal(posts(execPath(completed)).length,0);
 await execute(completed);await main.getByText("Sonuç: fake reply: "+completed.body,{exact:true}).waitFor();assert.equal(posts(execPath(completed)).length,1);
 assert.equal(posts(execPath(completed))[0].body.expectedBody,completed.body);assert.match(posts(execPath(completed))[0].body.clientRequestId,/^[0-9a-f-]{36}$/i);assert.equal((await receipt(completed)).status,"completed");
 if(output)await page.screenshot({path:join(output,"handoff-executed.png")});
 console.log("PASS explicit exact-body confirmation, one UUID/POST, real result and receipt; dismissal no write");
 await login(alice,"Sender fixture",a.sessionId);await refresh();assert.equal(await main.getByRole("button",{name:"AI ile çalıştır",exact:true}).count(),0);assert.equal(await main.getByRole("button",{name:"Görev iptalini iste",exact:true}).count(),0);
 await login(bob,"Recipient fixture",b.sessionId);
 const permission=await accepted("ask-permission");await execute(permission);await awaitActive();
 await row(permission.body).getByRole("button",{name:"Bekleyen izinler",exact:true}).click();await page.locator("#permissions").click();await page.locator("#permission-list").getByText(/Run the requested test/).waitFor();
 assert.equal(requests.filter(x=>x.m==="POST"&&x.p.includes("/permissions/")).length,0);assert.equal(await page.getByRole("button",{name:"Always allow",exact:true}).count(),0);
 await page.locator("#permission-list").getByRole("button",{name:"Reject once",exact:true}).click();
 await page.getByRole("button",{name:"Seçili odaya dön"}).click();await main.getByText("Sonuç: permission rejected",{exact:true}).waitFor();
 assert.equal(requests.filter(x=>x.m==="POST"&&x.p.includes("/permissions/")).length,1);console.log("PASS explicit one-time permission control accessible during running and return to result; no auto-approval");
 const held=await accepted("hold-cancel");await execute(held);const active=await awaitActive();mismatch=true;
 await row(held.body).getByRole("button",{name:"Görev iptalini iste",exact:true}).click();await row(held.body).getByText(/iptal gönderilmedi/).waitFor();assert.equal(posts(cancelPath(held)).length,0);
 mismatch=false;await row(held.body).getByRole("button",{name:"Görev iptalini iste",exact:true}).click();await row(held.body).getByText(/Sağlayıcı iptali bildirdi/).waitFor();assert.equal(posts(cancelPath(held)).length,1);assert.deepEqual(posts(cancelPath(held))[0].body,{});const stopped=await receipt(held);assert.equal(stopped.status,"cancelled");assert.equal(stopped.promptRunId,active.promptRunId);
 if(output)await page.screenshot({path:join(output,"handoff-cancelled.png")});console.log("PASS mismatched prompt blocks cancel POST; exact task/run cancellation and provider-confirmed receipt");
 const ignored=await accepted("ask-permission with cancellation");await execute(ignored);await awaitActive();
 await row(ignored.body).getByRole("button",{name:"Görev iptalini iste",exact:true}).click();
 await row(ignored.body).getByText(/İptal istendi; iptal doğrulanmadı/).waitFor();
 const ignoredReceipt=await receipt(ignored);assert.equal(ignoredReceipt.status,"completed");assert.equal(ignoredReceipt.cancelRequested,true);assert.equal(ignoredReceipt.stopReason,"end_turn");
 console.log("PASS cancel requested but provider returned end_turn; UI never claims cancellation or task success");
 const lost=await accepted("lost response after execution");loseExecute=execPath(lost);await execute(lost);await main.getByText(/Yetkili güncel kayıt bulunamadı/).waitFor();assert.equal(posts(execPath(lost)).length,1);denyReads=false;await refresh();await main.getByText("Sonuç: fake reply: "+lost.body,{exact:true}).waitFor();assert.equal(posts(execPath(lost)).length,1);assert.equal(await row(lost.body).getByRole("button",{name:"AI ile çalıştır",exact:true}).count(),0);
 const undelivered=await accepted("delivery uncertain before server");dropBefore=execPath(undelivered);await execute(undelivered);await row(undelivered.body).getByText(/yeniden çalıştırmayın/).waitFor();await refresh();assert.equal(await row(undelivered.body).getByRole("button",{name:"AI ile çalıştır",exact:true}).count(),0);assert.equal((await api("GET",recvPath,undefined,bob)).tasks.find(x=>x.taskId===undelivered.taskId).state,"accepted");assert.equal(posts(execPath(undelivered)).length,1);
 console.log("PASS ambiguous delivered/undelivered execute outcome never repeats; fresh readonly list recovers result only when available");
 const stale=await accepted("hold-cancel");await execute(stale);await awaitActive();delayRead=true;const intercepted=new Promise(r=>entered=r);await row(stale.body).filter({hasText:"Kabul edildi"}).getByRole("button",{name:"Görev iptalini iste",exact:true}).click();await intercepted;
 // Scope changes while a cancellation GET is delayed: simulate a stale
 // technical control even though normal user navigation is locked.
 await page.evaluate(id=>{const select=document.getElementById("session");select.value=id;select.dispatchEvent(new Event("change"));},a.sessionId);release();await page.waitForTimeout(250);assert.equal(posts(cancelPath(stale)).length,0);assert.equal(await main.getByText(/Sağlayıcı iptali bildirdi/).count(),0);
 // No external action on scope loss. The fixture owner explicitly cancels the
 // previously started local run through the safe API to clean up this test.
 await api("POST",cancelPath(stale),{},bob);
 console.log("PASS delayed cancellation read cannot issue stale recipient POST; no stale private result");
 await login(bob,"Recipient fixture",b.sessionId);
 const identityStale=await accepted("hold-cancel");await execute(identityStale);await awaitActive();delayRead=true;const identityIntercepted=new Promise(r=>entered=r);
 await row(identityStale.body).filter({hasText:"Kabul edildi"}).getByRole("button",{name:"Görev iptalini iste",exact:true}).click();await identityIntercepted;
 await page.locator("#settings").click();await page.locator("#disconnect").click();release();await page.waitForTimeout(250);
 assert.equal(posts(cancelPath(identityStale)).length,0);assert.equal(await page.locator("#handoff-list").textContent(),"");assert.equal(await page.locator("#response").textContent(),"Yanıt burada görünecek.");
 await api("POST",cancelPath(identityStale),{},bob);
 console.log("PASS delayed callback disconnected identity cannot cancel or display private tasks/result");
 await login(bob,"Recipient fixture",b.sessionId);
 const roomStale=await accepted("hold-cancel");await execute(roomStale);await awaitActive();delayRead=true;const roomIntercepted=new Promise(r=>entered=r);
 await row(roomStale.body).filter({hasText:"Kabul edildi"}).getByRole("button",{name:"Görev iptalini iste",exact:true}).click();await roomIntercepted;
 await page.evaluate(id=>{const select=document.getElementById("room");select.value=id;select.dispatchEvent(new Event("change"));},otherRoom.roomId);release();await page.waitForTimeout(300);
 assert.equal(posts(cancelPath(roomStale)).length,0);assert.equal(await page.locator("#handoff-list").textContent(),"");
 await api("POST",cancelPath(roomStale),{},bob);
 assert.deepEqual(errors,[]);console.log("PASS delayed cancellation read cannot cross room scope; old task UI cleared");
}finally{await browser?.close();if(server&&server.exitCode===null){server.kill("SIGTERM");await Promise.race([ended,new Promise(r=>setTimeout(r,5000))]);if(server.exitCode===null){server.kill("SIGKILL");await ended;}}rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
