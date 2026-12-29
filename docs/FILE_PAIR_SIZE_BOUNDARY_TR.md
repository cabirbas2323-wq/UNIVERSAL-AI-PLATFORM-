# Özel dosya eşi: 1 MiB sınırı ve alıcı onayı

Ayrı iki kişilik dosya eşi, tek dosyada **en çok 1.048.576 bayt
(1 MiB)** ve en az 1 bayt kabul eder. Her parça en çok 12.000
bayt, tam sınırda 88 parça (87 tam 12.000 bayt + 4.576 bayt)
oluşturur. Aynı anda yalnız bir onay bekleyen parça vardır;
sonraki parça ancak doğrulanmış uygun ACK'ten sonra çıkar.
Parça onayı tek başına dosya özeti veya indirme tamamlanması
değildir.

Dosya adı ve türü gönderen bildirimi olarak ele alınır.
Kanonik NFC, güvenli Windows dosya adı kuralları ve mevcut izinli
MIME listesi (PNG/JPEG/PDF/düz metin/genel ikili) değişmedi.
Gizli yön/format karakterleri, path, reserved cihaz adları
(CON/NUL/AUX/COM/LPT vb.), boş/çok büyük dosya ve geçersiz tür
kabul edilmez.

**Erken yerel doğrulama düzeltmesi:** önceki 705 ağacında gerçek
sentetik `CON.bin` adı, teklif oluşturulmadan reddediliyordu;
ancak önce 2 gönderen ve 1 alıcı şifreli dosya-mode capability
frame'i ve gereksiz 1 yerel dosya okuması gerçekleşiyordu.
Gerçek dosya chunk'ı, allocation veya download yoktu. Yeni
sınırda aynı metadata kuralları kullanılarak, gönderici
bağlantı kurmadan önce ve ilk dosya-mode frame'den hemen
önce tekrar doğrulanır. Geçersiz seçimde signaling, RTC,
file read, capability frame ve create grant tüketimi başlamaz.
Seçim bağlantıdan sonra beklenmedik şekilde değişmişse
ilk capability frame'den önce tekrar reddedilir. Gerçek
File byteLength metadata boyutuyla uyuşmazsa teklif
veya payload gönderilmez.

Alıcının ayrı teklif onayı öncesi hiçbir dosya parçası
gönderilmez ve receiver buffer ayrılmaz. Teklif reddi terminaldir.
Alım sırasında tekrarlı yanlış sıra/şifreli replay geçersizdir;
parça geçişini ve SHA-256 doğrulamasını geçmeden kısmi dosya
açılamaz veya indirilemez. İptal/kapanış bekleyen byte state'i
temizler. SHA-256 doğrulandıktan sonra bir kez açık indirme
düğmesi kullanılır. Bu, işletim sisteminin diske kaydetmeyi
başardığının veya OS seviyesinde bellek silme garantisinin
kanıtı değildir.

Mevcut v4 protokolü, 1 MiB/12.000 bayt/88 parça sınırları,
capability/transfer TTL, encryption, belirgin onay, TURN
ve signaling davranışı değişmedi. Geçerli gönderici için
file payload yalnız ayrı şifreli peer kanalından gider;
sinyal sunucusuna dosya, ad, hash veya credential gönderilmez.

## Yerel doğrulama

```sh
npm run check
npm run build
node --import tsx --test --test-concurrency=1 src/tests/file-pair-metadata-preflight.test.ts
```

Actual sentetik 1 MiB fixture:

```sh
UAP_FILE_LIMIT_SMOKE=1 UAP_RTC_LOOPBACK=1 \
UAP_FILE_LIMIT_OUTPUT=/absolute/output \
PLAYWRIGHT_MODULE=/absolute/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/chromium \
MINIFLARE_MODULE=/absolute/miniflare/module.js \
node scripts/file-pair-limit-boundary-smoke.mjs
```

Fixture deterministik sentetik bytes, gerçek yerel Chromium
WebRTC ve Workerd SQLite DO, 88 gerçek encrypted chunk frame,
88 ACK, tek outstanding sınırı, byte/digest birebir,
açık tek indirme, geçersiz metadata, ret, actual ciphertext
replay ve onaylanmış ilk parça sırasında kapanış sınırını
sınar. İsteğe bağlı ayrı `UAP_FILE_LIMIT_TLS=1` yerel
coturn fixture modu yalnız exact max aktarımını iki relay-only
eşle dener; güvenilir `UAP_TURN_SERVER` ve gerekiyorsa
`UAP_TURN_LIBRARY_PATH` gerekir. Mevcut yerel ephemeral
TLS CA ve disposable Chromium trust fixture kullanılır;
üretim sertifika doğrulaması kapatılmaz.

Çalışma zamanı ve frame sayısı yalnız bu yerel sentetik
fixture ölçümüdür. Genel bant genişliği, gerçek WAN/NAT,
hizmet maliyeti veya fiziksel Windows performansı garantisi
değildir. Gerçek Cloudflare, gerçek kullanıcı dosyası,
ücretli TURN, hesap veya deploy kullanılmaz.
