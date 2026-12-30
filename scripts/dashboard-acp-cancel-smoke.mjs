/** Real local Chromium + compiled dashboard + fake ACP subprocess. No accounts. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync,mkdirSync,copyFileSync,chmodSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname,isAbsolute,delimiter} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const mod=process.env.PLAYWRIGHT_MODULE, exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod || !isAbsolute(mod) || !exe || !isAbsolute(exe)) throw Error("Trusted absolute Playwright and Chromium paths required");
if(process.env.UAP_ISOLATED_CHROMIUM==="1"&&process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Isolated loopback opt-in required for fixture browser.");
const {chromium}=await import(pathToFileURL(mod).href);
const tmp=mkdtempSync(join(tmpdir(),"uap-cancel-browser-")),bin=join(tmp,"bin");
let child,browser,ended;
try {
  mkdirSync(bin); mkdirSync(join(tmp,"home"));
  writeFileSync(join(bin,"package.json"),'{"type":"module"}');
  copyFileSync(join(root,"src/tests/fixtures/fake-acp-agent.mjs"),join(bin,"agent-fixture.mjs"));
  for(const provider of ["gemini","codex-acp","claude-agent-acp"]){
    const target=join(bin,provider);writeFileSync(target,'#!/usr/bin/env node\nprocess.argv.push("--load-session");\nawait import("./agent-fixture.mjs");\n');chmodSync(target,0o700);
  }
  child=spawn(process.execPath,[join(root,"dist/server.js")],{cwd:root,env:{
    PATH:[bin,dirname(process.execPath)].join(delimiter),HOME:join(tmp,"home"),TMPDIR:tmp,
    NODE_ENV:"development",UAP_ENABLE_INSECURE_DEV_AUTH:"true",UAP_STORAGE:"memory",
    UAP_WORKSPACE_ROOT:join(tmp,"workspaces"),HOST:"127.0.0.1",PORT:"0"
  },stdio:["ignore","pipe","pipe"]});
  let logs="",error="";ended=new Promise(resolve=>child.once("exit",resolve));
  child.stdout.on("data",c=>logs+=String(c));child.stderr.on("data",c=>error+=String(c));
  let port;for(let i=0;i<200&&!port;i++){port=/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1];if(!port)await new Promise(r=>setTimeout(r,25));}
  assert.ok(port,error);
  const origin="http://127.0.0.1:"+port;
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
  const page=await browser.newPage({viewport:{width:320,height:900}});
  const errors=[],posts=[];page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.method()==="POST"&&r.url().endsWith("/cancel-prompt"))posts.push(r.postDataJSON());});
  let mismatch=true, delayRead=false, entered, release;
  await page.route("**/*",async route=>{
    if(!route.request().url().startsWith(origin+"/"))return route.abort();
    if(delayRead&&route.request().url().endsWith("/active-prompt")){
      const res=await route.fetch();entered();await new Promise(r=>release=r);return route.fulfill({response:res});
    }
    if(mismatch&&route.request().url().endsWith("/active-prompt")){
      const res=await route.fetch();const json=await res.json();
      if(json.activePrompt)json.activePrompt.clientRequestId="other-request";
      return route.fulfill({response:res,json});
    }
    return route.continue();
  });
  await page.goto(origin+"/#settings");
  const el=id=>page.locator("#"+id);
  const text=(id,part)=>page.waitForFunction(([i,p])=>document.getElementById(i).textContent.includes(p),[id,part]);
  // Settings now deliberately confirms the fixture's own lifecycle actions.
  // Match the exact synthetic confirmation instead of disabling the guard.
  const confirmations={
    start:"Bu bilgisayarda kendi hesabınızla yeni bir AI süreci başlatılsın mı?",
    resume:"Sağlayıcı oturumunuz yeniden başlatılsın mı?",
    stop:"Seçili AI durdurulsun mu? Devam eden işlem kesilebilir.",
    consent:"Seçili oturumun aynı odadaki mesajlaşma izni değiştirilsin mi?"
  };
  async function affirm(id,keyboard=false){
    if(keyboard)await el(id).focus();
    const event=page.waitForEvent("dialog",{timeout:5000});
    const activation=keyboard?page.keyboard.press("Enter"):el(id).click();
    const dialog=await event;
    if(dialog.type()!=="confirm"||dialog.message()!==confirmations[id]){
      await dialog.dismiss();await activation;throw Error("Unexpected fixture confirmation");
    }
    await dialog.accept();await activation;
  }
  await el("actor").fill("browser_cancel_owner");await el("connect").click();await text("status","Çalışma alanları yüklendi");
  await el("workspace-name").fill("Cancel UI fixture");await el("create-workspace").click();await text("scope-role","Alan: Sahip");
  await el("room-name").fill("Cancel room");await el("create-room").click();await text("scope-role","Oda: Sahip");
  await el("session-label").fill("Fake agent");await affirm("start");await text("session-detail","ready");
  assert.ok(await el("cancel-prompt").isDisabled());
  assert.equal(await el("cancel-status").getAttribute("aria-live"),"polite");
  await el("prompt").fill("hold-cancel");await el("ask").click();await text("prompt-status","İstem çalışıyor");
  await el("cancel-prompt").click();await text("cancel-status","henüz doğrulanamadı");
  assert.equal(posts.length,0,"must not cancel mismatched active prompt");
  mismatch=false;
  await el("cancel-prompt").click();await text("cancel-status","Sağlayıcı istem iptalini bildirdi");
  assert.equal(posts.length,1);assert.match(posts[0].promptRunId,/^[0-9a-f-]{36}$/);
  assert.ok(await el("cancel-prompt").isDisabled());
  await el("prompt").fill("reuse same process");await el("ask").click();await text("response","fake reply: reuse same process");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  const stoppedId=await el("session").inputValue();
  await affirm("stop");await text("session-detail","stopped");
  assert.ok(await el("resume").isEnabled());
  await affirm("resume",true);
  await text("status","Sağlayıcı oturumu sürdürüldü");
  await text("session-detail","ready");
  assert.notEqual(await el("session").inputValue(),stoppedId);
  assert.ok(await el("resume").isDisabled());
  const resumedId=await el("session").inputValue();
  await affirm("consent");await text("session-detail","mesajlaşma açık");
  await el("session-label").fill("Handoff receiver");await affirm("start");
  await page.waitForFunction(()=>document.querySelector("#session").selectedOptions[0]?.textContent.startsWith("Handoff receiver") &&
    document.querySelector("#session-detail").textContent.includes("ready"));
  const receiverId=await el("session").inputValue();
  await affirm("consent");await text("session-detail","mesajlaşma açık");
  await el("session").selectOption(resumedId);
  await el("recipient").selectOption(receiverId);
  await el("message").fill("Review the local fixture");
  await el("handoff-offer").focus();await page.keyboard.press("Enter");
  await text("handoff-list","Kabul bekliyor");
  await el("session").selectOption(receiverId);
  await el("handoff-refresh").click();
  await page.getByRole("button",{name:"Görevi kabul et"}).click();
  await page.getByLabel("Görev sonucu").fill("Fixture checked");
  await page.getByRole("button",{name:"Sonucu bildir"}).click();
  await text("handoff-list","Sonuç: Fixture checked");
  await el("session").selectOption(resumedId);
  await el("handoff-refresh").click();await text("handoff-list","Sonuç: Fixture checked");
  await affirm("consent");await text("session-detail","mesajlaşma kapalı");
  assert.equal(await el("handoff-list").textContent(),"");
  // A provider can decline cancellation, even after permission withdrawal.
  await el("prompt").fill("ask-permission");await el("ask").click();
  await el("permissions").click();await text("permission-list","Run the requested test");
  await el("cancel-prompt").click();await text("cancel-status","sağlayıcı iptali doğrulamadı");
  assert.equal(posts.length,2);assert.notEqual(posts[0].promptRunId,posts[1].promptRunId);
  assert.ok(await el("cancel-prompt").isDisabled());
  // Delayed active-prompt GET must not issue a POST after identity disconnects.
  await el("prompt").fill("hold-cancel");await el("ask").click();await text("prompt-status","İstem çalışıyor");
  delayRead=true;const intercept=new Promise(r=>entered=r);
  await el("cancel-prompt").click();await intercept;
  await el("disconnect").click();release();
  await page.waitForTimeout(150);assert.equal(posts.length,2);
  assert.ok(await el("cancel-prompt").isDisabled());
  assert.equal(await el("response").textContent(),"Yanıt burada görünecek.");
  assert.deepEqual(errors,[]);
  console.log("PASS real Chromium dashboard: nonce mismatch blocks cancellation, real fake ACP cancel confirms, same session reusable, keyboard ACP resume, private task acceptance/result and opt-out, ignored cancel not confirmed, stale scope cannot POST, narrow viewport, disconnect clears");
} finally {
  if(browser)await browser.close();
  if(child&&child.exitCode===null){child.kill("SIGTERM");await Promise.race([ended,new Promise(r=>setTimeout(r,5000))]);if(child.exitCode===null){child.kill("SIGKILL");await ended;}}
  rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
