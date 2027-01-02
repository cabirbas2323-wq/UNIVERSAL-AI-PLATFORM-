import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const repo = process.argv[2];
if (!repo) throw new Error('Expected repository root');
const destination = resolve(repo, 'android/app/src/main/assets/local');
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
const publicFiles = [
  'messages.html', 'messages.css', 'messages.js', 'internal-navigation-guard.js',
  'dashboard.css', 'appearance.js',
];
for (const name of publicFiles) {
  const source = name === 'dashboard.css' || name === 'appearance.js'
    ? resolve(repo, 'public', name)
    : resolve(repo, 'public', name);
  await cp(source, resolve(destination, name));
}
await cp(resolve(repo, 'android/mobile.css'), resolve(destination, 'android-mobile.css'));
const pagePath = resolve(destination, 'messages.html');
const page = await readFile(pagePath, 'utf8');
if (!page.includes('<body class="shell">')) throw new Error('Existing messaging page body marker not found');
await writeFile(pagePath, page
  .replace('<link rel="stylesheet" href="/messages.css">', '<link rel="stylesheet" href="/messages.css"><link rel="stylesheet" href="/android-mobile.css">')
  .replace('<body class="shell">', '<body class="shell android-wrapper">'));
await mkdir(resolve(destination, 'peer-sdk'), { recursive: true });
const peerModules = [
  'peer-room-controller.js', 'peer-browser-room.js', 'peer-browser-session.js', 'peer-webcrypto.js',
  'peer-negotiation.js', 'peer-sdp.js', 'http-signaling.js', 'http-signaling-protocol.js',
  'peer-owner-group.js', 'peer-group-controller.js', 'peer-sdk.js', 'peer-ice-config.js', 'peer-ice-path.js',
  'peer-file-share-contract.js', 'peer-file-wire-contract.js', 'peer-file-sender.js', 'experimental-file-receiver-v4.js',
  'device-proof-vault.js', 'device-provisioning-proof.js', 'device-grant-client.js',
];
for (const name of peerModules) await cp(resolve(repo, 'dist/collaboration', name), resolve(destination, 'peer-sdk', name));
const support = `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bu bölüm mobilde yok</title><link rel="stylesheet" href="/ui/dashboard.css"><body class="shell"><main style="max-width:42rem;margin:12vh auto;padding:2rem"><h1>Bu bölüm Android uygulamasında kullanılamıyor</h1><p>Bu uygulama Universal AI Platform'un mevcut Mesajlaşma ekranını ve eşler arası metin odalarını içerir. Masaüstü workspace, AI oturumları ve yerel SQLite API'si uygulamada bulunmaz.</p><p>AI hesabı veya masaüstü verileri bu uygulamaya aktarılmaz.</p><a href="/messages">Mesajlaşmaya dön</a></main></body></html>`;
await writeFile(resolve(destination, 'mobile-unavailable.html'), support);
console.log(`staged ${publicFiles.length} existing UI files and ${peerModules.length} existing peer modules`);
