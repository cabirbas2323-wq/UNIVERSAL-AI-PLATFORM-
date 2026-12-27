# Yerel görsel fallback SDK (deneysel)

**Proje ilkesi (27 Aralık 2026):** görüntünün anlamsal yorumunu kullanıcının bağladığı AI yapar. UAP yeni OCR, nesne tanıma, görsel AI modeli veya planlayıcı geliştirmez. Platformun birincil işi izinli yapısal/olay/koordinat bilgisi sunmak; gerekirse kullanıcının AI'ına sınırlı görsel kanıt sağlamak üzere host altyapısını hazırlamaktır. Mevcut fallback yalnız kaba değişim metaverisi döndürür, AI'ın görüntü girdisine otomatik erişim sağlamaz.

`VisualFallbackSession` (`src/environment/visual-fallback.ts`) yapısal gözlemin bir hedef için yetersiz kaldığı durumda yerel host kontrolünde **isteğe bağlı** kaba görsel değişim kanıtı üretir. Her gözlemde ekran görüntüsü almaz. Kullanıcının izni ve `includeVisualEvidence:true` şarttır; aynı sahip, ortam ve yapısal adaptör kapsamı gerekir. Yapısal olarak görünürlüğü açıklanmış veya yeterli hedef için yakalama yapılmaz. Erişim iptali/reset sırasında geç kalan yakalama sonucu reddedilir; her oturumda tek in-flight capture.

Host tarafından sağlanan izinli `capture({actor,environmentId})` çağrısı opak bir yüzey kimliği, taze UTC tarih, genişlik/yükseklik ve byte dizisi (RGBA8 row-major) döndürür. 8x8–4096x4096 ve en fazla 8.388.608 piksel (32 MiB); saydam örnek noktaları kabul edilmez, host gerekirse önceden kompozit yapmalı. Kaynak güvenilir ve yerel olmalı, bu SDK ekran erişimini otomatik açmaz. Varsayılan HTTP API'ye kayıt edilmez.

8x8 hücrede 4x4 örnek noktasından RGB ortalamaları hesaplanır. Yalnız önceki özet kısa süreli bellekte saklanır; piksel dizisi, görüntü dosyası, renk ortalamaları veya yüzey kimliği yanıtlanmaz. Aynı yüzey/boyut ve 120 saniyeden yeni baseline için kanallardan en az biri 24 birim değiştiyse hücre `changedCells` içinde verilir. İlk örnek, değişen yüzey/ölçü, eski baseline veya reset fark iddiası üretmez. Kesin fark veya nesne bulunamadığı anlamına gelmez; küçük değişimler örnek noktaları arasında kalabilir. Bu bir olasılık/güven yüzdesi, OCR, nesne tanıma, eylem başarısı veya tıklama konumu değildir. Host görüntü yakalama uygulamasının kendi timeout'ını, izin kontrollerini ve kaynak kısıtlarını da uygulamalıdır.

## Gerçek görüntü smoke
İsteğe bağlı `scripts/visual-fallback-browser-smoke.mjs` sabit sentetik 128x128 HTML üretir; dış ağ istekleri kapalı. Gerçek Chromium sandbox aktif, PNG bellekte decode, yalnız tek hücre renk değişimini doğrular. Yapısal veri fixture olarak verilir; gerçek CDP/desktop permission zincirine otomatik bağlanmaz. Güvenilir kurulu Playwright ve pngjs modüllerinin mutlak yolları, tercihen kurulu Chromium binary:

```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
PNGJS_MODULE=/mutlak/pngjs/lib/png.js \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
node scripts/visual-fallback-browser-smoke.mjs
```

Bu test gerçek tarayıcı görüntüsü kullanır, gerçek kullanıcı ekranı kullanmaz. Ek bağımlılıklar normal package.json'a eklenmemiştir. Görsel sonuçlar yerelde kalmalı; uzak sunucuya görüntü aktarımı, gerçek desktop/oyun visual capture ve bağımsız güvenlik incelemesi doğrulanmadı.

27 Aralık 2026 Linux doğrulaması: Chromium 158.0.8127.0 (MIT lisanslı npm `@sparticuz/chromium@158.0.1` paketinden), Playwright 1.62.1, pngjs 7.0.0. İki bağımsız gerçek Chromium koşusu geçti. Yakalama yalnız sentetik fixture, izinli host ve bellek içi görüntü; kurulum geçici dizinde, üretim bağımlılığı değil.

## Gerçek Chromium CDP yapısal + görsel zinciri

`ChromiumCdpBrowserAdapter.createVisualFallbackSession({ownerId,environmentId,authorize,decodePng})` artık gerçek yapısal gözlemi aynı yerel Chromium sekmesindeki isteğe bağlı `Page.captureScreenshot` ile birleştirir. Host, `adapter.observe` sonucunu doğrudan oturuma geçirir; dış HTTP gövdesinden sahte yapısal kayıt kabul etmemelidir. `observe` ve mevcut sunucu rotaları hâlâ yalnız yapısaldır. `decodePng` güvenilir kurulu decoder callback'i, ekran özelliği varsayılan olarak etkin değildir. İzin yetki sahibi tarafından capture öncesinde, sırasında ve sonrasında kontrol edilir.

Belge (top frame/loader/origin) ve görsel viewport (boyut, scroll, ölçek) hash'leri uyuşmalıdır. Capture öncesi eski belge/scroll reddedilir; capture sonrası değişirse görüntü decode edilmeden reddedilir. Bu kontrol aynı sekme navigasyonuyla oluşabilecek tüm anlık yarışları atomik ortadan kaldırmaz; host sadece açıkça izinli fixture/sekmede çalıştırmalıdır. 1,8 milyon base64 karakter sınırı, PNG başlık/ölçü kontrolü ve decode sonrası byte doğrulaması uygulanır. Yalnız değişim hücreleri geri döner; PNG veya RGBA yanıtlanmaz.

`node scripts/chromium-cdp-visual-smoke.mjs` aynı ortam değişkenleriyle çalışır; loopback üzerinde geçici Chromium DevTools portu ve yerel HTML fixture. 27 Aralık'ta gerçek Chromium 158.0.8127.0 sandbox açık, iki nihai bağımsız koşu geçti: gerçek AX tree, geometry, üç görsel sample, renk hücresi değişimi, eski aynı-origin reload/scroll reddi ve yeni belge baseline. Bu yerel test üretim, dış web veya gerçek kullanıcı ekranı doğrulaması değildir.
