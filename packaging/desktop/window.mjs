// Opt-in preload for the unmodified local launcher. Run only from trusted source.
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { Server } from 'node:http';
import { realpathSync, statSync, mkdtempSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [, entry, mode, profile, flag, port] = process.argv;
const browser = process.env.UAP_DESKTOP_BROWSER;
delete process.env.UAP_DESKTOP_BROWSER;
const launcher = fileURLToPath(new URL('../../scripts/launch-local.mjs', import.meta.url));
if (process.argv.length !== 6 || entry !== launcher || mode !== '--profile' ||
    !isAbsolute(profile) || flag !== '--port' || port !== '0' ||
    !browser || !isAbsolute(browser) || /^(?:[/\\]{2})/.test(browser) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/].*\.exe$/i.test(browser)) ||
    !isAbsolute(tmpdir())) {
  throw new Error('UAP-DESKTOP:CONFIG');
}
let executable;
try {
  executable = realpathSync(browser);
  if (!statSync(executable).isFile()) throw new Error();
} catch {
  throw new Error('UAP-DESKTOP:BROWSER');
}
process.env.HOST = '127.0.0.1';
const event = 'tracing:net.server.listen:asyncEnd';
function failed() {
  console.error('UAP-DESKTOP:WINDOW · Sunucu terminalde açık kalabilir. Ctrl+C ile kapatın.');
}
function ready({ server }) {
  if (!(server instanceof Server)) return;
  unsubscribe(event, ready);
  try {
    const address = server.address();
    if (!server.listening || address?.address !== '127.0.0.1' ||
        !Number.isInteger(address.port) || address.port < 1 || address.port > 65535) return failed();
    const dir = mkdtempSync(join(tmpdir(), 'uap-window-'));
    const env = {};
    for (const key of ['SystemRoot','WINDIR','LOCALAPPDATA','APPDATA','USERPROFILE',
      'HOME','TEMP','TMP','TMPDIR','LANG','DISPLAY','XAUTHORITY','WAYLAND_DISPLAY',
      'XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawn(executable, [
      '--user-data-dir=' + dir, '--no-first-run', '--disable-sync',
      '--app=http://127.0.0.1:' + address.port + '/'
    ], { env, cwd: dir, shell: false, stdio: 'ignore' });
    child.once('error', failed);
    child.once('exit', code => { if (code) failed(); });
    child.unref();
    console.log('Pencere sunucuyu kapatmaz. Önce pencereyi, sonra terminalde Ctrl+C ile sunucuyu kapatın.');
  } catch { failed(); }
}
subscribe(event, ready);
