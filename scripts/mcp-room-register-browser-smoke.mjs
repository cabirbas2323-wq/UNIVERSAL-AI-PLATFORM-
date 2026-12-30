/** Actual owner UI + real local mock MCP stdio processes. No external services. */
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const modulePath=process.env.PLAYWRIGHT_MODULE,executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!modulePath||!executablePath||!isAbsolute(modulePath)||!isAbsolute(executablePath)||process.env.UAP_RTC_LOOPBACK!=='1')throw Error('Trusted browser paths and explicit loopback fixture required');
const output=process.env.UAP_MCP_REGISTER_OUTPUT;if(output&&!isAbsolute(output))throw Error('Isolated absolute screenshot output required');
const {chromium}=await import(pathToFileURL(modulePath).href);
const temp=mkdtempSync(join(tmpdir(),'uap-mcp-register-'));
process.env.NODE_ENV='test';process.env.UAP_STORAGE='memory';process.env.UAP_WORKSPACE_ROOT=join(temp,'workspaces');delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,policy,acpManager,mcpManager}=await import('../dist/server.js');
const {WorkspaceRole,RoomRole}=await import('../dist/platform/models.js');
const server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
const origin='http://127.0.0.1:'+server.address().port, owner='mcp_register_owner', viewer='mcp_register_viewer', editor='mcp_register_editor';
const ws=store.createWorkspace('MCP register fixture',owner), room=store.createRoom(ws.workspaceId,owner,'MCP register room');
for(const [who,wRole,rRole] of [[viewer,WorkspaceRole.VIEWER,RoomRole.VIEWER],[editor,WorkspaceRole.EDITOR,RoomRole.EDITOR]]){
  store.addWorkspaceMember(ws.workspaceId,owner,who,wRole);store.addRoomMember(room.roomId,owner,who,rRole);
}
const base='/api/rooms/'+room.roomId+'/mcp/servers', fixture=fileURLToPath(new URL('../src/tests/fixtures/fake-mcp-server.mjs',import.meta.url));
let browser,dropMethod='';const writes=[],errors=[];
try {
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=='1',executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
  await context.route('**/*',async route=>{
    const r=route.request();if(!r.url().startsWith(origin+'/')){errors.push('unexpected network');return route.abort();}
    const p=new URL(r.url()).pathname,m=r.method();if(!['GET','HEAD'].includes(m))writes.push([m,p]);
    if(dropMethod===m && (p===base||p.startsWith(base+'/'))){dropMethod='';const response=await route.fetch();assert.equal(response.status(),m==='POST'?201:200);await response.dispose();return route.abort('failed');}
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/');
  async function connect(actor){await page.locator('#settings').click();if(await page.locator('#disconnect').isEnabled())await page.locator('#disconnect').click();await page.locator('#actor').fill(actor);await page.locator('#connect').click();await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Çalışma alanları yüklendi'));await page.locator('#rooms-page').click();await page.getByRole('button',{name:'MCP register room yönetimi'}).click();await page.getByRole('main',{name:'Oda yönetimi'}).waitFor();}
  const screen=page.locator('#screen'), menu=screen.getByRole('button',{name:'Yerel MCP ekle / kaldır',exact:true});
  const dlg=page.locator('dialog.mcp-room-register'),status=dlg.getByRole('status').first();
  const name=dlg.locator('#mcp-register-name'),cmd=dlg.locator('#mcp-register-command'),args=dlg.locator('#mcp-register-args'),consent=dlg.locator('#mcp-register-consent');
  const create=dlg.getByRole('button',{name:'Bağla ve başlat'}),remove=dlg.getByRole('button',{name:'Seçili sunucuyu durdur ve kaldır'}),refresh=dlg.getByRole('button',{name:'Kayıtları yenile'}),list=dlg.locator('#mcp-register-list');
  const open=async()=>{await menu.click();await status.getByText(/yerel kayıt/).waitFor();};
  const configure=async label=>{await name.fill(label);await cmd.fill(process.execPath);await args.fill(JSON.stringify([fixture]));await consent.check();};
  await connect(owner);await open();if(output)await page.screenshot({path:join(output,'mcp-register-empty.png')});await name.fill('Trial');await cmd.fill('node');await args.fill(JSON.stringify([fixture]));await consent.check();assert.equal(await create.isDisabled(),true);
  await cmd.fill(process.execPath);assert.equal(await consent.isChecked(),false);assert.equal(await create.isDisabled(),true);
  await consent.check();assert.equal(await create.isEnabled(),true);await dlg.getByRole('button',{name:'Kapat',exact:true}).click();await dlg.waitFor({state:'detached'});assert.equal(writes.length,0);
  await open();await configure('Fixture MCP');await page.setViewportSize({width:390,height:844});assert.equal(await dlg.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  await create.click();await status.getByText('MCP bağlantısı ve oda kaydı doğrulandı. Araç izni verilmedi.').waitFor();
  let registered=mcpManager.listServers(room.roomId,owner);assert.equal(registered.length,1);assert.equal(registered[0].state,'connected');assert.equal(await list.inputValue(),registered[0].serverId);const first=registered[0].serverId;
  assert.equal(await cmd.inputValue(),'');assert.equal(await args.inputValue(),'[]');assert.equal(policy.listActionPermissionGrants(room.roomId,owner).length,0);if(output)await page.screenshot({path:join(output,'mcp-register-connected-fixture.png')});
  assert.deepEqual(writes,[['POST',base]]);assert.doesNotMatch(await dlg.textContent(),/fake-mcp-server\.mjs|workingDirectory|serverInfo|protocolVersion/);
  console.log('PASS owner explicit trusted program consent; relative path rejected, close no write, actual MCP stdio ready/readback, no grant or raw args');
  await page.setViewportSize({width:1280,height:900});await configure('Fixture MCP');assert.equal(await create.isDisabled(),true);
  await name.fill('Lost response MCP');await consent.check();dropMethod='POST';await create.click();await status.getByText(/İşlem sonucu doğrulanamadı/).waitFor();assert.equal(await create.isDisabled(),true);
  assert.equal(mcpManager.listServers(room.roomId,owner).length,2);assert.equal(writes.length,2);
  await refresh.click();await status.getByText(/Önceki ekleme isteğine karşılık gelen yerel kayıt bulundu/).waitFor();
  registered=mcpManager.listServers(room.roomId,owner);const second=registered.find(row=>row.name==='Lost response MCP').serverId;
  assert.equal(await list.inputValue(),second);assert.equal(writes.length,2);
  console.log('PASS lost exact POST stays unknown, refresh finds recorded connection without replay/duplicate');
  await list.selectOption(first);page.once('dialog',d=>d.dismiss());await remove.click();assert.equal(writes.length,2);
  page.once('dialog',d=>d.accept());await remove.click();await status.getByText(/Seçili yerel MCP kaydı kaldırıldı/).waitFor();assert.equal(mcpManager.listServers(room.roomId,owner).length,1);assert.deepEqual(writes[2],['DELETE',base+'/'+first]);
  await list.selectOption(second);dropMethod='DELETE';page.once('dialog',d=>d.accept());await remove.click();await status.getByText(/İşlem sonucu doğrulanamadı/).waitFor();assert.equal(await remove.isDisabled(),true);
  await refresh.click();await status.getByText(/Seçili kayıt artık listede yok/).waitFor();assert.equal(mcpManager.listServers(room.roomId,owner).length,0);assert.equal(writes.length,4);
  await dlg.getByRole('button',{name:'Kapat',exact:true}).click();await dlg.waitFor({state:'detached'});
  for(const actor of [viewer,editor]){await connect(actor);assert.equal(await menu.isDisabled(),true);}
  assert.equal(writes.length,4);assert.equal(policy.listActionPermissionGrants(room.roomId,owner).length,0);assert.deepEqual(errors,[]);
  console.log('PASS explicit removal refusal/approval and uncertain DELETE readback; viewer/editor cannot start processes; no tool calls or external request');
}finally{if(browser)await browser.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
