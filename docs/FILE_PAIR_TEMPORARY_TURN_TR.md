# Özel dosya eşi: geçici TLS TURN (deneysel)

Bu değişiklik yalnız **`/file-pair`** iki kişilik, tek dosyalık bağımsız
eş sayfasına aittir. Mevcut mesajlaşma/DM/grup, AI odaları, ana API,
Cloudflare Worker, veritabanı ve dosya aktarım wire protokolü değişmez.

## İki cihaz için ağ yolu seçimi

1. Varsayılan **Yalnız doğrudan / yerel ağ** modu boş ICE sunucu listesi
   ile çalışır. Uygulama otomatik dış STUN/TURN sağlamaz; cihazlar
   doğrudan buluşamazsa bağlantı kurulamayabilir.
2. Her cihaz sahibi kendi yetkili geçici TLS TURN sağlayıcısına
   sahipse, **Doğrudan + gerekirse geçici TLS TURN** seçebilir.
   Browser hem host hem tek girilmiş TLS röle adayını değerlendirebilir.
   ICE hangi yolun çalıştığını seçer; bunun otomatik yeniden deneme,
   oturum göçü, ücretsiz erişim veya başarılı fallback garantisi
   olmadığını unutmayın.
3. **Yalnız geçici TLS TURN rölesi** seçildiğinde browser'ın relay-only
   ICE policy'si kullanılır. Bu, doğrudan adayları kapatır; iki cihazın
   da geçerli TLS TURN yetkisi/yolu bulunması gerekir.

Röle kullanılacaksa **gönderen ve alıcı ayrı ayrı** bu oturuma
izin verip kendi geçici bilgilerini girmelidir:

- TLS adresi: yalnız `turns:relay.example:5349?transport=tcp`
  biçimine uygun, açıkça güvendiğiniz tek sağlayıcı adresi.
- Geçici TURN kullanıcı adı ve parola (hesap ana parolası veya
  kalıcı anahtar değil).
- Sağlayıcının verdiği gerçek UTC expiry, örn.
  `2026-12-29T15:00:00Z` veya milisaniyeli ISO biçim.
  En fazla 1 saat kalan, gelecekteki canonical zaman kabul edilir.
- Bu cihazın geçici bilgilerinin bu oturumda kullanılmasına ayrı
  izin kutusu.

UAP/Cloudflare master, create grant, cihaz imzası veya AI hesabı
kimliğini TURN alanına koymayın. UAP capability/master biçimine
benzeyen sırlar da burada bilerek reddedilir; bir TURN sağlayıcısının
aynı biçimi kullanması halinde bu P0 sınır nedeniyle başka uygun
geçici credential biçimi isteyin. UAP kendisi TURN kullanıcı hesabı,
geçici parola veya expiry üretmez. Dış TURN sağlayıcısı, gerçek
credential süresi, izinler, ücret ve güvenlik operatör sorumluluğudur;
UTC alanı güvenlik için yerel üst sınırdır, sağlayıcının credential'ının
gerçekten kısa ömürlü olduğunu önceden kanıtlamaz.

Yanlış origin/davet, TLS şeması, süre, alan veya açık izin varsa
yerel doğrulama başarısız olur; RTC/signaling başlatılmaz. Alanlar
gerekli şartları henüz tamamlamıyorsa HTML formu gönderilmez.
Mode/role değişince eski geçici alanlar temizlenir.

## Güvenlik ve gerçek çalışma sınırı

- Kullanıcının seçtiği TURN adresi ve credential yalnız yerel native
  `RTCPeerConnection` konfigürasyonuna gider. App input değerlerini
  capture sırasında ve JS konfigürasyonu native oluşturulur oluşturulmaz
  düşürür. Browser ICE için kendi geçici kopyasını kullanır; kapatma ile
  native bağlantı kapanır. Bu OS seviyesinde memory erasure veya kötü
  amaçlı aynı-origin script koruması değildir.
