/** Actual compiled local HTTP + isolated Chromium + a real fake stdio MCP child.
 * No remote service, actual AI, real file access or tool call. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if (!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")
  throw Error("Trusted browser paths and explicit isolated loopback fixture required.");
const output=process.env.UAP_MCP_ADMIN_OUTPUT;
if (output&&!isAbsolute(output)) throw Error("Output path must be absolute.");
const {chromium}=await import(pathToFileURL(modulePath).href);
const temp=mkdtempSync(join(tmpdir(),"uap-mcp-admin-"));
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
process.env.UAP_WORKSPACE_ROOT=join(temp,"workspaces");
const {app,store,policy,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const server=app.listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
const origin="http://127.0.0.1:"+server.address().port;
let browser;
const errors=[],requests=[],responses=[];
let dropWrite="";
const owner="mcp_admin_owner",viewer="mcp_admin_viewer",editor="mcp_admin_editor",outsider="mcp_admin_outsider";
const ws=store.createWorkspace("MCP fixture",owner);
const room=store.createRoom(ws.workspaceId,owner,"Fixture room");
const otherRoom=store.createRoom(ws.workspaceId,owner,"Separate room");
store.addWorkspaceMember(ws.workspaceId,owner,viewer,WorkspaceRole.VIEWER);
store.addRoomMember(room.roomId,owner,viewer,RoomRole.VIEWER);
store.addWorkspaceMember(ws.workspaceId,owner,editor,WorkspaceRole.EDITOR);
store.addRoomMember(room.roomId,owner,editor,RoomRole.EDITOR);
const ownSession=store.createAgentSession(room.roomId,owner,"gemini","Benim AI fixture");
const foreignSession=store.createAgentSession(room.roomId,editor,"gemini","Başkasının AI fixture");
const trigger=join(temp,"PRIVATE_TRIGGER_PATH"),called=join(temp,"PRIVATE_CALL_MARKER");
const fixture=fileURLToPath(new URL("./fixtures/mcp-room-admin-fake.mjs",import.meta.url));
const roomBase="/api/rooms/"+room.roomId;
const marker=/PRIVATE_(DESCRIPTION|SCHEMA|SERVER_INFO|TRIGGER_PATH|CALL_MARKER)|mcp-room-admin-fake\.mjs|workingDirectory|envKeys|inputSchema|"command"|"args"/;
const req=async(actor,path,method="GET",body,expected=200)=>{
  const response=await fetch(origin+path,{method,headers:{"x-actor-user-id":actor,"content-type":"application/json"},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(5000)});
  assert.equal(response.status,expected,method+" "+path);
  const data=await response.json();
  assert.doesNotMatch(JSON.stringify(data),marker);
  return data;
};
try{
  const registered=await mcpManager.registerServer(room.roomId,owner,{
    name:"Sentetik MCP",command:process.execPath,args:[fixture,trigger,called],envKeys:[],
  });
  const serverId=registered.serverId;
  const names=roomBase+"/mcp/servers/"+serverId+"/catalog";
  const list=roomBase+"/mcp/catalog";
  const exact=roomBase+"/mcp/servers/"+serverId+"/tools/read_fixture/session-permissions/"+ownSession.sessionId;
  const projection=await req(owner,list);
  assert.deepEqual(projection,{roomId:room.roomId,role:"owner",servers:[{serverId,name:"Sentetik MCP"}]});
  const first=await req(owner,names);
  assert.deepEqual(first,{roomId:room.roomId,serverId,role:"owner",catalogRevision:first.catalogRevision,
    toolNames:["read_fixture","inspect_fixture","unsafe\u202etool"],executionRequiresGrant:true});
  assert.deepEqual(await req(viewer,list),{...projection,role:"viewer"});
  assert.deepEqual(await req(viewer,names),{...first,role:"viewer"});
  await req(outsider,list,"GET",undefined,403);await req(outsider,names,"GET",undefined,403);
  await req(owner,"/api/rooms/"+otherRoom.roomId+"/mcp/servers/"+serverId+"/catalog","GET",undefined,404);
  await req(viewer,exact,"GET",undefined,403);
  await req(owner,exact,"POST",{effect:"allow",expiresAt:new Date(Date.now()+900000).toISOString(),
    expectedCatalogRevision:first.catalogRevision+1},409);
  assert.equal(policy.listActionPermissionGrants(room.roomId,owner).length,0);
  console.log("PASS real MCP owner/viewer projections, exact names and revision; outsider/other room denied, stale POST 409, no raw metadata");

  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=="1",executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:"block"});
  await context.route("**/*",async route=>{
    const r=route.request();
    if(!r.url().startsWith(origin+"/")){errors.push("unexpected network");return route.abort();}
    const method=r.method(),path=new URL(r.url()).pathname;
    requests.push([method,path]);
    if(dropWrite===method&&path.startsWith(exact)){
      dropWrite="";
      const response=await route.fetch();
      assert.equal(response.status(),method==="POST"?201:200);
      await response.dispose();
      return route.abort("failed");
    }
    return route.continue();
  });
  const page=await context.newPage();
  page.on("pageerror",error=>errors.push(error.message));
  page.on("response",response=>{
    const path=new URL(response.url()).pathname;
    if(path===list||path===names||path===exact||path.startsWith(exact+"/")) {
      responses.push(response.json().then(data=>assert.doesNotMatch(JSON.stringify(data),marker)));
    }
  });
  await page.goto(origin+"/#settings");
  async function connect(actor){
    if(await page.locator("#disconnect").isEnabled())await page.locator("#disconnect").click();
    await page.locator("#actor").fill(actor);await page.locator("#connect").click();
    await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
    assert.equal(await page.locator("#workspace").inputValue(),ws.workspaceId);
    if(await page.locator("#room").inputValue()!==room.roomId) {
      await page.locator("#room").selectOption(room.roomId);
      await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("İşlem tamamlandı."));
    }
    assert.equal(await page.locator("#room").inputValue(),room.roomId);
    if(actor===owner) await page.locator("#session").selectOption(ownSession.sessionId);
    await page.locator("#rooms-page").click();
  }
  const modal=page.locator("dialog.mcp-room-admin"), status=modal.getByRole("status");
  const opening=()=>page.locator("#screen").getByRole("button",{name:"Eklentiler",exact:true}).first();
  const postCount=()=>requests.filter(([m,p])=>m==="POST"&&p===exact).length;
  const deleteCount=()=>requests.filter(([m,p])=>m==="DELETE"&&p.startsWith(exact+"/")).length;
  const allow=()=>modal.getByRole("button",{name:"15 dk izin ver",exact:true});
  const deny=()=>modal.getByRole("button",{name:"15 dk reddet",exact:true});
  const ok=()=>modal.getByRole("button",{name:"Onayla",exact:true});
  const refresh=()=>modal.getByRole("button",{name:"Kataloğu yenile",exact:true});
  const close=async()=>{await modal.getByRole("button",{name:"Kapat",exact:true}).click();await modal.waitFor({state:"detached"});};
  async function openTool(){
    await opening().click();await modal.waitFor();
    await modal.locator("#mcp-direct-server").locator("option",{hasText:"Sentetik MCP"}).waitFor({state:"attached"});
    await modal.locator("#mcp-direct-server").selectOption(serverId);
    await modal.locator("#mcp-direct-tool").locator("option",{hasText:"read_fixture"}).waitFor({state:"attached"});
    await modal.locator("#mcp-direct-tool").selectOption("read_fixture");
  }
  await connect(owner);
  assert.equal(await page.locator("#session").inputValue(),ownSession.sessionId);
  await openTool();await allow().waitFor();
  assert.equal(await allow().isEnabled(),true);
  assert.equal(postCount(),0);
  assert.equal(await modal.getByText("AI: Benim AI fixture",{exact:false}).count(),1);
  const unsafeLabel=modal.locator("#mcp-direct-tool").locator("option",{hasText:"unsafe\\u{202e}tool"});
  assert.equal(await unsafeLabel.count(),1);
  await modal.locator("#mcp-direct-tool").selectOption("unsafe\u202etool");
  await modal.getByText(/güvenli biçimde seçilemiyor/).waitFor();
  assert.equal(await allow().count(),0);
  assert.equal(postCount(),0);
  await modal.locator("#mcp-direct-tool").selectOption("read_fixture");await allow().waitFor();
  if(output)await page.screenshot({path:join(output,"mcp-owner.png")});
  await page.setViewportSize({width:390,height:844});
  const narrow=await modal.evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth}));
  assert.ok(narrow.width<=390&&narrow.scroll<=narrow.client+1,"narrow dialog must fit");
  if(output)await page.screenshot({path:join(output,"mcp-narrow.png")});
  await page.setViewportSize({width:1280,height:900});
  await allow().click();await ok().waitFor();
  assert.equal(postCount(),0,"choice must not write before confirm");
  // Simulate the browser clock going backwards after the fixed expiry was
  // shown. The consent must not be stretched into a >15-minute decision.
  await page.evaluate(()=>{globalThis.__mcpFixtureNow=Date.now;Date.now=()=>globalThis.__mcpFixtureNow()-60_000;});
  await ok().click();await status.getByText(/işlem gönderilmedi/).waitFor();
  await page.evaluate(()=>{Date.now=globalThis.__mcpFixtureNow;delete globalThis.__mcpFixtureNow;});
  assert.equal(postCount(),0);
  await refresh().click();await allow().waitFor();
  await allow().click();await ok().waitFor();
  if(output)await page.screenshot({path:join(output,"mcp-confirm.png")});
  // Genuine MCP list-changed event, not a tool call; fresh read must stop
  // the old UI decision prior to any POST.
  writeFileSync(trigger,"change");
  let current;
  for(let i=0;i<40;i++){
    current=await req(owner,names);
    if(current.catalogRevision>first.catalogRevision)break;
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  assert.ok(current.catalogRevision>first.catalogRevision);
  assert.ok(current.toolNames.includes("new_fixture"));
  await ok().click();
  await status.getByText(/işlem gönderilmedi/).waitFor();
  assert.equal(postCount(),0);
  assert.equal(policy.listActionPermissionGrants(room.roomId,owner).length,0);
  console.log("PASS direct room modal, narrow viewport, ambiguous name read-only, explicit confirmation; true catalog change and clock rollback stop stale choice before write");

  await refresh().click();
  await modal.locator("#mcp-direct-tool").locator("option",{hasText:"read_fixture"}).waitFor({state:"attached"});
  await modal.locator("#mcp-direct-tool").selectOption("read_fixture");await allow().waitFor();
  await allow().click();dropWrite="POST";await ok().click();
  await status.getByText(/sonucu doğrulanamadı/).waitFor();
  assert.equal(postCount(),1);
  assert.equal(policy.listActionPermissionGrants(room.roomId,owner).length,1);
  // No automatic replay; operator intentionally reads exact current state.
  await refresh().click();await status.getByText(/Önceki işlem güncel kesin izin listesinde doğrulandı/).waitFor();
  assert.equal(postCount(),1);assert.equal(await allow().isDisabled(),true);
  const live=policy.listActionPermissionGrants(room.roomId,owner)[0];
  assert.equal(live.principalId,ownSession.sessionId);assert.equal(live.resourceId,serverId+":read_fixture");
  assert.equal(live.operation,"call");assert.equal(live.effect,"allow");
  assert.ok(Date.parse(live.expiresAt)-Date.now()<=900000);
  console.log("PASS lost POST retained as unknown without replay; explicit readback finds exact 15-minute session/tool allow");

  await deny().click();await ok().click();await status.getByText("İzin kaydı güncel listeden doğrulandı.",{exact:true}).waitFor();
  assert.equal(postCount(),2);
  const grants=policy.listActionPermissionGrants(room.roomId,owner);
  assert.equal(grants.length,2);assert.deepEqual(grants.map(g=>g.effect).sort(),["allow","deny"]);
  // Explicit exact grant revocation, then dropped response on the other.
  const allowRow=modal.locator(`[data-grant-id="${live.grantId}"]`);
  await allowRow.getByRole("button",{name:"İzni geri al",exact:true}).click();await ok().click();
  await status.getByText("Geri alma güncel listeden doğrulandı.",{exact:true}).waitFor();
  assert.equal(deleteCount(),1);
  const denied=grants.find(g=>g.effect==="deny");
  const denyRow=modal.locator(`[data-grant-id="${denied.grantId}"]`);
  await denyRow.getByRole("button",{name:"İzni geri al",exact:true}).click();dropWrite="DELETE";await ok().click();
  await status.getByText(/sonucu doğrulanamadı/).waitFor();assert.equal(deleteCount(),2);
  await refresh().click();await status.getByText(/Önceki işlem güncel kesin izin listesinde doğrulandı/).waitFor();
  assert.equal(deleteCount(),2);
  assert.ok(policy.listActionPermissionGrants(room.roomId,owner).every(g=>g.revokedAt!==null));
  console.log("PASS explicit deny, exact revocations, dropped delete response only GET readback; all grants now revoked");

  // A programmatic scope change simulates a stale modal, not a normal UI
  // interaction (native modal makes the dashboard inert).
  await allow().click();await page.evaluate(id=>{document.querySelector("#session").value=id;},foreignSession.sessionId);
  await ok().click();
  await status.getByText(/kapsamı değişti/).waitFor();assert.equal(postCount(),2);await close();
  await page.locator("#settings").click();
  assert.equal(await page.locator("#session").inputValue(),foreignSession.sessionId);
  await page.locator("#rooms-page").click();
  await openTool();
  await modal.getByText(/önce kendi AI oturumunuzu seçin/).waitFor();
  assert.equal(await allow().count(),0);
  await close();
  console.log("PASS stale session scope cannot write and owner's selected foreign session only sees catalog");

  await page.locator("#settings").click();await connect(viewer);
  await openTool();await modal.getByText(/Salt okunur katalog/).waitFor();
  assert.equal(await allow().count(),0);assert.equal(await deny().count(),0);
  if(output)await page.screenshot({path:join(output,"mcp-viewer.png")});
  await close();
  await Promise.all(responses);assert.deepEqual(errors,[]);
  assert.equal(postCount(),2);assert.equal(deleteCount(),2);
  assert.ok(!requests.some(([method,path])=>method==="POST"&&(/\/call$|\/mcp\/servers$|\/acp\/sessions$/.test(path))));
  assert.ok(!requests.some(([,path])=>path===roomBase+"/mcp/servers" || path===roomBase+"/mcp/servers/"+serverId+"/tools"));
  assert.equal(existsSync(called),false);
  console.log("PASS viewer read-only, no raw catalog route, no tool execution/start/register request, no external browser network");
}finally{
  await browser?.close();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
