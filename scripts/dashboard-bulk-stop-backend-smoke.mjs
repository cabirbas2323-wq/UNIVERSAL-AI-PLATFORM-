/** Root independent actual browser -> compiled room bulk-stop HTTP -> real fake ACP stdio.
 * Explicit disposable test only, no provider accounts, external navigation, or OS sandbox claim. */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {once} from 'node:events';
const mod=process.env.PLAYWRIGHT_MODULE,exe=process.env.CHROMIUM_EXECUTABLE_PATH,out=process.env.UAP_BULK_REAL_OUTPUT;
if(process.env.UAP_RTC_LOOPBACK!=='1'||!mod||!exe||!isAbsolute(mod)||!isAbsolute(exe)||(out&&!isAbsolute(out)))throw Error('Explicit isolated local fixture and trusted paths required');
const {chromium}=await import(pathToFileURL(mod).href);
const tmp=mkdtempSync(join(tmpdir(),'uap-bulk-real-'));
const fixture=fileURLToPath(new URL('../src/tests/fixtures/fake-acp-agent.mjs',import.meta.url));
process.env.NODE_ENV='test';process.env.UAP_STORAGE='memory';delete process.env.UAP_LOCAL_AUTH_JSON;
process.env.UAP_WORKSPACE_ROOT=join(tmp,'workspaces');mkdirSync(process.env.UAP_WORKSPACE_ROOT);
const {app,store,acpManager,mcpManager}=await import('../dist/server.js');
const {RoomRole,WorkspaceRole}=await import('../dist/platform/models.js');
// Trusted in-process test resolver, never exposed to request fields or production config.
const original=acpManager.profileForProvider;let providerRequests=0;
acpManager.profileForProvider=function(provider){assert.equal(provider,'gemini');providerRequests++;return {providerId:'gemini',executable:process.execPath,args:[fixture,'--load-session'],installHint:'synthetic fixture'}};
const owner='bulk_fixture_owner',member='bulk_fixture_member',outside='bulk_fixture_outside';
const ws=store.createWorkspace('Synthetic bulk workspace',owner),room=store.createRoom(ws.workspaceId,owner,'Synthetic bulk room'),other=store.createRoom(ws.workspaceId,owner,'Other isolated room');
store.addWorkspaceMember(ws.workspaceId,owner,member,WorkspaceRole.EDITOR);store.addRoomMember(room.roomId,owner,member,RoomRole.EDITOR);
let browser,server;const events=[],errors=[];let lose=false;
const start=async(actor,where,label)=>{const result=await acpManager.startSession({roomId:where.roomId,actorUserId:actor,provider:'gemini',label});assert.ok(Number.isInteger(result.processId)&&result.processId>0);return {...result.session,fixtureProcessId:result.processId};};
const state=id=>store.getSessionInternal(id)?.status;
try{
 const selectedLive=await start(owner,room,'Synthetic selected live');
 const prior=await start(owner,room,'Synthetic prior stopped');await acpManager.stopSession(prior.sessionId,owner);assert.equal(acpManager.canResume(store.getSessionInternal(prior.sessionId),owner),true);
 const sibling=await start(owner,room,'Synthetic unselected sibling');
 const foreign=await start(owner,other,'Synthetic foreign room');
 const privateMember=await start(member,room,'SYNTHETIC_PRIVATE_MEMBER_LABEL');
 const loseTarget=await start(owner,room,'Synthetic response loss');
 const before=providerRequests;
 assert.equal(acpManager.managedSessionIds(owner).length,4);
 server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;const bulkPath='/api/rooms/'+room.roomId+'/acp/stop-selected';
 browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=='1',executablePath:exe});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
 await context.route('**/*',async route=>{
  const q=route.request();if(!q.url().startsWith(origin+'/')){errors.push('external');return route.abort();}
  if(q.method()==='POST'&&new URL(q.url()).pathname===bulkPath){
   const body=q.postDataJSON();const response=await route.fetch();const result=await response.json();events.push({body,status:response.status(),result});
   if(lose){lose=false;await response.dispose();return route.abort('failed')}
   return route.fulfill({response});
  }
  return route.continue();
 });
 const page=await context.newPage();page.on('pageerror',()=>errors.push('page error'));
 async function connect(actor){
  await page.goto(origin+'/#settings');await page.locator('#settings').click();
  if(await page.locator('#disconnect').isEnabled())await page.locator('#disconnect').click();
  await page.locator('#actor').fill(actor);await page.locator('#connect').click();
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Çalışma alanları yüklendi'));
  await page.locator('#rooms-page').click();
  if(await page.locator('#workspace').inputValue()!==ws.workspaceId)await page.locator('#screen').getByRole('button',{name:/Synthetic bulk workspace/}).click();
  await page.locator('#screen').getByRole('button',{name:/Synthetic bulk room/}).first().click();
  await page.getByRole('main',{name:'Oda yönetimi'}).waitFor();
  await page.waitForFunction(id=>document.querySelector('#room').value===id,room.roomId);
 }
 const dialog=page.locator('dialog.room-bulk-stop');
 const opener=page.locator('button.room-bulk-stop-open');
 const choice=text=>dialog.locator('label.bulk-stop-choice').filter({hasText:text}).locator('input');
 const confirm=dialog.locator('#room-bulk-stop-confirm'),submit=dialog.getByRole('button',{name:'Seçilenleri kalıcı durdur',exact:true});
 async function open(){await opener.click();await dialog.waitFor();await dialog.locator('label.bulk-stop-choice').first().waitFor();}
 async function notice(text){await page.waitForFunction(expected=>document.querySelector('dialog.room-bulk-stop [role=status]')?.textContent.includes(expected),text,{timeout:25000});}
 const hide=async()=>{await dialog.getByRole('button',{name:'Kapat',exact:true}).click();await dialog.waitFor({state:'detached'});};
 await connect(owner);await open();
 assert.equal(await dialog.locator('label.bulk-stop-choice input:checked').count(),0);assert.ok(await submit.isDisabled());
 assert.ok(!(await dialog.textContent()).includes('SYNTHETIC_PRIVATE_MEMBER_LABEL'));assert.ok(!(await dialog.textContent()).includes('Synthetic foreign room'));
 await choice('Synthetic selected live').check();await confirm.check();assert.ok(!await submit.isDisabled());
 await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.equal(events.length,0);
 await open();await choice('Synthetic selected live').check();await choice('Synthetic prior stopped').check();await confirm.check();
 if(out)await page.screenshot({path:join(out,'bulk-selection.png')});await submit.click();await notice('kalıcı durdurması güncel durumda doğrulandı');
 assert.equal(events.length,1);assert.deepEqual(new Set(events[0].body.sessionIds),new Set([selectedLive.sessionId,prior.sessionId]));
 assert.deepEqual(Object.keys(events[0].body).sort(),['confirm','permission','sessionIds']);assert.equal(events[0].body.confirm,true);assert.equal(events[0].body.permission,'stop-selected-sessions');assert.equal(events[0].status,200);
 const outcomes=new Map(events[0].result.results.map(x=>[x.sessionId,x.outcome]));assert.equal(outcomes.get(selectedLive.sessionId),'stopped');assert.equal(outcomes.get(prior.sessionId),'already_stopped');
 assert.equal(state(selectedLive.sessionId),'stopped');assert.equal(state(prior.sessionId),'stopped');assert.equal(acpManager.canResume(store.getSessionInternal(selectedLive.sessionId),owner),false);assert.equal(acpManager.canResume(store.getSessionInternal(prior.sessionId),owner),false);
 assert.ok(!acpManager.managedSessionIds(owner).includes(selectedLive.sessionId));assert.throws(()=>process.kill(selectedLive.fixtureProcessId,0),{code:'ESRCH'});assert.doesNotThrow(()=>process.kill(sibling.fixtureProcessId,0));assert.equal(state(sibling.sessionId),'ready');assert.equal(state(foreign.sessionId),'ready');assert.equal(state(privateMember.sessionId),'ready');assert.equal(providerRequests,before);
 if(out)await page.screenshot({path:join(out,'bulk-verified.png')});await hide();
 await open();await choice('Synthetic response loss').check();await confirm.check();lose=true;await submit.click();await notice('doğrulanamadı');
 assert.equal(state(loseTarget.sessionId),'stopped');assert.throws(()=>process.kill(loseTarget.fixtureProcessId,0),{code:'ESRCH'});assert.equal(events.length,2);assert.equal(events[1].status,200);assert.equal(acpManager.canResume(store.getSessionInternal(loseTarget.sessionId),owner),false);assert.ok(await submit.isDisabled());
 if(out)await page.screenshot({path:join(out,'bulk-unknown.png')});await hide();assert.equal(events.length,2);
 assert.equal(providerRequests,before);assert.equal(state(sibling.sessionId),'ready');assert.equal(state(foreign.sessionId),'ready');assert.equal(state(privateMember.sessionId),'ready');
 assert.deepEqual(errors,[]);await context.close();
 console.log('PASS real browser->compiled bulk endpoint->real fake ACP: permanent live stop, previously stopped resume revoked, exact IDs, unselected and foreign unaffected, lost committed reply no replay, no new provider or external request.');
}finally{
 await browser?.close();await acpManager.stopAll();await mcpManager.stopAll?.();acpManager.profileForProvider=original;
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
 rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
