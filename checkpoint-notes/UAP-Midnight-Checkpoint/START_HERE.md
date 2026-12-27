# Universal AI Platform — gece yarısı checkpoint

Güncel kaynak: **123 tam dosya, 242/242 test (Node22 ve Node24 Linux ayrı), 7/7 offline smoke, 50/50 canlı sahte ACP her iki runtime.** 17.30 sürümünden 39 benzersiz dosya değiştirildi. Tam ürün değil. GitHub'a push/merge/deploy yapılmadı; önceki ZIP'ler ve başka Codex dalları aynen duruyor.

## Dosyalar
- `FINAL_REPORT_TR.md`: bu geceki sonuçlar ve doğrulama özeti.
- `UAP-Source/`: güncel tam kaynak; yamalar zaten uygulanmıştır.
- `UAP-Midnight-cumulative-from-1730.patch`: yalnız 17.30 tesliminin tam `UAP-Source` ağacından güncel gece kaynağına tek yama; ayrı kopyada denenmiştir.
- `UAP-Midnight-from-1730.patch`, `UAP-Midnight-cycle2.patch`, `cycle3`, `cycle4`, `cycle5`: **alternatif** zincir; sırasıyla 17.30 kaynak tabanına uygulanabilir. Birikimli yama ile beraber uygulanmaz.
- `UAP-1730-from-noon.patch`, `UAP-1730-from-PR11.patch`: önceki 17.30 sürümünün tarihsel alternatif yamaları, gece değişikliklerini içermez. Önceki ZIP'in üzerine göre dal karıştırılmamalıdır.
- `CHECKPOINT.md`, `BLOCKERS.md`, `ROADMAP_MIDNIGHT.md`, `verification/`: turlar, sınırlar, gerçek loglar ve `final-source-sha256.txt`.

## Yeni klasörde çalıştırma
Bun 1.5.0 / Node 22.13+ gerekir. Linux Node22.13 ve Node24.24 bağımsız temiz kaynaklarda kilitli kurulum ve testler doğrulandı. Native Windows henüz test edilmedi.
```sh
cd UAP-Source
bun install --frozen-lockfile
npm run check
npm test
npm run build
node scripts/local-smoke.mjs
```
Linux fake sağlayıcı smoke için `node scripts/acp-load-smoke.mjs --sessions=50`. Gerçek model hesabı/performansı değil, sentetik süreç yaşam döngüsüdür; yeterli RAM gerekir. Gerçek Chromium için `docs/PEER_BROWSER_SDK_TR.md` ve opt-in `scripts/peer-browser-live-smoke.mjs`; bu ortamda browser binary yok ve resmi indirme engelli olduğu için çalışmadı.

### Yerel panel
- Güvenilir localhost geliştirme için Linux `UAP_ENABLE_INSECURE_DEV_AUTH=true npm run start`; Windows PowerShell `$env:UAP_ENABLE_INSECURE_DEV_AUTH="true"; npm run start`. Bu geliştirme kipi kimlik taklidini engellemez; gerçek kullanıcı ağına açmayın.
- Yerel bearer kimliği için `docs/LOCAL_BEARER_IDENTITY_TR.md` (dev-auth kapalı olmalı). http://127.0.0.1:3000 panel; http://127.0.0.1:3000/peer-room deneysel P2P UI. Gerçek Cloudflare/TURN deploy yok. `docs/PROJECT_VISION_TR.md` güncel kullanıcı vizyonu, Cloudflare yalnız signaling.
- Kullanıcıya ait gerçek AI hesabı bağlanmadı. Native Windows/gerçek browser/gerçek cihazlar arası ağ/OS sandbox ve production auth doğrulanmadı.

## Codex ile izole karşılaştırma/entegrasyon
Kullanıcıdaki ayrı `uap/integration` (örneğin 62431c3) bu çalışma kopyasına erişilebilir değildi. GitHub'ın main'i de bu taban değildir. Bu dosyaları aktif dal, main veya başka ajanın çalışma kopyasına direkt yazmayın. Yeni yerel branch/worktree'de önce kaynağın hangi tabana ait olduğunu kontrol edip `UAP-Source` ile karşılaştırın. 17.30 dosyaları birebir mevcutsa birikimli patch'i `patch -p1 --dry-run` ile doğrulayıp uygulayın; aksi halde anlam bazlı birleştirme ve regresyon yapın. 123 kaynak SHA-256 manifesti ve loglarla test edin, testi geçmeden ilerleme diye raporlamayın. Push/merge/deploy ayrı kullanıcı kararıdır.
