/** First-use room flow through actual dashboard and disposable local API. */
import assert from 'node:assert/strict';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const modulePath=process.env.PLAYWRIGHT_MODULE, executablePath=process.env.CHROMIUM_EXECUTABLE_PATH;
if (!modulePath || !executablePath || !isAbsolute(modulePath) || !isAbsolute(executablePath) || process.env.UAP_RTC_LOOPBACK !== '1') throw Error('Trusted browser paths and explicit loopback fixture required');
const {chromium}=await import(pathToFileURL(modulePath).href);
process.env.NODE_ENV='test'; process.env.UAP_STORAGE='memory'; delete process.env.UAP_LOCAL_AUTH_JSON;
const {app,store,acpManager,mcpManager}=await import('../dist/server.js');
const server=app.listen(0,'127.0.0.1');
await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
const origin='http://127.0.0.1:'+server.address().port;
const actor='first_room_fixture_owner';
let browser;
const writes=[],errors=[];
try {
  browser=await chromium.launch({headless:true,chromiumSandbox:process.env.UAP_ISOLATED_CHROMIUM!=='1',executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
  await context.route('**/*',route=>{
    const req=route.request();
    if(!req.url().startsWith(origin+'/')){errors.push('external request');return route.abort();}
    if(!['GET','HEAD'].includes(req.method()))writes.push([req.method(),new URL(req.url()).pathname]);
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/');
  const screen=page.locator('#screen');
  await screen.getByRole('button',{name:'Yerel bağlantıyı kur',exact:true}).click();
  assert.equal(await page.locator('#auth-mode').evaluate(el=>el===document.activeElement),true);
  assert.equal(writes.length,0);
  await page.locator('#actor').fill(actor);
  await page.locator('#connect').click();
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Çalışma alanları yüklendi'));
  await page.locator('#home').click();
  assert.equal(await page.locator('#bar').getByRole('button',{name:'Geliştirme modu · güvensiz',exact:true}).count(),1);
  assert.match(await page.locator('#signals').textContent(),/Geliştirme modu · güvensiz/);
  assert.doesNotMatch(await page.locator('#bar').textContent(),/doğrulandı/);
  const newWorkspace=screen.getByRole('button',{name:'İlk çalışma odanızı oluşturun',exact:true});
  await newWorkspace.click();
  const dialog=page.locator('dialog.room-create');
  assert.equal(await dialog.isVisible(),true);
  assert.equal(await page.locator('#room-create-name').evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  assert.equal(writes.length,0);
  await newWorkspace.click();
  await dialog.locator('input').fill('İlk yerel çalışma');
  await dialog.locator('button[type=submit]').click();await dialog.waitFor({state:'detached'});
  const ws=await page.locator('#workspace').inputValue();
  assert.ok(ws);assert.equal(store.listWorkspacesForUser(actor).find(w=>w.workspaceId===ws).name,'İlk yerel çalışma');
  assert.deepEqual(writes,[['POST','/api/workspaces']]);
  // Home now offers the first child directly instead of technical Settings.
  await page.locator('#home').click();
  await screen.getByRole('button',{name:'İlk alt odanızı oluşturun',exact:true}).click();
  await dialog.locator('input').fill('İlk alt oda');
  await dialog.locator('button[type=submit]').click();await dialog.waitFor({state:'detached'});
  await page.getByRole('main',{name:'Oda yönetimi'}).waitFor();
  const room=await page.locator('#room').inputValue();
  assert.equal(store.listRooms(ws,actor).find(r=>r.roomId===room).name,'İlk alt oda');
  assert.deepEqual(writes,[['POST','/api/workspaces'],['POST',`/api/workspaces/${ws}/rooms`]]);
  assert.equal(store.listRoomSessions(room,actor).length,0);
  assert.deepEqual(errors,[]);
  console.log('PASS explicit connection, cancel produces no write, direct first main room and first child with actual readback; no auto AI or external request');
} finally {
  if(browser)await browser.close();
  await Promise.allSettled([acpManager.stopAll(),mcpManager.stopAll()]);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
