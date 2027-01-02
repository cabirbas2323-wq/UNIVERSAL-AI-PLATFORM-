/** Real first-use templates through the dashboard. Local disposable data, no AI. */
import assert from 'node:assert/strict';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const modulePath=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if (!modulePath || !executablePath || !isAbsolute(modulePath) || !isAbsolute(executablePath) || process.env.UAP_RTC_LOOPBACK !== '1') throw Error('Trusted browser paths and explicit loopback fixture required');
const output=process.env.UAP_FIRST_TEMPLATE_OUTPUT;
if(output&&!isAbsolute(output))throw Error('Optional output directory must be absolute');
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV='test';process.env.UAP_STORAGE='memory';delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import('../dist/server.js');
const {WorkspaceRole}=await import('../dist/platform/models.js');
const server=app.listen(0,'127.0.0.1');
await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
const origin='http://127.0.0.1:'+server.address().port;
const actor='first_template_fixture_owner', viewer='first_template_fixture_viewer', uncertain='first_template_fixture_uncertain';
let browser,loseWorkspaceResponse=false;
const writes=[],errors=[];
try {
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=='1',executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
  await context.route('**/*',async route=>{
    const req=route.request();
    if(!req.url().startsWith(origin+'/')){errors.push('external request');return route.abort();}
    const path=new URL(req.url()).pathname;
    if(!['GET','HEAD'].includes(req.method()))writes.push([req.method(),path]);
    if(loseWorkspaceResponse && req.method()==='POST' && path==='/api/workspaces'){
      loseWorkspaceResponse=false;
      const response=await route.fetch();assert.equal(response.status(),201);await response.dispose();
      return route.abort('failed');
    }
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/');
  const screen=page.locator('#screen');
  async function connect(id){
    await page.locator('#settings').click();
    if(await page.locator('#disconnect').isEnabled())await page.locator('#disconnect').click();
    await page.locator('#actor').fill(id);await page.locator('#connect').click();
    await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Çalışma alanları yüklendi'));
    await page.locator('#rooms-page').click();
  }
  const shelf=screen.getByRole('button',{name:'Araştırma',exact:true});
  const create=page.locator('dialog.room-create'),template=page.locator('dialog.room-template-create');
  await page.locator('#rooms-page').click();assert.equal(await shelf.isDisabled(),true);
  assert.equal(await shelf.isEnabled(),false);
  await connect(actor);
  for(const width of [320,390,1280]){
    await page.setViewportSize({width,height:844});
    const shape=await page.locator('#screen').evaluate(el=>({viewport:innerWidth,document:document.documentElement.scrollWidth,
      shelf:el.querySelector('.shelf').getBoundingClientRect().width,button:el.querySelector('.shelf button[aria-describedby]')?.getBoundingClientRect().width}));
    assert.ok(shape.document<=shape.viewport+1&&shape.shelf<=shape.viewport&&shape.button>0,'template categories fit '+width+': '+JSON.stringify(shape));
    if(output)await page.screenshot({path:join(output,'ready-room-categories-'+width+'.png')});
  }
  assert.equal(await shelf.getAttribute('aria-describedby'),'room-template-summary-research');
  assert.match(await page.locator('#room-template-summary-research').textContent(),/Kaynak toplama, doğrulama ve sentez/);
  assert.equal(await page.locator('#workspace').inputValue(),'');
  await shelf.click();await create.waitFor();
  assert.match(await create.textContent(),/Sonraki adımda şablonun alt odalarını ayrıca seçip onaylayacaksınız/);
  await page.keyboard.press('Escape');await create.waitFor({state:'detached'});assert.equal(writes.length,0);
  await shelf.click();await create.locator('input').fill('Araştırma projesi');
  await create.getByRole('button',{name:'Çalışma odası oluştur ve devam et'}).click();
  await template.locator('input[type=checkbox]').first().waitFor();
  const ws=await page.locator('#workspace').inputValue();assert.ok(ws);
  assert.equal(store.listWorkspacesForUser(actor).find(w=>w.workspaceId===ws).name,'Araştırma projesi');
  assert.deepEqual(writes,[['POST','/api/workspaces']]);
  assert.equal(store.listRooms(ws,actor).length,0);
  await page.keyboard.press('Escape');await template.waitFor({state:'detached'});
  assert.equal(writes.length,1);assert.equal(store.listRooms(ws,actor).length,0);
  console.log('PASS disconnected shelf disabled, guided parent cancel is write-free, explicit workspace creation opens preview only; cancelling template creates no rooms');
  await shelf.click();await template.locator('input[type=checkbox]').first().waitFor();
  const checks=template.locator('input[type=checkbox]');assert.equal(await checks.count(),2);
  const previewText=await template.innerText();
  assert.match(previewText,/Kaynak toplama, kaynak doğrulama ve kanıt sentezini ayrı odalarda düzenler/);
  assert.match(previewText,/Gerekli kaynak türleri \(bu seçimde bağlı değil\): Araştırma sorusu \(research-question\)/);
  assert.match(previewText,/kaynakların varlığını denetlemez/);
  assert.match(previewText,/Önerilen rol: Araştırmacı/);
  assert.match(previewText,/Yetenek önerileri \(erişim sağlamaz\): Web’de arama \(web.search\)/);
  assert.match(previewText,/Kaynak araştırması/);
  await checks.last().uncheck();
  for(const width of [320,390,1280]){
    await page.setViewportSize({width,height:844});
    const shape=await template.evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,
      viewport:innerWidth,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,document:document.documentElement.scrollWidth};});
    assert.ok(shape.left>=-1&&shape.right<=width+1&&shape.top>=-1&&shape.bottom<=844+1&&
      shape.scrollWidth<=shape.clientWidth+1&&shape.document<=width+1,'template dialog fits '+width+': '+JSON.stringify(shape));
  }
  await page.setViewportSize({width:390,height:844});
  await template.getByRole('button',{name:'Seçilen odaları oluştur'}).click();await template.waitFor({state:'detached'});
  const rooms=store.listRooms(ws,actor);assert.equal(rooms.length,1);
  assert.equal(store.listRoomSessions(rooms[0].roomId,actor).length,0);
  assert.deepEqual(writes,[['POST','/api/workspaces'],['POST',`/api/workspaces/${ws}/room-templates/research%401/instantiate`]]);
  console.log('PASS explicit selected template subset in existing workspace; no automatic agent or further write');
  await page.setViewportSize({width:1280,height:900});
  store.addWorkspaceMember(ws,actor,viewer,WorkspaceRole.VIEWER);
  await connect(viewer);assert.equal(await page.locator('#workspace').inputValue(),ws);assert.equal(await shelf.isDisabled(),true);
  assert.equal(writes.length,2);
  await connect(uncertain);assert.equal(await page.locator('#workspace').inputValue(),'');
  await shelf.click();await create.locator('input').fill('Lost response project');loseWorkspaceResponse=true;
  await create.getByRole('button',{name:'Çalışma odası oluştur ve devam et'}).click();
  await create.getByRole('status').getByText(/doğrulanamadı/).waitFor();
  assert.equal(await template.count(),0);assert.equal(await create.locator('button[type=submit]').isDisabled(),true);
  assert.equal(writes.length,3);assert.equal(store.listWorkspacesForUser(uncertain).length,1);
  const unknownWs=store.listWorkspacesForUser(uncertain)[0].workspaceId;assert.equal(store.listRooms(unknownWs,uncertain).length,0);
  await create.getByRole('button',{name:'Kapat'}).click();await create.waitFor({state:'detached'});
  await page.getByRole('button',{name:'Yenile',exact:true}).click();
  await page.waitForFunction(id=>document.querySelector('#workspace').value===id,unknownWs);
  assert.equal(writes.length,3);assert.deepEqual(errors,[]);
  console.log('PASS viewer remains denied, lost parent response stops before template and never replays; explicit refresh recovers committed empty workspace');
} finally {
  if(browser)await browser.close();await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
