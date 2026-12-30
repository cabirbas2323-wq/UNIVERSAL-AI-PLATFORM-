/** Real Chromium + local HTTP fixture for the dashboard AI configuration move.
 * Uses disposable memory records only; no provider/account or external requests. */
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH,output=process.env.UAP_MOVE_OUTPUT;
if(output&&!isAbsolute(output))throw Error("Output must be absolute");
if(output)mkdirSync(output,{recursive:true});
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=="1")throw Error("Trusted browser paths and isolated loopback fixture required.");
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV="test";process.env.UAP_STORAGE="memory";delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,policy,acpManager,mcpManager}=await import("../dist/server.js");
const {WorkspaceRole,RoomRole}=await import("../dist/platform/models.js");
const actor="user_owner",workspaceOwner="move_browser_workspace_owner";
const workspace=store.createWorkspace("Move fixture",workspaceOwner);
const sourceRoom=store.createRoom(workspace.workspaceId,workspaceOwner,"Source room");
const targetRoom=store.createRoom(workspace.workspaceId,workspaceOwner,"Target room");
const outsiderRoom=store.createRoom(store.createWorkspace("Foreign fixture",workspaceOwner).workspaceId,workspaceOwner,"Foreign room");
store.addWorkspaceMember(workspace.workspaceId,workspaceOwner,actor,WorkspaceRole.EDITOR);
store.addRoomMember(sourceRoom.roomId,workspaceOwner,actor,RoomRole.EDITOR);
store.addRoomMember(targetRoom.roomId,workspaceOwner,actor,RoomRole.EDITOR);
const makeSession=(label)=>store.createAgentSession(sourceRoom.roomId,actor,"codex",label);
const ownedSource=store.createRoom(workspace.workspaceId,actor,"Owned source room");
const ownedTarget=store.createRoom(workspace.workspaceId,actor,"Owned target room");
const server=app.listen(0,"127.0.0.1");await new Promise((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject)});
const origin=`http://127.0.0.1:${server.address().port}`;let browser,mode="normal",posts=0,spoofId="",readbackRoom="";const errors=[],grantReads=[];
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM==="1",executablePath});
 const context=await browser.newContext({viewport:{width:1280,height:850},serviceWorkers:"block"});
 await context.route("**/*",async route=>{
  const request=route.request(),url=new URL(request.url());
  if(!url.href.startsWith(origin+"/")){errors.push("external request");return route.abort()}
  if(request.method()==="GET" && url.pathname.endsWith("/grants"))grantReads.push(url.pathname);
  if(request.method()==="POST"&&url.pathname.endsWith("/move")){
   posts++;
   if(mode==="unknown"){mode="normal";const committed=await route.fetch();await committed.dispose();return route.fulfill({status:502,contentType:"application/json",body:JSON.stringify({error:"fixture response unavailable"})});}
   const response=await route.fetch();
   if(mode==="malformed") {mode="normal";await response.dispose();return route.fulfill({status:201,contentType:"application/json",body:JSON.stringify({session:{sessionId:"malformed-fixture"},unexpected:"private marker"})})}
   if(mode==="spoof"){mode="normal";const value=await response.json();value.session.sessionId=spoofId;return route.fulfill({status:response.status(),contentType:"application/json",body:JSON.stringify(value)})}
   if(mode==="readback"){mode="block-readback";}
   if(mode==="wrong") {mode="normal";const value=await response.json();value.session.roomId=outsiderRoom.roomId;return route.fulfill({status:response.status(),contentType:"application/json",body:JSON.stringify(value)})}
   return route.fulfill({response});
  }
  if(mode==="duplicate-room" && request.method()==="GET" && url.pathname===`/api/workspaces/${workspace.workspaceId}/rooms`){
    mode="normal";const response=await route.fetch();const value=await response.json();
    const duplicate=value.rooms.find(r=>r.roomId===targetRoom.roomId);
    value.rooms.unshift({...duplicate,workspaceId:outsiderRoom.workspaceId});
    return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(value)});
  }
  if(mode==="block-readback" && request.method()==="GET" && url.pathname===`/api/rooms/${readbackRoom}/sessions`){
    mode="normal";return route.fulfill({status:502,contentType:"application/json",body:'{"error":"unverified readback"}'});
  }
  return route.continue();
 });
 const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));page.on("dialog",dialog=>dialog.accept());
 await page.goto(origin+"/");await page.locator("#settings").click();
 await page.locator("#connect").click();
 await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Çalışma alanları yüklendi"));
 const selectSource=async (id,room=sourceRoom)=>{await page.locator("#settings").click();await page.locator("#workspace").selectOption(workspace.workspaceId);await page.waitForFunction(id=>[...document.querySelector("#room").options].some(option=>option.value===id),room.roomId);await page.locator("#room").selectOption(room.roomId);await page.waitForFunction(id=>[...document.querySelector("#session").options].some(option=>option.value===id),id);await page.locator("#session").selectOption(id);};
 const openMove=async (id,room=sourceRoom)=>{await selectSource(id,room);await page.locator("#rooms-page").click();await page.getByRole("button",{name:room.name+" yönetimi",exact:true}).click();await page.locator("summary[aria-label=\"Oda işlemleri\"]").click();await page.getByRole("button",{name:"AI yapılandırmasını taşı"}).click();await page.locator("#admin-target").waitFor();};
 const confirmMove=async (target=targetRoom)=>{await page.locator("#admin-target").selectOption(target.roomId);await page.getByRole("button",{name:"Taşı"}).click();};
 const cancelSource=makeSession("Cancel configuration");let before=posts;await openMove(cancelSource.sessionId);
 await page.keyboard.press("Escape");await page.locator("dialog.admin").waitFor({state:"detached"});
 assert.equal(posts,before);assert.equal(store.getAgentSession(cancelSource.sessionId,actor).status,"created");
 assert.equal(await page.locator('summary[aria-label="Oda işlemleri"]').evaluate(el=>document.activeElement===el || el.parentElement.contains(document.activeElement)),true);
 console.log("PASS cancel/Escape writes nothing and returns focus to room opener");
 const normal=makeSession("Verified configuration");
 policy.grantActionPermission({roomId:sourceRoom.roomId,actorUserId:workspaceOwner,principalType:"session",principalId:normal.sessionId,resourceType:"fixture",resourceId:"sample",operation:"read"});
 const sourceGrantCount=policy.listActionPermissionGrants(sourceRoom.roomId,workspaceOwner).length;
 await openMove(normal.sessionId);assert.equal(await page.locator("#admin-target").evaluate(el=>document.activeElement===el),true);
 assert.equal(await page.locator("#admin-target").inputValue(),"");assert.equal(await page.getByRole("button",{name:"Taşı"}).isDisabled(),true);
 if(output)await page.screenshot({path:join(output,"move-desktop.png")});
 await page.setViewportSize({width:320,height:700});const bounds=await page.locator("dialog.admin").evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth}));assert.ok(bounds.width<=320&&bounds.scroll<=bounds.client+1);
 if(output)await page.screenshot({path:join(output,"move-320.png")});
 await page.setViewportSize({width:1280,height:850});await confirmMove();await page.locator("dialog.admin").waitFor({state:"detached"});
 const stopped=store.getAgentSession(normal.sessionId,actor),targetSessions=store.listRoomSessions(targetRoom.roomId,actor),moved=targetSessions.find(item=>item.label==="Verified configuration");
 assert.equal(stopped.status,"stopped");assert.ok(moved);assert.notEqual(moved.sessionId,normal.sessionId);assert.equal(moved.roomId,targetRoom.roomId);assert.equal(moved.ownerUserId,actor);assert.equal(moved.provider,normal.provider);assert.equal(moved.label,normal.label);assert.equal(moved.status,"created");assert.equal(moved.messagingEnabled,false);
 assert.equal(policy.listActionPermissionGrants(sourceRoom.roomId,workspaceOwner).length,sourceGrantCount);assert.equal(policy.listActionPermissionGrants(targetRoom.roomId,workspaceOwner).some(g=>g.principalId===moved.sessionId),false);
 console.log("PASS normal move persists stopped source and fresh target identity with exact owner/provider/label/status, consent off, no grant transfer");
 const wrong=makeSession("Wrong response");before=posts;await openMove(wrong.sessionId);mode="wrong";await confirmMove();await page.locator(".admin .notice").filter({hasText:/yeniden gönderim yapılmayacak/i}).waitFor({timeout:5000});
 assert.equal(posts,before+1);assert.equal(await page.getByRole("button",{name:"Taşı"}).isDisabled(),true);assert.equal(store.getAgentSession(wrong.sessionId,actor).status,"stopped");await page.getByRole("button",{name:"Kapat"}).click();
 console.log("PASS wrong POST response is not success and cannot be replayed");
 const malformed=makeSession("Malformed response");before=posts;await openMove(malformed.sessionId);mode="malformed";await confirmMove();await page.locator(".admin .notice").filter({hasText:/yeniden gönderim yapılmayacak/i}).waitFor({timeout:5000});
 assert.equal(posts,before+1);assert.equal(await page.getByRole("button",{name:"Taşı"}).isDisabled(),true);assert.equal(store.getAgentSession(malformed.sessionId,actor).status,"stopped");assert.ok(!(await page.locator("dialog.admin").textContent()).includes("private marker"));await page.getByRole("button",{name:"Kapat"}).click();
 console.log("PASS malformed POST response is generic and cannot be replayed");
 const unknown=makeSession("Unknown response");before=posts;await openMove(unknown.sessionId);mode="unknown";await confirmMove();await page.locator(".admin .notice").filter({hasText:/yeniden gönderim yapılmayacak/i}).waitFor({timeout:5000});
 assert.equal(posts,before+1);assert.equal(await page.getByRole("button",{name:"Taşı"}).isDisabled(),true);assert.equal(store.getAgentSession(unknown.sessionId,actor).status,"stopped");await page.getByRole("button",{name:"Kapat"}).click();
 console.log("PASS committed write with lost response is unknown, frozen, and never replayed");
 const spoof=makeSession("Existing target impersonation");spoofId=store.createAgentSession(targetRoom.roomId,actor,"codex",spoof.label).sessionId;
 before=posts;await openMove(spoof.sessionId);mode="spoof";await confirmMove();await page.locator(".admin .notice").filter({hasText:/yeniden gönderim yapılmayacak/i}).waitFor({timeout:5000});
 assert.equal(posts,before+1);assert.equal(await page.getByRole("button",{name:"Taşı"}).isDisabled(),true);await page.getByRole("button",{name:"Kapat"}).click();
 console.log("PASS a preexisting matching target identity cannot impersonate the new configuration");
 const corruptRead=makeSession("Lost readback");before=posts;await openMove(corruptRead.sessionId);readbackRoom=targetRoom.roomId;mode="readback";await confirmMove();await page.locator(".admin .notice").filter({hasText:/yeniden gönderim yapılmayacak/i}).waitFor({timeout:5000});
 assert.equal(posts,before+1);assert.equal(store.getAgentSession(corruptRead.sessionId,actor).status,"stopped");assert.equal(await page.getByRole("button",{name:"Taşı"}).isDisabled(),true);await page.getByRole("button",{name:"Kapat"}).click();
 console.log("PASS correct mutation response with failed independent target readback is unknown, no replay");
 const own=store.createAgentSession(ownedSource.roomId,actor,"codex","Both rooms owned");
 policy.grantActionPermission({roomId:ownedSource.roomId,actorUserId:actor,principalType:"session",principalId:own.sessionId,resourceType:"fixture",resourceId:"sample",operation:"read"});
 const grantBefore=policy.listActionPermissionGrants(ownedSource.roomId,actor);
 await openMove(own.sessionId,ownedSource);grantReads.length=0;await confirmMove(ownedTarget);await page.locator("dialog.admin").waitFor({state:"detached"});
 assert.equal(store.getAgentSession(own.sessionId,actor).status,"stopped");
 const ownMoved=store.listRoomSessions(ownedTarget.roomId,actor).find(r=>r.label===own.label);assert.ok(ownMoved);
 assert.deepEqual(policy.listActionPermissionGrants(ownedSource.roomId,actor),grantBefore);
 assert.equal(policy.listActionPermissionGrants(ownedTarget.roomId,actor).some(g=>g.principalId===ownMoved.sessionId),false);
 for(const room of [ownedSource,ownedTarget])assert.ok(grantReads.filter(p=>p===`/api/rooms/${room.roomId}/grants`).length>=2);
 console.log("PASS owner-only grant readbacks confirm no transfer while source grant remains unchanged");
 const duplicate=makeSession("Duplicate scope");before=posts;await openMove(duplicate.sessionId);mode="duplicate-room";await confirmMove();await page.locator(".admin .notice").filter({hasText:/yeniden gönderim yapılmayacak/i}).waitFor({timeout:5000});
 assert.equal(posts,before);assert.equal(store.getAgentSession(duplicate.sessionId,actor).status,"created");await page.getByRole("button",{name:"Kapat"}).click();
 console.log("PASS conflicting duplicate room scope is rejected before any move POST");
 const stale=makeSession("Stale access");await openMove(stale.sessionId);store.removeRoomMember(targetRoom.roomId,workspaceOwner,actor);
 // Keep the dialog's submitted destination fixed while the authoritative room listing loses target access.
 before=posts;await confirmMove();await page.locator(".admin .notice").filter({hasText:/yeniden gönderim yapılmayacak/i}).waitFor({timeout:5000});
 assert.equal(posts,before);assert.equal(store.getAgentSession(stale.sessionId,actor).status,"created");await page.getByRole("button",{name:"Kapat"}).click();
 console.log("PASS stale destination access is caught before POST; source remains created");
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
