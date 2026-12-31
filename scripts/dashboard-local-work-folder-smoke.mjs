/** Actual Chromium, secure local Bearer and synthetic metadata only. No external service/provider/user files. */
import assert from "node:assert/strict";
import {isAbsolute,join} from "node:path";
import {pathToFileURL} from "node:url";
import {mkdtemp,realpath,mkdir,rm,stat,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {randomBytes} from "node:crypto";
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Explicit disposable Chromium fixture required");
const {chromium}=await import(pathToFileURL(mod).href);
const scratch=await realpath(await mkdtemp(join(tmpdir(),"uap-private-folder-ui-")));
const root=join(scratch,"synthetic workspaces");
const owner="user_owner",viewer="fixture-folder-viewer";
const secrets=new Map([owner,viewer].map(actor=>[actor,randomBytes(32).toString("base64url")]));
const {localBearerFingerprint}=await import("../dist/platform/local-identity.js");
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";process.env.HOST="127.0.0.1";delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
process.env.UAP_LOCAL_AUTH_JSON=JSON.stringify([...secrets].map(([actorId,key])=>({actorId,sha256:localBearerFingerprint(key)})));
process.env.UAP_WORKSPACE_ROOT=root;
const {app,store,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const {defaultRoomDirectoryName}=await import("../dist/platform/default-room-folder.js");
const workspaceAdmin="fixture-workspace-admin";
const ws=store.createWorkspace("Synthetic private folder workspace",workspaceAdmin);
store.addWorkspaceMember(ws.workspaceId,workspaceAdmin,owner,WorkspaceRole.EDITOR);
const room=store.createRoom(ws.workspaceId,owner,"Synthetic private folder room");
store.addWorkspaceMember("ws_default",owner,viewer,WorkspaceRole.VIEWER);
store.addWorkspaceMember(ws.workspaceId,workspaceAdmin,viewer,WorkspaceRole.VIEWER);
store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
const relative=defaultRoomDirectoryName(room.roomId),expected=join(root,relative);
const endpoint="/api/rooms/"+room.roomId+"/local-work-folder";
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
let browser;const requests=[],errors=[];
try{
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath:exe});
  async function pageFor(actor){
    const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
    await context.grantPermissions(["clipboard-read","clipboard-write"],{origin});
    await context.route("**/*",async route=>{
      const q=route.request();
      if(!q.url().startsWith(origin+"/")){errors.push("external");return route.abort();}
      const pathname=new URL(q.url()).pathname;
      if(pathname.endsWith("/local-work-folder")){
        assert.equal(q.method(),"GET");assert.equal(pathname,endpoint);
        assert.equal(q.headers()["x-uap-expected-actor"],actor);
        assert.equal(q.headers()["authorization"],"Bearer "+secrets.get(actor));
        assert.equal(q.postData(),null);
        requests.push({actor,path:pathname});
      }
      return route.continue();
    });
    const page=await context.newPage();page.on("pageerror",()=>errors.push("page error"));
    await page.goto(origin+"/#settings");await page.locator("#auth-mode").selectOption("bearer");
    await page.locator("#token").fill(secrets.get(actor));await page.locator("#connect").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    await page.locator("#rooms-page").click();
    if(await page.locator("#workspace").inputValue()!==ws.workspaceId)
      await page.locator("#screen").getByRole("button",{name:/Synthetic private folder workspace/}).click();
    await page.locator("#screen").getByRole("button",{name:/Synthetic private folder room/}).first().click();
    await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
    await page.waitForFunction(id=>document.querySelector("#room").value===id,room.roomId);
    await page.locator("#screen").getByRole("button",{name:"Kaynaklar",exact:true}).click();
    return {context,page,hub:page.locator("dialog.room-resources-hub")};
  }
  const own=await pageFor(owner);
  const feature=own.hub.getByRole("button",{name:"Yerel çalışma klasörü",exact:true});assert.ok(await feature.isEnabled());
  assert.equal(requests.length,0);await feature.click();
  const dlg=own.page.locator("dialog.room-local-folder");await dlg.waitFor();
  const field=dlg.getByLabel("Beklenen yerel klasör yolu"),check=dlg.getByRole("button",{name:"Klasörü kontrol et"}),copy=dlg.getByRole("button",{name:"Yolu kopyala"});
  const waitNotice=text=>own.page.waitForFunction(text=>document.querySelector("dialog.room-local-folder [role=status]")?.textContent.includes(text),text);
  assert.equal(requests.length,0);assert.ok(await copy.isDisabled());
  await check.click();await waitNotice("Güvenli yerel yol doğrulanamadı");
  assert.equal(requests.length,1);assert.ok(!await field.isVisible());await assert.rejects(stat(root),{code:"ENOENT"});
  await mkdir(root);await check.click();await waitNotice("henüz mevcut değil");
  assert.equal(await field.inputValue(),expected);assert.ok(await copy.isEnabled());await assert.rejects(stat(expected),{code:"ENOENT"});
  await copy.click();await waitNotice("panoya kopyalandı");
  assert.equal(await own.page.evaluate(()=>navigator.clipboard.readText()),expected);
  assert.equal(requests.length,3);
  assert.ok(!await own.page.evaluate(pathname=>JSON.stringify([localStorage,sessionStorage]).includes(pathname),expected));
  await mkdir(expected);await check.click();await waitNotice("şu anda mevcut");
  assert.equal(await field.inputValue(),expected);
  await own.page.setViewportSize({width:390,height:844});
  const shape=await dlg.evaluate(node=>({width:node.getBoundingClientRect().width,scroll:node.scrollWidth,client:node.clientWidth}));
  assert.ok(shape.width<=390&&shape.scroll<=shape.client+1);
  await rm(expected,{recursive:true});const alias=join(root,"other-folder");await mkdir(alias);await symlink(alias,expected,"junction");
  await check.click();await waitNotice("Güvenli yerel yol doğrulanamadı");assert.ok(!await field.isVisible());assert.equal(await field.inputValue(),"");assert.ok(await copy.isDisabled());
  await rm(expected,{recursive:true});await mkdir(expected);await check.click();await waitNotice("şu anda mevcut");
  // A real workspace role downgrade denies the fresh copy read and clears the path.
  await own.page.evaluate(()=>navigator.clipboard.writeText("fixture-clipboard-unchanged"));
  store.addWorkspaceMember(ws.workspaceId,workspaceAdmin,owner,WorkspaceRole.VIEWER);
  await copy.click();await waitNotice("Güncel yerel klasör veya yetki doğrulanamadı");
  assert.equal(await own.page.evaluate(()=>navigator.clipboard.readText()),"fixture-clipboard-unchanged");
  assert.equal(await field.inputValue(),"");assert.ok(await copy.isDisabled());
  store.addWorkspaceMember(ws.workspaceId,workspaceAdmin,owner,WorkspaceRole.EDITOR);
  await check.click();await waitNotice("şu anda mevcut");
  // Scope change clears cached path before another copy, no background poll.
  const beforeCopy=requests.length;
  await own.page.locator("#room").evaluate(node=>{node.value="";node.dispatchEvent(new Event("change"));});
  await own.page.waitForFunction(()=>document.querySelector("dialog.room-local-folder [role=status]")?.textContent.includes("Yerel yol temizlendi"));
  assert.equal(await field.inputValue(),"");assert.ok(await copy.isDisabled());assert.equal(requests.length,beforeCopy);
  await dlg.getByRole("button",{name:"Kapat",exact:true}).click();await dlg.waitFor({state:"detached"});assert.equal(await dlg.count(),0);await own.context.close();
  const readOnly=await pageFor(viewer);const viewerFeature=readOnly.hub.getByRole("button",{name:"Yerel çalışma klasörü",exact:true});
  assert.ok(await viewerFeature.isDisabled());assert.equal(requests.some(r=>r.actor===viewer),false);await readOnly.context.close();
  assert.deepEqual(errors,[]);assert.equal(requests.length,8);
  console.log("PASS actual secure Bearer owner-only explicit local-folder hint, missing no create, private clipboard, symlink blocked, actual workspace downgrade clears path and denies copy, scope clear, narrow layout and viewer disabled; no external network");
}finally{
  await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await acpManager.stopAll();await mcpManager.stopAll();await rm(scratch,{recursive:true,force:true});
}