- TURN URL, username, password ve expiry davete, signaling body'ye,
  browser storage'a veya uygulama loguna yazılmaz. Sinyal sunucusu
  WebRTC için gereken SDP (ICE adayları, geçici ICE ufrag/pwd gibi
  müzakere verileri) alır; TURN hizmeti, IP/adres ve aktarım trafiği
  doğal olarak röle/ICE bağlamında gözlenebilir. Dosya adı, bytes,
  SHA-256 ve uygulama payload'ı signaling'e gönderilmez.
- Dosya eşi expiry'de yerel olarak kapanır; bekleyen onay ve
  dosya byte state iptal edilir, gecikmiş eski generation sonuçları
  yeni eşe aktarılmaz. Kapatma düğmesi bağlantı beklerken de etkindir.
  Süre dolmuş veya işlem başarısızsa yeni bağımsız davet oluşturmak
  gerekir. Yeni TURN kimlik bilgisi otomatik yenilenmez.
- Seçilen yol sadece bağlı RTC'nin gerçekten seçilmiş başarılı
  ICE aday çiftinden, `readConnectedPeerIcePath` ile ölçülür.
  UI **doğrudan**, **TURN rölesi** veya **doğrulanmadı** der;
  yerel TLS ancak gerçek candidate stats `relayProtocol:tls`
  gösterirse belirtilir. Bu tekil ölçümdür; bağlantı state'i değişince
  eski kanıt kaldırılır ve yeniden ölçülür. Yeni bağlı tarayıcı geç
  stats üretiyorsa en fazla üç yerel örnek okunur; bu da sonuç
  vermezse bilinmiyor kalır. IP/port/credential gösterilmez.
- Ayrı dosya aktarımı E2E v4 kanalı, 1 MiB sınırı, alıcının ayrı teklif
  onayı, SHA-256 doğrulaması ve bir kez açık indirme değişmez. Röle
  üzerinden yalnız şifreli peer payload geçer. Dosya indirme işleminin
  işletim sistemi tarafından tamamlandığını sunucu bilmez.

## Gerçek yerel test

Mevcut host-only regression'i ve yeni relay fixture'ı açık opt-in
ile, güvenilir yerel araçlarla çalıştırın. Node24 actual browser
fixture'ında yerel ephemeral CA yalnız disposable Chromium NSS
profiline yüklenir. TLS kontrolü kapatılmaz. Synthetic TURN server
ve Workerd localhost'a sabittir; dış DNS/Cloudflare'e istek yoktur.
Her iki browser context'i ayrı kapatılır.

```sh
npm run check
npm run build
UAP_RTC_LOOPBACK=1 UAP_FILE_PAIR_TURN_SMOKE=1 \
UAP_FILE_PAIR_TURN_PROOF_DIR=/absolute/output \
PLAYWRIGHT_MODULE=/absolute/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/chromium \
MINIFLARE_MODULE=/absolute/miniflare/module.js \
UAP_TURN_SERVER=/absolute/turnserver \
node scripts/file-pair-turn-live-smoke.mjs
```

Fixture'a gerekli yerel TURN kütüphane path'i varsa
`UAP_TURN_LIBRARY_PATH=/absolute/libs` açıkça verilir.
Normal browser sandbox kapatma bir kullanım tavsiyesi değildir;
yalnız yetkili izole test ortamında mevcut
`UAP_ISOLATED_CHROMIUM=1` fixture opt-in'i vardır.

Doğrulama: varsayılan host-only; yanlış/expired credential, consent
ve wrong origin öncesi sıfır RTC/join; actual relay-only iki TLS
seçilmiş yol; direct-preferred gerçek seçili yol; sentetik
24.001 bayt SHA-256 ve birebir indir; ayrı ret sonrası sıfır
file packet; local expiry ve bekleyen eş kapama; signaling'de
TURN/file/sha/isim veya operator master yok. **Gerçek WAN/NAT
fallback, fiziksel iki cihaz, gerçek ücretli TURN, canlı Cloudflare
ve Windows doğrulanmamıştır.** Node22.13 unit/HTTP testlerinden local
Workerd fixture'ın Node22 runtime uyumu çıkarılamaz.
