/** Actual local Chromium/Bearer HTTP and explicit fake stdio fixture only. */
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,out=process.env.UAP_MODEL_SELECTOR_OUTPUT;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1"||(out&&!isAbsolute(out)))throw Error("Explicit isolated fixture required.");
const {chromium}=await import(pathToFileURL(mod).href);
const root=mkdtempSync(join(tmpdir(),"uap-model-browser-")),owner="user_owner",other="model-fixture-other",token=randomBytes(32).toString("base64url");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.UAP_WORKSPACE_ROOT=root;
const {localBearerFingerprint}=await import("../dist/platform/local-identity.js");
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([{actorId:owner,sha256:localBearerFingerprint(token)}]);
const {app,store,acpManager,mcpManager}=await import("../dist/server.js"),{WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
acpManager.profileForProvider=()=>({providerId:"gemini",executable:process.execPath,args:[fileURLToPath(new URL("../src/tests/fixtures/fake-acp-model-selector.mjs",import.meta.url))],installHint:"fixture"});
const room=store.createRoom("ws_default",owner,"Model fixture room");
store.addWorkspaceMember("ws_default",owner,other,WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,owner,other,RoomRole.EDITOR);
store.createAgentSession(room.roomId,other,"gemini","Other owner fixture");
const {session}=await acpManager.startSession({roomId:room.roomId,actorUserId:owner,provider:"gemini",label:"Own model fixture"});
const server=app.listen(0,"127.0.0.1");await new Promise((r,j)=>{server.once("listening",r);server.once("error",j)});
const origin="http://127.0.0.1:"+server.address().port,endpoint="/api/acp/sessions/"+session.sessionId+"/model";
let browser,hold=false,releaseHeld;const requests=[],errors=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const r=route.request(),url=new URL(r.url());if(url.origin!==origin){errors.push("external");return route.abort();}
  requests.push([r.method(),url.pathname]);
  if(url.pathname===endpoint){assert.equal(r.headers()["x-uap-expected-actor"],owner);assert.equal(r.headers()["authorization"],"Bearer "+token);assert.equal(r.postData(),null);
    if(hold){const response=await route.fetch();await new Promise(resolve=>releaseHeld=resolve);try{await route.fulfill({response});}catch{}finally{await response.dispose();}return;}
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
 await page.goto(origin+"/#settings");await page.locator("#auth-mode").selectOption("bearer");await page.locator("#token").fill(token);await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 await page.locator("#rooms-page").click();await page.getByRole("button",{name:"Model fixture room yönetimi",exact:true}).click();await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
 await page.getByRole("button",{name:/Own model fixture/}).click();
 const open=()=>page.getByRole("button",{name:"Model seçeneğini oku",exact:true}).filter({visible:true});
 const count=()=>requests.filter(([m,p])=>m==="GET"&&p===endpoint).length;
 assert.equal(count(),0);await open().click();const dialog=page.locator("dialog.agent-model-dialog");await dialog.waitFor();assert.equal(count(),0);
 await dialog.locator("#agent-model-read").click();await dialog.locator("#agent-model-status").getByText(/same-batch-model/).waitFor();assert.equal(count(),1);
 assert.doesNotMatch(await dialog.textContent(),/synthetic-private-config|synthetic-confidential-description|private synthetic display name/);
 assert.match(await dialog.textContent(),/Gerçek çıkarım modelinin/);
 if(out)await page.screenshot({path:join(out,"provider-model-selector.png")});
 await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});
 await acpManager.prompt(session.sessionId,owner,"invalid");
 await open().click();await dialog.locator("#agent-model-read").click();await dialog.locator("#agent-model-status").getByText(/bilinmiyor/).waitFor();assert.equal(count(),2);
 await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});
 hold=true;await open().click();await dialog.locator("#agent-model-read").click();
 for(let i=0;i<100&&!releaseHeld;i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.ok(releaseHeld);await dialog.getByRole("button",{name:"Kapat",exact:true}).click();await dialog.waitFor({state:"detached"});
 releaseHeld();hold=false;assert.equal(count(),3);assert.ok(!(await page.locator("body").textContent()).includes("Son bildirilen model seçeneği:"));
 await page.getByRole("button",{name:/Other owner fixture/}).click();assert.ok(await open().isDisabled());assert.equal(count(),3);
 assert.equal(requests.filter(([m])=>m!=="GET").length,0);assert.deepEqual(errors,[]);
 assert.ok(!await page.evaluate(value=>JSON.stringify([localStorage,sessionStorage]).includes(value),"same-batch-model"));
 await context.close();console.log("PASS actual authenticated browser explicit read, provider-reported safe selector and unknown, other-owner disabled, zero browser writes/external requests; fake ACP only");
}finally{
 await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});
}
