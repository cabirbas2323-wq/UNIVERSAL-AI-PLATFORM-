# Yerel sinyalleşme depolama gizliliği doğrulaması

Cloudflare rolü yalnızca kullanıcıları tanıştırmak: oda kimliği, kısa ömürlü yetki özetleri, SDP ve bağlantı/rate-limit muhasebesi. Sohbet/içerik/sonuç veya dosya aktarımı için Worker uç noktası yok. Normal RTC kanalı kurulunca sinyalleşme posta kutusu otomatik kapatılır; kullanıcının sonradan yerel odayı kapatması ayrı bir işlemdir. Silinemeyen geçici kayıtlar için TTL yedek mekanizmadır.

## Yeniden üretilebilir, açıkça isteğe bağlı yerel fixture

Bu test gerçek Cloudflare hesabı veya internete bağlanmaz. Kurulu güvenilir Miniflare (test edilen 5.20261217.1) ve başsız Chromium/Playwright ile kendi yerel Workerd/SQLite DO örneğini ve iki ayrı sentetik metin/dosya eşini açar. Node 24.24 ile çalıştırılmıştır; bu Miniflare sürümünün Node 22.13 desteği varsayılmaz.

```sh
npm run build
UAP_SIGNALING_STORAGE_AUDIT=1 UAP_RTC_LOOPBACK=1 \
MINIFLARE_MODULE=/absolute/trusted/miniflare/dist/src/index.js \
PLAYWRIGHT_MODULE=/absolute/trusted/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/trusted/chromium \
node scripts/signaling-storage-privacy-smoke.mjs
```

Miniflare'ın kurulu README'sinde belgelenen `resourcePersistencePath` ayarı yalnızca fixture kendi yeni, geçici dizini için kullanılır; günlük Worker fixture'ları varsayılan geçici depolamayı oluşturur. Standart Node SQLite read-only bağlantısı ile mevcut satırlardan bilinen sentetik işaretler aranır. Özel debug endpoint, unsafe storage API, gerçek dosya/anahtar, canlı kullanıcı verisi veya ham veritabanı teslimi yoktur. Test sonunda geçici dizin kaldırılır.

## Ölçülen gerçek yerel sonuç

- İki sentetik metin karşılıklı ulaştı; şifreli RTC veri kanalı gönderimi gözlendi.
- Ayrı 1:1 dosya eşi açık kullanıcı onayı sonrası 24.001 sentetik baytı tam SHA-256 doğrulamasıyla indirdi.
- 18 olağan sinyalleşme isteği; gerçek yerel HTTP Workerd devreye girdi. Tarayıcıdan yerel uygulamaya içerik POST'u yok, harici istek yok.
- Sekiz ayrı anda SQLite mevcut satırları kontrol edildi; her birinde 3 veritabanı, 4 satır (2 uygulama KV, 2 iç metadata/alarm satırı) gözlendi. Uygulama KV anahtarları yalnızca `signaling-create-grants-v1` ve `signaling-mailboxes-v1`; oluşturma kodu özeti/muhasebesi ve posta kutusu. Gerçek SDP alanları bağlantı kurulmadan önce pozitif kontrol olarak görüldü. Bağlantı hazır, metin/dosya aktarılırken, oda kapatıldığında ve Worker sonlandırıldığında güncel satırlarda SDP alanı/ICE satırı artık görülmedi; grant muhasebesi duruyordu.
- İsteklerde, yanıtlarda ve incelenen güncel SQLite hücrelerinde bilinen sentetik metin, dosya adı, özet veya bayt işaretleri (çeşitli kodlamalar dahil) görülmedi. Ham SDP, ham anahtarlar veya ham DB çıktıya yazılmadı.

Bu bir yerel, kontrollü örneğin pozitif kanıtıdır. SQLite/WAL, yedekler, PITR, adli veri silme, gerçek Cloudflare üretim politikası, WAN/fiziksel cihazlar, tüm olası içerikler ve kullanıcı oyunları doğrulanmadı. İşaret yokluğu her türlü kodlanmış verinin yokluğu veya adli silme anlamına gelmez.
