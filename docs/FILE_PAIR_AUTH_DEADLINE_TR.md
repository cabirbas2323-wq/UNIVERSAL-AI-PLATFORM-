# Dosya eşi kimlik doğrulama süresi düzeltmesi

Ayrı dosya eşi oluşturulurken gönderici, tarayıcı data channel'ını
davet gösterilmeden önce oluşturur. Önceki sürüm 20 saniyelik
**şifreli hello kimlik doğrulama süresini** bu aşamada başlatıyordu.
Gönderici geçerli daveti paylaşırken 20 saniye geçerse, misafir
hiç katılmadan eş ve davet kapanabiliyordu.

Bu hata yayınlanmış 701 kaynak ağacında gerçek yerel Chromium ve
Workerd SQLite DO ile yeniden üretildi: davet hazır olduğunda
native kanal açılmamıştı, fakat auth timer çalışıyordu. Gerçek
21,5 saniye bekleme sonrasında timer tetiklendi, davet silindi
ve RTC kapandı. Davet ve müzakere sürelerinin içinde kalınmıştı.

Yeni sınır:

- Davet/ICE beklemesini mevcut en çok 5 dakikalık müzakere deadline
  ve signaling mailbox TTL sınırlar. Bu süre uzatılmaz.
- 20 saniyelik kimlik doğrulama deadline'ı yalnız native RTC data
  channel açıldığında veya zaten açık kanalda ilk hello alındığında,
  ilk `startHello` çağrısında başlar. Bir kez kurulur; tekrarlanan
  open/hello ile uzatılamaz.
- E2E hello tamamlandığında timer temizlenir. Timeout, kapatma veya
  hata halinde pending handshake iptal edilir ve secret temizliği
  uygulanır. Monotonik zaman ve mevcut generation fence sayesinde
  geç crypto sonucu yeni eşe hazır durum olarak aktarılmaz.
- Başka TURN/ICE seçimi, signaling retry, davet TTL, izin,
  file transfer consent/SHA veya normal mesajlaşma davranışı
  değiştirilmedi. Geçici TURN süresi varsa kendi mevcut ayrı deadline'ı
  hâlâ geçerlidir.

Bu, ayrı dosya eşi için **erken auth timeout** hatasının somut
düzeltmesidir. Ağ/ICE/cihazlar arası bütün kopmaların çözümü
veya önceki ender hazır-olmama durumlarının kesin nedeni olarak
sunulmaz.

## Doğrulama

```sh
npm run check
npm run build
node --import tsx --test --test-concurrency=1 src/tests/file-pair-auth-deadline-ui.test.ts
```

Actual yalnız yerel fixture:

```sh
UAP_FILE_AUTH_DEADLINE_SMOKE=1 UAP_RTC_LOOPBACK=1 \
UAP_FILE_AUTH_DEADLINE_OUTPUT=/absolute/output \
PLAYWRIGHT_MODULE=/absolute/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/chromium \
MINIFLARE_MODULE=/absolute/miniflare/module.js \
node scripts/file-pair-auth-deadline-smoke.mjs
```

Gerçek 21,5s gecikmiş misafir, native open sonrası hala
20 saniyede timeout (sentetik yerel misafir hello göndermiyor),
elle kapama timer iptali ve aynı sayfalarda yeni eş sınanır.
Hello, timer, native durum ve toplam frame sayısı dışında
ham handshake, token, davet veya payload loglanmaz. Test
gerçek hesap, dosya, WAN, canlı Cloudflare veya fiziksel Windows
kullanmaz.
