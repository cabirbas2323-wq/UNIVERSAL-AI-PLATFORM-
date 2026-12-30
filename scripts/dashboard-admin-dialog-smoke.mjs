/** Real loopback dashboard / room edit, with a committed write whose response stalls.
 * No real user data, external AI, or network access. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
const mp=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mp||!executablePath||!isAbsolute(mp)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Trusted browser paths and isolated loopback fixture required.");
const output=process.env.UAP_ADMIN_DIALOG_OUTPUT;
if(output&&!isAbsolute(output)) throw Error("Optional output directory must be absolute.");
const {chromium}=await import(pathToFileURL(mp).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,policy,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const actor="admin_dialog_fixture";
const viewer="admin_dialog_viewer";
const ws=store.createWorkspace("Fixture workspace",actor);
const room=store.createRoom(ws.workspaceId,actor,"Fixture room");
store.addWorkspaceMember(ws.workspaceId,actor,viewer,WorkspaceRole.VIEWER);
store.addRoomMember(room.roomId,actor,viewer,RoomRole.VIEWER);
const session=store.createAgentSession(room.roomId,actor,"codex","Unstarted test configuration");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin="http://127.0.0.1:"+server.address().port, profilePath="/api/rooms/"+room.roomId+"/profile";
let browser,mode="normal",patches=0;const errors=[];
try {
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  await context.route("**/*",async route=>{
    const r=route.request();
    if(!r.url().startsWith(origin+"/")){errors.push("external request");return route.abort()}
    if(r.method()==="GET"&&new URL(r.url()).pathname===profilePath&&mode==="malformed"){
      mode="normal";
      return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({
        ...store.getRoomProfile(room.roomId,actor), revision:"invalid", unexpected:"secret-fixture-marker"
      })});
    }
    if(r.method()==="PATCH"&&new URL(r.url()).pathname===profilePath){
      patches++;
      if(mode==="hang"){
        mode="normal";
        const result=await route.fetch();
        assert.equal(result.status(),200);await result.dispose();
        console.log("Fixture: room profile persisted before response was withheld.");
        return; // persisted write, withheld response
      }
    }
    return route.continue();
  });
  const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));
  page.on("dialog",dialog=>dialog.accept());
  await page.goto(origin+"/#settings");
  await page.locator("#actor").fill(actor);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();
  await page.getByRole("button",{name:"Fixture room yönetimi"}).click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  const admin=page.locator("dialog.admin");
  const direct=page.getByRole("button",{name:"Oda Ayarları",exact:true});
  await direct.focus();
  await page.keyboard.press("Enter");
  await admin.locator("#admin-name").waitFor();
  assert.equal(await admin.locator("#admin-name").inputValue(),"Fixture room");
  assert.equal(await admin.locator("#admin-description").inputValue(),"");
  if(output) await page.screenshot({path:join(output,"room-settings-desktop.png")});
  await page.setViewportSize({width:320,height:700});
  const bounds=await admin.evaluate(el=>({client:el.clientWidth,scroll:el.scrollWidth,width:el.getBoundingClientRect().width}));
  assert.ok(bounds.width<=320&&bounds.scroll<=bounds.client+1,"room settings fits narrow viewport");
  if(output) await page.screenshot({path:join(output,"room-settings-narrow.png")});
  await page.setViewportSize({width:1280,height:900});
  assert.equal(await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).isDisabled(),true);
  await admin.locator("#admin-name").fill(" ");
  assert.equal(await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).isDisabled(),true);
  await admin.locator("#admin-name").fill("Forbidden\u202e control");
  assert.equal(await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).isDisabled(),true);
  await admin.locator("#admin-name").fill("Cancelled direct settings draft");
  await page.keyboard.press("Escape");
  await admin.waitFor({state:"detached"});
  assert.equal(patches,0);
  assert.equal(await direct.evaluate(el=>document.activeElement===el),true);
  console.log("PASS direct room settings opens actual scoped profile; invalid input blocked; Escape preserves focus and no PATCH");
  async function edit(name){
    await page.locator('summary[aria-label="Oda işlemleri"]').click();
    await page.getByRole("button",{name:"Odayı düzenle"}).click();
    await admin.locator("#admin-name").fill(name);
    await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).click();
  }
  mode="hang";await edit("Confirmed on server, response unavailable");
  await admin.getByRole("status").getByText(/doğrulanamadı/i).waitFor({timeout:20000});
  assert.equal(store.getRoomProfile(room.roomId,actor).name,"Confirmed on server, response unavailable");
  assert.equal(patches,1);
  assert.equal(await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).isDisabled(),true);
  await admin.getByRole("button",{name:"Kapat"}).click();await admin.waitFor({state:"detached"});
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
  await direct.click();
  await admin.locator("#admin-name").fill("Verified subsequent edit");
  await admin.locator("#admin-description").fill("Türkçe oda açıklaması");
  await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).click();
  await admin.waitFor({state:"detached"});
  assert.equal(patches,2);
  assert.equal(store.getRoomProfile(room.roomId,actor).name,"Verified subsequent edit");
  assert.equal(store.getRoomProfile(room.roomId,actor).description,"Türkçe oda açıklaması");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
  await direct.click();
  await admin.locator("#admin-name").waitFor();
  const externallyUpdated=store.updateRoomProfile(room.roomId,actor,{name:"Verified subsequent edit",description:"Yeni sürüm",expectedRevision:2});
  assert.equal(externallyUpdated.revision,3);
  await admin.locator("#admin-description").fill("Stale draft");
  await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).click();
  await admin.getByRole("status").getByText(/doğrulanamadı/i).waitFor();
  assert.equal(await admin.getByRole("button",{name:"Değişiklikleri kaydet"}).isDisabled(),true);
  assert.equal(store.getRoomProfile(room.roomId,actor).description,"Yeni sürüm");
  assert.equal(patches,3);
  await admin.getByRole("button",{name:"Kapat"}).click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
  // Wait for the dashboard's independent profile read after refresh, so
  // the injected response targets the next explicit settings dialog GET.
  await page.waitForFunction(()=>document.querySelector("#screen .room-description")?.textContent==="Yeni sürüm");
  mode="malformed";
  await direct.click();
  await admin.getByRole("status").getByText(/Oda bilgileri doğrulanamadı/i).waitFor();
  assert.equal(await admin.locator("#admin-name").count(),0);
  assert.ok(!(await admin.textContent()).includes("secret-fixture-marker"));
  assert.equal(patches,3);
  await admin.getByRole("button",{name:"Kapat"}).click();
  await admin.waitFor({state:"detached"});
  console.log("PASS conflicting revision blocks stale update and malformed profile fails closed without leaking response");
  await page.getByRole("button",{name:"İzinler ve erişim",exact:true}).click();
  await admin.locator("#admin-principal").selectOption(session.sessionId);
  await admin.locator("#admin-resource").fill("test.resource");
  await admin.locator("#admin-resource-id").fill("fixture-id");
  await admin.locator("#admin-operation").fill("read");
  await admin.locator("#admin-effect").selectOption("allow");
  await admin.getByRole("button",{name:"Kural ekle"}).click();
  await admin.getByRole("status").getByText("Değişiklik doğrulandı.").waitFor();
  let grants=policy.listActionPermissionGrants(room.roomId,actor);
  assert.equal(grants.length,1);assert.equal(grants[0].effect,"allow");
  assert.equal(grants[0].principalId,session.sessionId);assert.equal(grants[0].revokedAt,null);
  assert.ok(Date.parse(grants[0].expiresAt)>Date.now());
  await admin.getByRole("button",{name:"Geri al"}).click();
  await admin.getByRole("status").getByText("Değişiklik doğrulandı.").waitFor();
  grants=policy.listActionPermissionGrants(room.roomId,actor);
  assert.equal(grants.length,1);assert.ok(grants[0].revokedAt);
  console.log("PASS scoped grant create/revoke uses exact durable readback; no agent/provider start");
  await admin.getByRole("button",{name:"Kapat"}).click();
  await page.locator("#settings").click();
  await page.locator("#disconnect").click();
  await page.locator("#actor").fill(viewer);await page.locator("#connect").click();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
  await page.locator("#rooms-page").click();
  await page.getByRole("button",{name:"Verified subsequent edit yönetimi"}).click();
  await page.getByRole("main",{name:"Oda yönetimi"}).waitFor();
  assert.equal(await direct.isDisabled(),true);
  await page.locator('summary[aria-label="Oda işlemleri"]').click();
  assert.equal(await page.getByRole("button",{name:"Odayı düzenle"}).isDisabled(),true);
  assert.equal(await page.getByRole("button",{name:"Odayı sil (desteklenmiyor)"}).isDisabled(),true);
  for(const [name,reason] of [
    ["AI kaydını sil (desteklenmiyor)","room-delete-agent-reason"],
    ["Diğer kaynak (desteklenmiyor)","room-other-resource-reason"],
    ["Oda türünü değiştir (desteklenmiyor)","room-change-type-reason"],
    ["Odayı sil (desteklenmiyor)","room-delete-reason"],
  ]) {
    const control=page.getByRole("button",{name,exact:true});
    assert.ok(await control.isDisabled());assert.equal(await control.getAttribute("aria-describedby"),reason);
    const note=page.locator("#"+reason);assert.ok(await note.isVisible());assert.ok((await note.textContent()).length>20);
  }
  assert.ok(await page.getByText(/Görev aktarımı için kendi etkin/).isVisible());
  assert.ok(await page.getByText(/Seçili AI henüz çalışmıyor|İstem göndermek için (önce|hazır)/).isVisible());

  assert.equal(patches,3);
  console.log("PASS viewer cannot edit from either entry; unsupported destructive action visibly disabled");
  assert.deepEqual(errors,[]);
  console.log("PASS committed write with hanging response releases modal; no replay; refresh before new edit; exact persisted profile verified");
}finally{
  await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
