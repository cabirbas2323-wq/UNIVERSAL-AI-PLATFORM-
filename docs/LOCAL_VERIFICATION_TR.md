# Yerel doğrulama (Linux/WSL)

Bu komutlar kullanıcı bilgisayarına, gerçek AI hesabına, canlı Cloudflare
servisine veya başka bir sisteme bağlanmayan bağımsız fixture'ları çalıştırır.
Önce kilitli bağımlılıkları kurun; Node 22.13+ veya 24 kullanın.

```sh
bun install --frozen-lockfile
node scripts/verify-local.mjs
```

Temel doğrulama TypeScript kontrolü, Node testleri, derleme, derlenmiş yerel
SQLite MVP ve 50 sahte ACP sürecinin açılması/yanıtlanması/kapatılmasını
çalıştırır. 50 gerçek AI hesabı anlamına gelmez.

İsteğe bağlı genişletilmiş doğrulama, önceden kurulmuş güvenilir Playwright,
Chromium, pngjs, Miniflare ve Godot 4.8 ile yürütülür. Standart ürün
bağımlılıklarına eklenmez, runner otomatik araç indirmez. Miniflare 5.20261217.1,
workerd 1.20261217.1, Chromium 158, Playwright 1.62.1 ve pngjs 7.0.0 test edildi.
Sentetik yerel tarayıcı/oyun fixture'ları ve local workerd/SQLite DO kullanır.
Mutlak module yollarını gerçek kurulumunuza göre verin:

```sh
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/path/to/chromium \
PNGJS_MODULE=/absolute/path/to/pngjs/lib/png.js \
MINIFLARE_MODULE=/absolute/path/to/miniflare/dist/src/index.js \
node scripts/verify-local.mjs --extended
```

Genişletilmiş koşu gerçek loopback WebRTC/WebCrypto, sahip+3 misafir (bellek içi ve gerçek yerel workerd sinyalleşme), 320px çoklu misafir UI ve 2 gerçek yerel RTC pair, gerçek Chromium CDP yapısal/görsel fallback,
Türkçe arayüz ve Godot 2D ve opt-in 3D motor örneklerini kapsar. Kendi gerçek kaynaklarınızı
seçmez; gerçek sunucu, TLS, WAN/NAT/TURN, Windows, üretim kimliği ve gerçek
sağlayıcı hesapları için sonuç değildir. Ayrı bağımlılıkların lisansları
korunmalıdır.


- `dashboard-acp-cancel-smoke.mjs`: derlenmiş gerçek yerel HTTP sunucusu,
  gerçek Chromium (320px) ve yalnız sahte ACP sağlayıcı. Yanlış korelasyon
  kimliğinin POST üretmediğini, gerçek iptal bildirimi/aynı süreçte sonraki
  istemi, iptali doğrulamayan sağlayıcı sonucunu ve kimlik ayrıldıktan sonra
  gecikmiş yanıtın başka bir istemi iptal etmediğini kontrol eder.
  Extended doğrulama listesine dahil; gerçek model hesabı kullanılmaz.

### Seçili yapısal koordinatlar (28 Aralık)

Derlemeden sonra izole ve güvenilir Chromium/Playwright yolu ile:
```sh
PLAYWRIGHT_MODULE=/absolute/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/chromium \
node scripts/structural-geometry-browser-smoke.mjs
```
Bu test sentetik localhost sayfasında gerçek CDP ile önce 800x600, sonra 400x300 viewport ölçülerini ve seçilmiş düğmenin 50→220 yatay hareketini doğrular. Kişisel profil, screenshot, harici site ve UI eylem çalıştırıcısı yok. Mevcut `godot-state-3d-smoke.mjs` ayrıca seçili oyuncunun 3B dünya koordinatlarını doğrular; ekran koordinatı üretilmez. `godot-state-smoke.mjs` ve `godot-state-3d-smoke.mjs` sentetik gerçek motor fixture hareketlerinin ölçülen zaman penceresindeki 6 dünya birimlik hareket için 5 birim başarı / 7 birim başarısızlık doğrulaması yapar. Harici oyunda komut/otomasyon yoktur.
