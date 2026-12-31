import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,chmodSync,existsSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,delimiter,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url)), node=process.execPath;
const mod=process.env.PLAYWRIGHT_MODULE, executable=process.env.CHROMIUM_EXECUTABLE_PATH;
if(!mod||!isAbsolute(mod)||!executable||!isAbsolute(executable)||process.env.UAP_RTC_LOOPBACK!=='1')throw Error('Explicit local Chromium loopback fixture required.');
const {chromium}=await import(pathToFileURL(mod).href);
const {initializeLocalOwnerProfile}=await import(pathToFileURL(join(root,'scripts/local-owner-profile.mjs')).href);
const screenshots=process.env.UAP_ACP_SMOKE_SCREENSHOTS;
if(screenshots)mkdirSync(screenshots,{recursive:true,mode:0o700});
const temp=mkdtempSync(join(tmpdir(),'uap-acp-profile-acceptance-'));
const profile=join(temp,'profile'), home=join(temp,'home'), fakeBin=join(temp,'fake-bin'), markers=join(temp,'markers');
mkdirSync(home,{mode:0o700});mkdirSync(fakeBin,{mode:0o700});mkdirSync(markers,{mode:0o700});
const identity=initializeLocalOwnerProfile(profile), token=identity.token;
const fixture=pathToFileURL(join(root,'src/tests/fixtures/fake-acp-agent.mjs')).href;
for(const [name,flags] of [['gemini',['--slow-initialize']],['codex-acp',['--fail-session-new']]]){
  const markerLiteral=JSON.stringify(markers),fixtureLiteral=JSON.stringify(fixture),flagsLiteral=JSON.stringify(flags);
  const code=`#!/usr/bin/env node\nimport {writeFileSync} from 'node:fs';\nimport {join} from 'node:path';\nconst markerDir=${markerLiteral};\nwriteFileSync(join(markerDir,'started-'+process.pid),String(process.pid));\nprocess.on('exit',()=>writeFileSync(join(markerDir,'exited-'+process.pid),'exit'));\nprocess.argv.push(...${flagsLiteral});\nawait import(${fixtureLiteral});\n`;
  const p=join(fakeBin,name);writeFileSync(p,code,{mode:0o700});chmodSync(p,0o700);
}
let server, browser, startedPid=null, errorMessages=[], externalRequests=0, promptWrites=0, startWrites=0, holdStart=false, releaseStart, startResponseReady, losePromptResponse=false, promptResponseReady;
const startGate=new Promise(resolve=>startResponseReady=resolve), promptGate=new Promise(resolve=>promptResponseReady=resolve);
try{
 const preflight=spawnSync(node,['scripts/launch-local.mjs','--check','--profile',profile],{cwd:root,env:{...process.env,NODE_ENV:undefined,UAP_LOCAL_AUTH_JSON:undefined,UAP_ENABLE_INSECURE_DEV_AUTH:undefined,UAP_STORAGE:undefined,UAP_DB_PATH:undefined,UAP_WORKSPACE_ROOT:undefined},encoding:'utf8',timeout:10000});
 assert.equal(preflight.status,0);assert.match(preflight.stdout,/SQLite DB açılmadı/);assert.doesNotMatch(preflight.stdout,/[A-Za-z0-9_-]{43}/);
 const env={...process.env,NODE_ENV:undefined,UAP_LOCAL_AUTH_JSON:undefined,UAP_ENABLE_INSECURE_DEV_AUTH:undefined,UAP_STORAGE:undefined,UAP_DB_PATH:undefined,UAP_WORKSPACE_ROOT:undefined,PATH:[fakeBin,dirname(node)].join(delimiter),HOME:home,TMPDIR:temp};
 server=spawn(node,['scripts/launch-local.mjs','--profile',profile,'--port','0'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';server.stdout.setEncoding('utf8');server.stderr.setEncoding('utf8');server.stdout.on('data',d=>stdout+=d);server.stderr.on('data',d=>stderr+=d);
 let origin;for(let i=0;i<400&&!origin;i++){origin=/listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)?.[1];if(!origin){if(server.exitCode!==null)throw Error('launcher exited: '+stderr.slice(0,300));await new Promise(r=>setTimeout(r,25));}}
 assert.ok(origin,'synthetic profile local server ready');
 browser=await chromium.launch({headless:true,executablePath:executable,chromiumSandbox:false});
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'}), page=await context.newPage();
 page.on('pageerror',e=>errorMessages.push(String(e.message).slice(0,160)));
 await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());if(url.origin!==origin){externalRequests++;return route.abort();}
   if(req.method()==='POST'&&url.pathname.startsWith('/api/acp/sessions/')&&url.pathname.endsWith('/start')){
     startWrites++;const response=await route.fetch();startResponseReady({status:response.status()});
     if(holdStart){await new Promise(resolve=>releaseStart=resolve);return route.fulfill({response});}
     return route.fulfill({response});
   }
   if(req.method()==='POST'&&/\/api\/acp\/sessions\/[^/]+\/prompt$/.test(url.pathname)){
     promptWrites++;const response=await route.fetch();
     if(losePromptResponse){promptResponseReady({status:response.status()});await response.dispose();return route.abort('failed');}
     return route.fulfill({response});
   }
   return route.continue();
 });
 const text=async(id,part)=>page.waitForFunction(([i,p])=>document.getElementById(i)?.textContent.includes(p),[id,part],{timeout:15000});
 await page.goto(origin+'/#settings');await page.locator('#auth-mode').selectOption('bearer');await page.locator('#token').fill(token);await page.locator('#connect').click();await text('status','Çalışma alanları yüklendi');
 await page.locator('#workspace-name').fill('ACP sentetik profil alanı');await page.locator('#create-workspace').click();await page.waitForFunction(()=>[...document.querySelector('#workspace').options].some(o=>o.textContent==='ACP sentetik profil alanı'));
 await page.locator('#room-name').fill('ACP fixture oda');await page.locator('#create-room').click();await page.waitForFunction(()=>[...document.querySelector('#room').options].some(o=>o.textContent==='ACP fixture oda'));
 await page.locator('#rooms-page').click();await page.locator('#screen').getByRole('button',{name:/ACP fixture oda Özel oda/}).click();
 const addConfig=async(provider,label)=>{
   await page.locator('#screen details.menu summary').first().click();
   await page.getByRole('button',{name:'AI Ekle',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'AI ekle'});await dialog.waitFor();
   await dialog.locator('#agent-setup-provider').selectOption(provider);await dialog.locator('#agent-setup-label').fill(label);
   await dialog.getByRole('button',{name:'Yapılandırmayı ekle'}).click();await dialog.waitFor({state:'detached'});
   await page.waitForFunction(()=>document.querySelector('#session').value.length>0);
 };
 const confirmStart=async()=>{
   const action=page.getByRole('button',{name:"Kayıtlı AI'yı başlat",exact:true});
   await action.waitFor();const event=page.waitForEvent('dialog');const click=action.click();
   const dialog=await event;assert.equal(dialog.type(),'confirm');assert.match(dialog.message(),/Kendi bilgisayarınızdaki yerel sağlayıcı süreci başlatılsın/);
   await dialog.accept();void click.catch(error=>errorMessages.push(String(error.message).slice(0,160)));
 };
 // A registered config is visibly inert until the user explicitly starts it.
 await addConfig('gemini','Fixture echo');
 assert.match(await page.locator('#session-detail').innerText(),/created/);
 const initialSession=await page.locator('#session').inputValue();assert.ok(initialSession);
 holdStart=true;const startCountBefore=startWrites;// The shared route signals the start response; wait for the newly issued start.
 await confirmStart();
 const startReceipt=await Promise.race([startGate,new Promise((_,reject)=>setTimeout(()=>reject(new Error('start response timeout')),10000))]);
 assert.equal(startReceipt.status,201);assert.equal(startWrites,startCountBefore+1);
 await text('status','İşlem sürüyor');const pendingStartButton=page.getByRole('button',{name:"Kayıtlı AI'yı başlat",exact:true});assert.equal(await pendingStartButton.isVisible(),true);assert.equal(await pendingStartButton.isDisabled(),true);
 // The slow fake handshake plus held loopback reply makes the real busy state reviewable.
 holdStart=false;
 // release the route's one explicitly held response
 for(let i=0;i<100&&!releaseStart;i++)await new Promise(r=>setTimeout(r,10));
 assert.ok(releaseStart);releaseStart();
 await text('session-detail','ready');
 const pids=readdirSync(markers).filter(n=>n.startsWith('started-')).map(n=>Number(n.slice(8)));assert.equal(pids.length,1);startedPid=pids[0];
 await page.locator('#settings').click();await page.locator('#prompt').fill('echo-safe');await page.locator('#ask').click();
 await text('prompt-status','İstem tamamlandı');assert.equal(await page.locator('#response').innerText(),'fake reply: echo-safe');assert.equal(promptWrites,1);
 if(screenshots)await page.screenshot({path:join(screenshots,'01-echo-sonucu-sentetik.png'),fullPage:true});
 // Provider completes in the fake process, but the synthetic browser route drops the HTTP reply.
 losePromptResponse=true;await page.locator('#prompt').fill('echo-result-lost');await page.locator('#ask').click();
 const promptReceipt=await Promise.race([promptGate,new Promise((_,reject)=>setTimeout(()=>reject(new Error('lost reply fixture timeout')),10000))]);assert.equal(promptReceipt.status,200);
 await text('prompt-status','sonuç doğrulanmadı');
 const lostStatus=await page.locator('#prompt-status').innerText(),lostResponse=await page.locator('#response').innerText();
 await text('session-detail','ready');
 assert.match(await page.locator('#prompt-status').innerText(),/Oturumları yenileyin; kontrol etmeden aynı istemi tekrar göndermeyin/i);
 if(screenshots)await page.screenshot({path:join(screenshots,'02-sonuc-dogrulanmadi-sentetik.png'),fullPage:true});
 // No second prompt is sent automatically; result panel remains empty after the dropped reply.
 assert.equal(promptWrites,2);assert.equal(lostResponse,'');
 // Explicit stop still uses the existing confirmation and waits for process termination.
 const stopDialog=page.waitForEvent('dialog');const stopClick=page.locator('#stop').click();const stop=await stopDialog;
 assert.equal(stop.message(),'Seçili AI durdurulsun mu? Devam eden işlem kesilebilir.');await stop.accept();await stopClick;await text('session-detail','stopped');
 for(let i=0;i<200&&!existsSync(join(markers,'exited-'+startedPid));i++)await new Promise(r=>setTimeout(r,10));
 assert.ok(existsSync(join(markers,'exited-'+startedPid)),'fixture process exits after explicit stop');
 // Definite fixture startup failure stays a failed record and the UI asks for readback before any retry.
 await page.locator('#rooms-page').click();await page.locator('#screen').getByRole('button',{name:/ACP fixture oda Özel oda/}).click();
 await addConfig('codex','Fixture start failure');holdStart=false;
 await confirmStart();await page.waitForFunction(()=>!document.querySelector('#status').textContent.includes('İşlem sürüyor'),null,{timeout:10000});
 const failedStartStatus=await page.locator('#status').innerText();
 await page.locator('#settings').click();await page.locator('#refresh-sessions').click();await page.waitForFunction(()=>document.querySelector('#session-detail').textContent.includes('failed'),null,{timeout:10000});
 const failedDetail=await page.locator('#session-detail').innerText();
 assert.match(failedStartStatus,/doğrulanamadı|başlat/i);assert.match(failedDetail,/failed/);
 const startedAfterFailure=readdirSync(markers).filter(n=>n.startsWith('started-')).map(n=>Number(n.slice(8)));
 for(const pid of startedAfterFailure){for(let i=0;i<200&&!existsSync(join(markers,'exited-'+pid));i++)await new Promise(r=>setTimeout(r,10));assert.ok(existsSync(join(markers,'exited-'+pid)),'failed fake process cleaned up');}
 assert.equal(startWrites,2);assert.equal(externalRequests,0);assert.deepEqual(errorMessages,[]);
 console.log(JSON.stringify({status:'PASS',profile:'temporary synthetic owner SQLite',browser:'Chromium',slowStartProgress:true,explicitStartConfirm:true,echoResponse:'fake reply: echo-safe',stopConfirmed:true,processCleanup:true,failedStartDetail:failedDetail,failedStartStatus,unreceivedPrompt:{browserStatus:lostStatus,sessionDetail:'ready',responsePanelEmpty:true,providerCompletedHttp200:true},externalRequests,promptWrites,startWrites,errors:errorMessages}));
 await context.close();
}finally{
  await browser?.close();
  if(server&&server.exitCode===null){server.kill('SIGINT');await new Promise(resolve=>server.once('exit',resolve));}
  rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
