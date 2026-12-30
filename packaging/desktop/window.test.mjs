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
    {cwd,env:{TMPDIR:root,HOME:root,UAP_DESKTOP_BROWSER:browser,CANARY:'forbidden'}});
  const end = once(p,'exit');
  t.after(()=>{if (p.exitCode===null && !p.signalCode) p.kill('SIGKILL');});
  let output='';
  for (const stream of [p.stdout,p.stderr]) stream.on('data',chunk=>output+=chunk);
  for(let i=0;i<200 && !existsSync(join(root,'env')) && p.exitCode===null;i++) await wait(25);
  assert.ok(existsSync(join(root,'env')),output);
  assert.doesNotMatch(readFileSync(join(root,'env'),'utf8'),/CANARY|UAP_|NODE_OPTIONS/);
  const args=readFileSync(join(root,'args'),'utf8').trim().split('\n');
  assert.equal(args.length,4);
  assert.ok(args[0].startsWith('--user-data-dir='+join(root,'uap-window-')));
  assert.match(args[3],/^--app=http:\/\/127\.0\.0\.1:[1-9]\d*\/$/);
  const url=args[3].slice(6);
  assert.ok(output.includes('listening on '+url.slice(0,-1)));
  assert.equal((await fetch(url)).status,200);
  assert.equal((await fetch(url+'api/workspaces')).status,401);
  assert.equal((await fetch(url,{headers:{Origin:'https://example.invalid'}})).status,403);
  assert.ok(existsSync(join(profile,'workspace.sqlite')));
  p.kill('SIGTERM');
  assert.deepEqual(await end,[0,null]);
  await assert.rejects(fetch(url));
});
