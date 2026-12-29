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
const output=process.env.UAP_AGENT_SETUP_OUTPUT;if(output&&!isAbsolute(output))throw Error("Isolated absolute output directory required");
const root=fileURLToPath(new URL("../",import.meta.url)),tmp=mkdtempSync(join(tmpdir(),"uap-agent-setup-")),bin=join(tmp,"bin");
const actor="agent_setup_owner",viewer="agent_setup_viewer";
let server,browser,ended;
try {
  mkdirSync(bin);mkdirSync(join(tmp,"home"));
  writeFileSync(join(bin,"package.json"),'{"type":"module"}');
  copyFileSync(join(root,"src/tests/fixtures/fake-acp-agent.mjs"),join(bin,"fixture.mjs"));
  for(const name of ["gemini","codex-acp","claude-agent-acp"]){const target=join(bin,name);writeFileSync(target,'#!/usr/bin/env node\n'+(name==="claude-agent-acp"?'process.argv.push("--auth-fail");\n':'')+'await import("./fixture.mjs");\n');chmodSync(target,0o700)}
  server=spawn(process.execPath,[join(root,"dist/server.js")],{cwd:root,env:{
    PATH:[bin,dirname(process.execPath)].join(delimiter),HOME:join(tmp,"home"),TMPDIR:tmp,NODE_ENV:"development",UAP_ENABLE_INSECURE_DEV_AUTH:"true",
    UAP_STORAGE:"memory",UAP_WORKSPACE_ROOT:join(tmp,"workspaces"),HOST:"127.0.0.1",PORT:"0"
  },stdio:["ignore","pipe","pipe"]});
  let stdout="",stderr="";server.stdout.on("data",c=>stdout+=String(c));server.stderr.on("data",c=>stderr+=String(c));ended=new Promise(r=>server.once("exit",r));
  let port;for(let i=0;i<200&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1];if(!port)await new Promise(r=>setTimeout(r,25))}
  assert.ok(port,stderr);const origin="http://127.0.0.1:"+port;
  async function api(method,path,body,as=actor){const r=await fetch(origin+path,{method,headers:{"content-type":"application/json","x-actor-user-id":as},body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,method+" "+path+" "+r.status);return r.status===204?null:r.json()}
  const ws=(await api("POST","/api/workspaces",{name:"Agent setup workspace"})).workspace;
  const room=(await api("POST","/api/workspaces/"+ws.workspaceId+"/rooms",{name:"Agent setup room"})).room;
  await api("POST","/api/workspaces/"+ws.workspaceId+"/members",{memberUserId:viewer,role:"viewer"});
  await api("POST","/api/rooms/"+room.roomId+"/members",{memberUserId:viewer,role:"viewer"});
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  const requests=[],errors=[];let losePath="";
  await context.route("**/*",async route=>{const r=route.request();if(!r.url().startsWith(origin+"/")){errors.push("external request");return route.abort()};const p=new URL(r.url()).pathname;requests.push([r.method(),p]);
    if(r.method()==="POST"&&p===losePath){losePath="";const response=await route.fetch();assert.equal(response.status(),201);await response.dispose();return route.abort("failed")}
    return route.continue()});
  const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
  page.on("dialog",dialog=>dialog.accept());
  async function connect(id){await page.goto(origin+"/#settings");await page.locator("#actor").fill(id);await page.locator("#connect").click();await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Agent setup room yönetimi"}).click();await page.getByRole("main",{name:"Oda yönetimi"}).waitFor()}
  const registerPath="/api/rooms/"+room.roomId+"/sessions";
  const hits=(method,path)=>requests.filter(([m,p])=>m===method&&p===path).length;
  const dialog=page.locator("dialog.agent-setup");
  async function open(){await page.locator('summary[aria-label="Oda işlemleri"]').click();await page.getByRole("button",{name:"AI Ekle",exact:true}).click();await dialog.waitFor()}
  await connect(actor);await open();
  assert.equal(await page.evaluate(()=>document.activeElement.id),"agent-setup-provider");
  const label=dialog.locator("#agent-setup-label"),save=dialog.getByRole("button",{name:"Yapılandırmayı ekle"});
  assert.equal(await save.isDisabled(),true);await label.fill("   ");assert.equal(await save.isDisabled(),true);
  await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});assert.equal(hits("POST",registerPath),0);
  await open();await dialog.locator("#agent-setup-provider").selectOption("codex");await label.fill("Fixture Codex");
  if(output)await page.screenshot({path:join(output,"agent-config-dialog.png")});
  await save.click();await dialog.waitFor({state:"detached"});
  assert.equal(hits("POST",registerPath),1);assert.equal(hits("POST","/api/acp/sessions"),0);
  const configured=(await api("GET",registerPath)).sessions;assert.equal(configured.length,1);
  assert.equal(configured[0].status,"created");assert.equal(configured[0].provider,"codex");assert.equal(configured[0].messagingEnabled,false);
  const id=configured[0].sessionId,startPath="/api/acp/sessions/"+id+"/start";
  assert.equal(hits("POST",startPath),0);assert.equal(await page.locator("#session").inputValue(),id);
  console.log("PASS direct room configuration, cancel no write; exact single configuration and no provider start");
  await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#session-detail").textContent.includes("ready"));
  assert.equal(hits("POST",startPath),1);assert.equal((await api("GET",registerPath)).sessions.length,1);
  if(output)await page.screenshot({path:join(output,"agent-config-ready.png")});
  await page.getByRole("textbox",{name:"AI istemi"}).fill("fixture prompt");
  await page.getByRole("button",{name:"Gönder",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#response").textContent.includes("fake reply: fixture prompt"));
  assert.equal(await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).isDisabled(),true);
  await page.locator('summary[aria-label="Oda işlemleri"]').click();await page.getByRole("button",{name:"AI Durdur",exact:true}).click();
  await page.locator("#stop").click();await page.waitForFunction(()=>document.querySelector("#session-detail").textContent.includes("stopped"));
  console.log("PASS explicit start existing same session, real fake provider reply, stop");
  await page.locator("#rooms-page").click();
  await page.getByRole("button",{name:"Agent setup room yönetimi"}).click();
  await open();await label.fill("Response loss configuration");losePath=registerPath;
  await save.click();await dialog.getByRole("status").getByText(/doğrulanamadı/).waitFor();
  assert.equal(await save.isDisabled(),true);assert.equal(hits("POST",registerPath),2);
  await dialog.getByRole("button",{name:"Kapat"}).click();await dialog.waitFor({state:"detached"});
  const recovered=(await api("GET",registerPath)).sessions.find(s=>s.label==="Response loss configuration");
  assert.ok(recovered&&recovered.status==="created");
  await page.getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
  await page.getByRole("button",{name:/Response loss configuration/}).click();
  await page.waitForFunction(id=>document.querySelector("#session").value===id,recovered.sessionId);
  const recoveredStart="/api/acp/sessions/"+recovered.sessionId+"/start";
  losePath=recoveredStart;await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem doğrulanamadı"));
  assert.equal(hits("POST",recoveredStart),1);assert.equal((await api("GET",registerPath)).sessions.find(s=>s.sessionId===recovered.sessionId).status,"ready");
  assert.equal(await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).isDisabled(),true);
  await page.getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#session-detail").textContent.includes("ready"));
  assert.equal(await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).isDisabled(),true);
  assert.equal(hits("POST",recoveredStart),1);
  await page.locator('summary[aria-label="Oda işlemleri"]').click();
  await page.getByRole("button",{name:"AI Durdur",exact:true}).click();
  await page.locator("#stop").click();await page.waitForFunction(()=>document.querySelector("#session-detail").textContent.includes("stopped"));
  console.log("PASS lost create/start response cannot replay; actual configuration/start recovered by explicit refresh");
  await page.locator("#rooms-page").click();
  await page.getByRole("button",{name:"Agent setup room yönetimi"}).click();
  await open();
  await dialog.locator("#agent-setup-provider").selectOption("gemini");
  assert.match(await dialog.locator("#agent-provider-setup-hint").textContent(), /gemini --acp/);
  await dialog.locator("#agent-setup-provider").selectOption("claude");
  assert.match(await dialog.locator("#agent-provider-setup-hint").textContent(), /claude-agent-acp/);
  assert.match(await dialog.locator("#agent-provider-setup-hint").textContent(), /gizli anahtarınızı buraya girmeyin/);
  await label.fill("Auth failure fixture");await save.click();await dialog.waitFor({state:"detached"});
  const rejected=(await api("GET",registerPath)).sessions.find(s=>s.label==="Auth failure fixture");
  assert.ok(rejected&&rejected.status==="created");
  const rejectedStart="/api/acp/sessions/"+rejected.sessionId+"/start";
  await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Claude: Sağlayıcı yerel oturum açma veya erişim yetkisini doğrulamadı"));
  assert.match(await page.locator("#screen").textContent(), /Yenile ile kontrol edin; yeniden başlatmayın/);
  assert.doesNotMatch(await page.locator("body").textContent(), /synthetic-private-secret|synthetic\/private\/workspace/);
  assert.equal(hits("POST",rejectedStart),1);assert.equal(await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).isDisabled(),true);
  await page.getByRole("button",{name:"Yenile",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("#session-detail").textContent.includes("failed"));
  assert.equal((await api("GET",registerPath)).sessions.find(s=>s.sessionId===rejected.sessionId).status,"failed");
  assert.equal(hits("POST",rejectedStart),1);
  console.log("PASS authentic local fake ACP auth rejection shows fixed provider guidance, no raw secret, no automatic restart");
  await page.locator("#settings").click();
  await connect(viewer);await page.locator('summary[aria-label="Oda işlemleri"]').click();
  assert.equal(await page.getByRole("button",{name:"AI Ekle",exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole("button",{name:"Kayıtlı AI'yı başlat",exact:true}).isDisabled(),true);
  assert.equal(hits("POST",registerPath),3);assert.equal(hits("POST",startPath),1);assert.deepEqual(errors,[]);
  console.log("PASS viewer cannot register or start; no external network or real model");
}finally{
  await browser?.close();if(server&&server.exitCode===null){server.kill("SIGTERM");await Promise.race([ended,new Promise(r=>setTimeout(r,5000))]);if(server.exitCode===null){server.kill("SIGKILL");await ended}}
  rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
