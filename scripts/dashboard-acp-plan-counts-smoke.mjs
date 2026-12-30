/** Actual local Chromium and fake stdio provider only. No real account. */
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,out=process.env.UAP_PLAN_COUNTS_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(out&&!isAbsolute(out)))throw Error("Explicit isolated fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const root=mkdtempSync(join(tmpdir(),"uap-plan-browser-")),owner="user_owner",other="plan-fixture-other",token=randomBytes(32).toString("base64url");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=root;
const {localBearerFingerprint}=await import("../dist/platform/local-identity.js");
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)}]);
const {app,store,acpManager,mcpManager}=await import("../dist/server.js"),{WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const fixture=join(root,"fake-acp-plan-ui.mjs");
const source=readFileSync(fileURLToPath(new URL("../src/tests/fixtures/fake-acp-plan-counts.mjs",import.meta.url)),"utf8");
assert.match(source,/,1600\)/);writeFileSync(fixture,source.replace(",1600)",",8000)"));
acpManager.profileForProvider=()=>({providerId:"gemini",executable:process.execPath,args:[fixture],installHint:"fixture"});
const room=store.createRoom("ws_default",owner,"Plan fixture room");
store.addWorkspaceMember("ws_default",owner,other,WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,owner,other,RoomRole.EDITOR);
store.createAgentSession(room.roomId,other,"gemini","Other owner fixture");
const started=await acpManager.startSession({roomId:room.roomId,actorUserId:owner,provider:"gemini",label:"Own plan fixture"});
const {session}=started;
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port,endpoint="/api/acp/sessions/"+session.sessionId+"/plan-counts";
let browser,hold=false,releaseHeld;const requests=[],errors=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const r=route.request(),url=new URL(r.url());if(url.origin!==origin){errors.push("external");return route.abort();}
  requests.push([r.method(),url.pathname]);
  if(url.pathname===endpoint){assert.equal(r.method(),"GET");assert.equal(r.headers()["x-uap-expected-actor"],owner);assert.equal(r.headers()["authorization"],"Bearer "+token);assert.equal(r.postData(),null);
    if(hold){const response=await route.fetch();await new Promise(resolve=>releaseHeld=resolve);try{await route.fulfill({response});}catch{}finally{await response.dispose();}return;}
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 await page.goto(origin+"/#settings");await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(token);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Plan fixture room yönetimi",exact:true}).click();await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 await page.getByRole("button",{name:/Other owner fixture/}).click();
 const read=page.locator("#agent-plan-counts-read"),status=page.locator("#agent-plan-counts-status");
 const count=()=>requests.filter(([m,p])=>m==="GET"&&p===endpoint).length;
 assert.equal(await read.count(),0);assert.equal(count(),0);
 await page.getByRole("button",{name:/Own plan fixture/}).click();assert.equal(await read.count(),0);
 const prompt=page.getByRole("textbox",{name:"AI istemi"});
 const send=page.getByRole("button",{name:"Gönder",exact:true}).filter({visible:true});
 const cancel=page.getByRole("button",{name:"İptal",exact:true}).filter({visible:true});
 const begin=async(text)=>{
   await prompt.fill(text);await send.click();await read.waitFor();assert.ok(await send.isDisabled());
   for(let i=0;i<100&&!acpManager.activePrompt(session.sessionId,owner);i++)await new Promise(r=>setTimeout(r,10));
   assert.ok(acpManager.activePrompt(session.sessionId,owner));
   // Allow the synthetic provider update to reach the existing local transport.
   await new Promise(r=>setTimeout(r,200));
 };
 const idle=async()=>{await read.waitFor({state:"detached"});await page.waitForFunction(()=>!document.querySelector('#ask').disabled);};
 const cancelAndReturn=async()=>{
   await cancel.click();await read.waitFor({state:"detached"});
   await page.locator("#cancel-prompt").click();await idle();
   await page.locator("#rooms-page").click();
   await page.getByRole("button",{name:"Plan fixture room yönetimi",exact:true}).click();
   await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
   await page.getByRole("button",{name:/Own plan fixture/}).click();
 };
 await begin("valid");assert.equal(count(),0);assert.ok(await cancel.isEnabled());await read.click();
 await status.getByText(/Toplam 3 · Tamamlanan 1 · Devam eden 1 · Bekleyen 1/).waitFor();
 assert.equal(count(),1);assert.ok(await cancel.isEnabled());assert.match(await status.locator("..").textContent(),/bu istemle eşleşmesi doğrulanmadı/);
 assert.doesNotMatch(await status.locator("..").textContent(),/synthetic-plan-private-text|synthetic-plan-metadata|%/);
 if(out)await page.screenshot({path:join(out,"provider-plan-counts.png")});
 await cancelAndReturn();assert.equal(await status.count(),0);assert.equal(count(),1);
 await begin("wrong");await read.click();await status.getByText(/bilinmiyor/).waitFor();assert.equal(count(),2);await cancelAndReturn();
 hold=true;await begin("valid");await read.click();
 for(let i=0;i<100&&!releaseHeld;i++)await new Promise(r=>setTimeout(r,10));assert.ok(releaseHeld);
 // A delayed local read cannot reinsert its old snapshot after the real prompt settles.
 await idle();releaseHeld();hold=false;await page.waitForTimeout(150);
 assert.equal(await status.count(),0);assert.ok(!(await page.locator("body").textContent()).includes("Son anlık okuma: Toplam"));
 assert.equal(count(),3);
 const writes=requests.filter(([m])=>m!=="GET");
 assert.equal(writes.length,5);assert.ok(writes.every(([m,p])=>m==="POST"&&p.startsWith("/api/acp/sessions/")&&(p.endsWith("/prompt")||p.endsWith("/cancel-prompt"))));
 assert.deepEqual(errors,[]);
 assert.ok(!(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))).includes("Toplam 3"));
 console.log("PASS actual Chromium: explicit own local-session checklist single GET, no auto read, unknown, cancellation remains available, delayed read ignored after prompt settlement, no text/persistence/external requests; synthetic ACP only");
 await context.close();
}finally{
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});
}
