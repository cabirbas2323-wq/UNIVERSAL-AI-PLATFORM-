import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const base = ['--import','./packaging/desktop/window.mjs','scripts/launch-local.mjs'];
test('rejects dev, fixed port and PATH lookup', () => {
  for (const [binary,args] of [[process.execPath,['--dev']],
    [process.execPath,['--profile',cwd,'--port','3000']],['browser',['--profile',cwd,'--port','0']]]) {
    const r = spawnSync(process.execPath,[...base,...args],{cwd,env:{UAP_DESKTOP_BROWSER:binary}});
    assert.equal(r.status,1);
    assert.match(String(r.stderr),/UAP-DESKTOP:CONFIG/);
  }
});

test('actual launcher, fake window, isolated SQLite, signal shutdown', {skip:process.platform==='win32',timeout:15000}, async t => {
  const root = mkdtempSync(join(tmpdir(),'desktop test '));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const profile = join(root,'profile'), browser = join(root,'fake browser');
  mkdirSync(profile,{mode:0o700});
  writeFileSync(join(profile,'owner-auth.json'),JSON.stringify([{actorId:'user_owner',sha256:'a'.repeat(64)}]),{mode:0o600});
  writeFileSync(browser,'#!/bin/sh\nset -eu\nprintf "%s\\n" "$@" > "$TMPDIR/args"\nenv > "$TMPDIR/env.tmp"\nmv "$TMPDIR/env.tmp" "$TMPDIR/env"\n',{mode:0o700});
  const p = spawn(process.execPath,[...base,'--profile',profile,'--port','0'],
    {cwd,env:{TMPDIR:root,HOME:root,DISPLAY:':uap-fixture',UAP_DESKTOP_BROWSER:browser,CANARY:'forbidden'}});
  const end = once(p,'exit');
  t.after(()=>{if (p.exitCode===null && !p.signalCode) p.kill('SIGKILL');});
  let output='';
  for (const stream of [p.stdout,p.stderr]) stream.on('data',chunk=>output+=chunk);
  for(let i=0;i<200 && !existsSync(join(root,'env')) && p.exitCode===null;i++) await wait(25);
  assert.ok(existsSync(join(root,'env')),output);
  assert.doesNotMatch(readFileSync(join(root,'env'),'utf8'),/CANARY|UAP_|NODE_OPTIONS/);
  const args=readFileSync(join(root,'args'),'utf8').trim().split('\n');
  assert.equal(args.length,9);
  assert.ok(args[0].startsWith('--user-data-dir='+join(root,'uap-window-')));
  assert.ok(args.includes('--disable-background-networking'));
  assert.match(args.at(-1),/^--app=http:\/\/127\.0\.0\.1:[1-9]\d*\/$/);
  const url=args.at(-1).slice(6);
  assert.ok(output.includes('listening on '+url.slice(0,-1)));
  assert.equal((await fetch(url)).status,200);
  assert.equal((await fetch(url+'api/workspaces')).status,401);
  assert.equal((await fetch(url,{headers:{Origin:'https://example.invalid'}})).status,403);
  assert.ok(existsSync(join(profile,'workspace.sqlite')));
  p.kill('SIGTERM');
  assert.deepEqual(await end,[0,null]);
  await assert.rejects(fetch(url));
});

test('ignores unrelated first listener and stops exact tracked fake browser on server close',
 {skip:process.platform==='win32',timeout:20000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'desktop lifecycle '));
  const profile=join(root,'profile'),browser=join(root,'tracked-browser'),preload=join(root,'other-listener.mjs');
  mkdirSync(profile,{mode:0o700});writeFileSync(join(profile,'owner-auth.json'),
    JSON.stringify([{actorId:'user_owner',sha256:'b'.repeat(64)}]),{mode:0o600});
  writeFileSync(preload,"import {createServer} from 'node:http';import {once} from 'node:events';const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');console.log('other listener '+s.address().port);s.unref();");
  writeFileSync(browser,`#!${process.execPath}\nconst fs=require("node:fs"),p=require("node:path");\nfs.writeFileSync(p.join(process.env.TMPDIR,"tracked"),JSON.stringify({argv:process.argv.slice(2),pid:process.pid}));process.on("SIGTERM",()=>{fs.writeFileSync(p.join(process.env.TMPDIR,"terminated"),"yes");process.exit(0)});setInterval(()=>{},1000);\n`,{mode:0o700});
  const child=spawn(process.execPath,['--import','./packaging/desktop/window.mjs','--import',preload,'scripts/launch-local.mjs','--profile',profile,'--port','0'],
    {cwd,env:{TMPDIR:root,HOME:root,DISPLAY:':uap-fixture',UAP_DESKTOP_BROWSER:browser}});
  const end=once(child,'exit');let logs='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',c=>logs+=String(c));
  let browserPid;
  try{
    for(let i=0;i<300&&!existsSync(join(root,'tracked'))&&child.exitCode===null;i++)await wait(25);
    assert.ok(existsSync(join(root,'tracked')),logs);
    const {argv,pid}=JSON.parse(readFileSync(join(root,'tracked'),'utf8'));browserPid=pid;
    const listener=/other listener (\d+)/.exec(logs);assert.ok(listener);
    const url=argv.at(-1).slice(6);assert.ok(logs.includes('listening on '+url.slice(0,-1)));
    assert.notEqual(new URL(url).port,listener[1]);assert.equal((await fetch(url)).status,200);
    child.kill('SIGTERM');assert.deepEqual(await end,[0,null]);
    assert.equal(readFileSync(join(root,'terminated'),'utf8'),'yes');
    assert.throws(()=>process.kill(browserPid,0),{code:'ESRCH'});browserPid=undefined;
    await assert.rejects(fetch(url));
  }finally{
    if(child.exitCode===null&&!child.signalCode){child.kill('SIGKILL');await end}
    if(browserPid){try{process.kill(browserPid,'SIGKILL')}catch{}}
    rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test('check validates a disposable profile without launching browser or database',{skip:process.platform==='win32',timeout:15000},()=>{
 const root=mkdtempSync(join(tmpdir(),'desktop preflight '));
 try{
  const profile=join(root,'profile'),browser=join(root,'fake-browser');mkdirSync(profile,{mode:0o700});
  writeFileSync(join(profile,'owner-auth.json'),JSON.stringify([{actorId:'user_owner',sha256:'c'.repeat(64)}]),{mode:0o600});
  writeFileSync(browser,'#!/bin/sh\ntouch "$TMPDIR/browser-started"\n',{mode:0o700});
  const env={TMPDIR:root,HOME:root,UAP_DESKTOP_BROWSER:browser};
  const result=spawnSync(process.execPath,[...base,'--profile',profile,'--port','0','--check'],{cwd,env});
  assert.equal(result.status,0,String(result.stderr));assert.match(String(result.stdout),/tarayıcı çalıştırılmadı/);
  assert.equal(existsSync(join(root,'browser-started')),false);assert.equal(existsSync(join(profile,'workspace.sqlite')),false);
  if(process.platform==='linux'){
    const fail=spawnSync(process.execPath,[...base,'--profile',profile,'--port','0'],{cwd,env});
    assert.equal(fail.status,1);assert.match(String(fail.stderr),/UAP-DESKTOP:DISPLAY/);
    assert.equal(existsSync(join(profile,'workspace.sqlite')),false);
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
