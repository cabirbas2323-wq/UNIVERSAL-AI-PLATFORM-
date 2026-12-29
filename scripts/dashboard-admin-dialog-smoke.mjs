/** Real loopback dashboard / room edit, with a committed write whose response stalls.
 * No real user data, external AI, or network access. */
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
const mp=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mp||!executablePath||!isAbsolute(mp)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Trusted browser paths and isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(mp).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,policy,acpManager,mcpManager}=await import("../dist/server.js");
const actor="admin_dialog_fixture";
const ws=store.createWorkspace("Fixture workspace",actor);
const room=store.createRoom(ws.workspaceId,actor,"Fixture room");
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
  await edit("Verified subsequent edit");
  await admin.waitFor({state:"detached"});
  assert.equal(patches,2);
  assert.equal(store.getRoomProfile(room.roomId,actor).name,"Verified subsequent edit");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alan ve oda yetkileri yenilendi"));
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
  assert.deepEqual(errors,[]);
  console.log("PASS committed write with hanging response releases modal; no replay; refresh before new edit; exact persisted profile verified");
}finally{
  await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
