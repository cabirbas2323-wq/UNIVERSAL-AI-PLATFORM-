import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const cwd=fileURLToPath(new URL('../../',import.meta.url));
const launcher=['scripts/launch-local.mjs'];
const desktopInit=new URL('./windows/profile-init.mjs',import.meta.url);
const desktopHostSource=readFileSync(new URL('./windows/Program.cs',import.meta.url),'utf8');

test('desktop preflight errors remain visible until acknowledgement and explain recovery',()=>{
  assert.match(desktopHostSource,/MessageBox\.Show\(this, "UAP açılamadı\./u);
  assert.doesNotMatch(desktopHostSource,/Task\.Delay\(1800\)/u);
  for(const guidance of [
    'UAP paket dosyaları veya yerel sunucu bağımlılığı eksik. ZIP\'i temiz bir klasöre yeniden çıkarın.',
    'Microsoft Edge WebView2 Runtime bulunamadı. Windows için resmi Evergreen Runtime kurulumunu denetleyin.',
    'Seçilen klasörde geçerli owner-auth.json bulunamadı.',
    'Yerel sunucu 45 saniye içinde hazır olmadı.'
  ]) assert.ok(desktopHostSource.includes(guidance),`missing startup guidance: ${guidance}`);
});

test('desktop first-run initializer reuses UAP profile safeguards and emits only the one-time user token',()=>{
  const root=mkdtempSync(join(tmpdir(),'uap-desktop-profile-init-'));
  try {
    const app=join(root,'app'),desktop=join(root,'desktop'),scripts=join(root,'app','scripts');
    mkdirSync(scripts,{recursive:true});mkdirSync(desktop);
    copyFileSync(fileURLToPath(desktopInit),join(desktop,'profile-init.mjs'));
    copyFileSync(join(cwd,'scripts/local-owner-profile.mjs'),join(scripts,'local-owner-profile.mjs'));
    const profile=join(root,'profiles','first profile');mkdirSync(join(root,'profiles'));
    const created=spawnSync(process.execPath,[join(desktop,'profile-init.mjs'),'--init',profile],{cwd:app,encoding:'utf8'});
    assert.equal(created.status,0,created.stderr);
    const token=created.stdout.trim();assert.match(token,/^[A-Za-z0-9_-]{40,60}$/u);
    const identity=JSON.parse(readFileSync(join(profile,'owner-auth.json'),'utf8'));
    assert.equal(identity.length,1);assert.equal(identity[0].actorId,'user_owner');
    assert.notEqual(identity[0].sha256,token);assert.equal(existsSync(join(profile,'workspace.sqlite')),false);
    const repeated=spawnSync(process.execPath,[join(desktop,'profile-init.mjs'),'--init',profile],{cwd:app,encoding:'utf8'});
    assert.equal(repeated.status,1);assert.equal(repeated.stdout,'');assert.match(repeated.stderr,/UAP_DESKTOP_PROFILE_INIT_FAILED/u);
    assert.equal(readFileSync(join(profile,'owner-auth.json'),'utf8'),JSON.stringify(identity)+'\n');
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('desktop host requires existing profile and ephemeral loopback port',()=>{
  const root=mkdtempSync(join(tmpdir(),'uap-desktop-config-'));
  try {
    const noProfile=spawnSync(process.execPath,[...launcher,'--desktop-host','--port','0'],{cwd,env:{HOME:root}});
    assert.equal(noProfile.status,1);
    assert.match(String(noProfile.stderr),/Masaüstü kabuğu yalnız mevcut ayrı profil/u);
    const badPort=spawnSync(process.execPath,[...launcher,'--profile',root,'--desktop-host','--port','3000'],{cwd,env:{HOME:root}});
    assert.equal(badPort.status,1);
    assert.match(String(badPort.stderr),/Masaüstü kabuğu yalnız mevcut ayrı profil/u);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('desktop host serves only loopback and exact stdin close command drains cleanly',{timeout:15000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'uap-desktop-lifecycle-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const profile=join(root,'profile');mkdirSync(profile,{mode:0o700});
  writeFileSync(join(profile,'owner-auth.json'),JSON.stringify([{actorId:'user_owner',sha256:'d'.repeat(64)}]),{mode:0o600});
  const child=spawn(process.execPath,[...launcher,'--profile',profile,'--desktop-host','--port','0'],{
    cwd,env:{HOME:root,TMPDIR:root},stdio:['pipe','pipe','pipe']
  });
  const ended=once(child,'exit');let output='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=String(chunk));
  t.after(()=>{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');});
  let url;
  for(let i=0;i<300&&!url&&child.exitCode===null;i++){
    url=/Universal AI Platform listening on (http:\/\/127\.0\.0\.1:\d+)/u.exec(output)?.[1];
    if(!url)await wait(25);
  }
  assert.ok(url,output);
  assert.equal((await fetch(url)).status,200);
  assert.equal((await fetch(url+'/api/workspaces')).status,401);
  assert.equal((await fetch(url,{headers:{Origin:'https://example.invalid'}})).status,403);
  assert.ok(output.includes('Ayrı yerel SQLite profiliniz seçildi'));
  child.stdin.write('NOT_THE_CLOSE_COMMAND\n');
  await wait(60);
  assert.equal(child.exitCode,null);
  child.stdin.write('UAP_DESKTOP_CLOSE_V1\n');
  assert.deepEqual(await ended,[0,null]);
  await assert.rejects(fetch(url));
  assert.ok(output.includes('listening on '+url));
});
