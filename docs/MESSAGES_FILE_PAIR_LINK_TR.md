# Mesajlaşmadan ayrı dosya eşine geçiş

Mesajlaşma ekranının yazma alanının hemen altında artık **Ayrı dosya
aktarımı ↗** bağlantısı bulunur. Bu, mevcut sohbetin dosya eki düğmesi
değildir. Mevcut sohbet içi dosya gönderme düğmesi kapalı kalır; yerel
görsel/JSON/metin önizlemesi eskisi gibi yalnız kendi cihazınızda çalışır.

Linki tıklayın veya klavyeyle Tab ve Enter kullanın. Aynı yerel UAP
origin'inde tam `/file-pair` adresi ayrı bir sekmede açılır. Bağlantı
`noopener noreferrer` özelliğini ve no-referrer politikasını kullanır.
Bu sayfa **deneysel, ayrı 1:1 ve tek dosya** eşi içindir:

- Açılışta hazır oda, davet, dosya, create veya TURN credential yoktur.
  Kullanıcı yeni eşi kendi açık rızasıyla kurmadıkça signaling, RTC,
  dosya okuma veya transfer otomatik başlamaz.
- Geçerli metin/grup odasının ID'si, daveti, metni, taslağı, seçili
  alıcıları, yerel önizlemesi ve anahtarları linke ya da yeni sekmeye
  aktarılmaz. Dosya eşi mevcut sohbeti yükseltmez/kapatmaz; eski
  sekme ve bağlantı açık kalır.
- Yeni eşin sinyal adresini, kendi izinlerini ve özel 1:1 davetini
  bağımsız belirleyin. Gönderen dosyayı açıkça seçer, alıcı teklifin
  adını/özetini inceler ve ayrı kabul/ret verir. 1 MiB sınırı ve
  doğrulanan ayrı indirme koşulları geçerlidir.
- Aynı origin'in tarayıcı tarafından paylaşılan origin storage'ı
  OS izolasyonu değildir; bu link ve file-pair başlangıcı mevcut
  sohbetin kayıtlı origin tercihini okumaz veya otomatik aktarmak
  için kullanmaz. Yeni sekmenin opener'ı ve kopyalanmış
  sessionStorage'ı yoktur.
- Mesajlaşma/grup sohbetinde genel dosya eki, grup dosya dağıtımı, DM,
  ses/görüntü ve ekran aktarımı bu değişiklikle tamamlanmış sayılmaz.
  TURN ya da uzak ağ bağlantısı varsa ayrı dosya eşinin kendi
  çalıştırma gereksinimlerine bağlıdır.

## Yerel test

```sh
npm run check
npm run build
node --import tsx --test --test-concurrency=1 src/tests/messages-file-pair-link.test.ts src/tests/peer-messages.test.ts src/tests/peer-ui-http.test.ts
```

Gerçek yerel Chromium + Workerd SQLite DO fixture'ında açıklık ve
ayrım sınırı ayrıca kontrol edilir:

```sh
UAP_MESSAGE_FILE_LINK_SMOKE=1 UAP_RTC_LOOPBACK=1 \
UAP_MESSAGE_FILE_LINK_OUTPUT=/absolute/output \
PLAYWRIGHT_MODULE=/absolute/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/chromium \
MINIFLARE_MODULE=/absolute/miniflare/module.js \
node scripts/messages-file-pair-link-smoke.mjs
```

İki ayrı gerçek yerel WebRTC oda akışı (1:1 metin ve grup), klavye
focus, fare, dark/light, 320/390/768/1024/1600 piksel görünüm, yeni
sekme açıldığında null opener/referrer, boş alan/RTC/fetch/signaling,
önce/sonra şifreli metin, korunmuş grup seçimi ve yerel önizleme
sınanır. Test ayrı file-pair setup'ını göndermez ve gerçek kullanıcı
dosyası, canlı Cloudflare, ücretli hizmet veya WAN kullanmaz.
