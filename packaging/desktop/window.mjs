// Opt-in preload for the unmodified local launcher. Run only from trusted source.
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { Server } from 'node:http';
import { realpathSync, statSync, mkdtempSync, accessSync, constants } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [, entry, mode, profile, flag, port, checkFlag] = process.argv;
const checkOnly=checkFlag==='--check' && process.argv.length===7;
const browser = process.env.UAP_DESKTOP_BROWSER;
delete process.env.UAP_DESKTOP_BROWSER;
const launcher = fileURLToPath(new URL('../../scripts/launch-local.mjs', import.meta.url));
if ((!checkOnly && process.argv.length !== 6) || entry !== launcher || mode !== '--profile' ||
    !isAbsolute(profile) || flag !== '--port' || port !== '0' ||
    !browser || !isAbsolute(browser) || /^(?:[/\\]{2})/.test(browser) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/].*\.exe$/i.test(browser)) ||
    !isAbsolute(tmpdir())) {
  throw new Error('UAP-DESKTOP:CONFIG');
}
let executable;
try {
  executable = realpathSync(browser);
  if (!isAbsolute(executable) || /^(?:[/\\]{2})/.test(executable) || !statSync(executable).isFile()) throw new Error();
  if (process.platform!=='win32') accessSync(executable,constants.X_OK);
} catch {
  throw new Error('UAP-DESKTOP:BROWSER');
}
process.env.HOST = '127.0.0.1';
const displayHint=process.platform!=='linux'||Boolean(process.env.DISPLAY||process.env.WAYLAND_DISPLAY);
if(!displayHint&&!checkOnly)throw new Error('UAP-DESKTOP:DISPLAY · Grafik oturum ortamı bulunamadı.');
if(checkOnly)console.log('Masaüstü ön kontrolü: tarayıcı yolu dosya/izin metadata kontrolünden geçti; tarayıcı çalıştırılmadı. '+
  (displayHint?'Grafik oturum ipucu var; pencere doğrulanmadı.':'Grafik oturum ipucu yok; bu ortamda pencere açılmaz.'));
const event = 'uap.local-runtime.listening.v1';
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
      '--no-default-browser-check', '--disable-background-networking',
      '--disable-component-update', '--disable-extensions', '--disable-default-apps',
      '--app=http://127.0.0.1:' + address.port + '/'
    ], { env, cwd: dir, shell: false, stdio: 'ignore' });
    let closing = false, closeTimer;
    const alive = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
    child.once('error', () => { if (!closing) failed(); });
    child.once('exit', code => {
      if (closeTimer) clearTimeout(closeTimer);
      if (!closing && code) failed();
    });
    // Stop only the exact browser process spawned by this experiment.
    // A detached browser child/window is not a verified process-tree close.
    server.once('close', () => {
      closing = true;
      if (!alive()) return;
      child.ref();
      try { child.kill('SIGTERM'); } catch { /* direct process may have exited */ }
      closeTimer = setTimeout(() => {
        if (alive()) { try { child.kill('SIGKILL'); } catch { /* already exited */ } }
        child.unref();
      }, 3000);
    });
    child.unref();
    console.log('Pencere sunucuyu kapatmaz. Önce pencereyi, sonra terminalde Ctrl+C ile sunucuyu kapatın. Sunucu kapanınca takip edilen tarayıcı işlemi de durdurulmaya çalışılır.');
  } catch { failed(); }
}
subscribe(event, ready);
