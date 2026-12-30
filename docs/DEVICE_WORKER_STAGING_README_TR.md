# Yerel cihaz onayı ve tek oda izni

Bu deney yalnızca sentetik operatör ve geçici anahtarlarla yerel/staging test içindir. Canlı dağıtım, gerçek kullanıcı, Cloudflare hesabı veya ücretli işlem yok. Operatörün kişiyi ve açık anahtarı hangi güvenilir kanaldan doğrulayacağı, kurtarma ve kalıcı tarayıcı entegrasyonu henüz belirlenmedi. Bu kod hesap veya insan kimliği doğrulamaz.

## Açma ve kapatma

Varsayılan kapalıdır. Yeni dört yol yalnızca SIGNALING_DEVICE_PILOT değeri tam olarak `staging` olduğunda, SIGNALING_DEVICE_ORIGIN istek URL'sinin kanonik HTTPS origin'iyle eşleştiğinde ve SIGNAL_LIMIT bağlandığında açılır. Mevcut SIGNALING_OPERATOR_TOKEN ve SIGNALING_MAILBOX gereklidir. Tarayıcıdan gelen Origin ayrıca SIGNALING_ALLOWED_ORIGIN ile denetlenir. İmza hedefi Worker origin'idir. Browser Origin ve IP yetki sağlamaz.

Kapatmak yeni kayıt, iptal ve izin üretimini durdurur. Önceden verilen v1 izinleri süre sonuna kadar geçerlidir. Acil kapatmada önce ilgili cihazları iptal edin. Alarm kapalı modda da süreleri temizler. Kayıt anahtarı `signaling-devices-v1` ayrıdır, eski grant ve oda şemaları değişmez. Önceki Worker sürümü bu kayıtları yönetemez.

## İstek sözleşmesi

Tüm yollar `/v1/signaling/` altında POST JSON kabul eder. Authorization başlığı Bearer biçimindedir. Yanıtları, gövdeleri, imzaları ve başlıkları loglamayın.

1. Operatör, ayrı kanaldan onayladığı P-256 açık anahtarı `enroll-device` yoluna kendi yetkisiyle gönderir. Alanlar kanonik base64url SPKI olan `spki` ve SPKI baytlarının küçük harfli SHA-256 hex özeti `fingerprint`. Yanıt yalnızca rastgele `deviceId` içerir. Cihaz bunu güvenilir kanaldan edinir.
2. Cihaz `device-challenge` için `{deviceId, issuedAt}` gönderir. UTC milisaniye değeri onaydan eski olamaz, gelecekte olamaz, yaşı 30 saniyeden küçük ve önceki kabul edilen değerden büyük olmalıdır. `signDeviceChallengeRequest(privateKey, workerOrigin, deviceId, issuedAt)` çıktısına `uapd1_` öneki eklenerek bearer alanına konur. Ayrı imza alanı ve kalıcı son zaman damgası ikinci bir cihaz sırrı dağıtmayı gerektirmez. Saat uyuşmazlığı ret sebebidir. Tek canlı challenge değiştirilemez. Yanıt kaybolursa en çok 60 saniye beklenir.
3. Dönen challenge nesnesi değiştirilmeden `device-grant` gövdesi olur. `signDeviceGrantProof(privateKey, challenge, workerOrigin, deviceId)` çıktısına aynı önek eklenir. Doğrulama işlem dışında yapılır. İşlem içinde onay revizyonu, anahtar, hedef, nonce, süre ve kotalar tekrar kontrol edilir. Tek işlem challenge'ı tüketir ve izin özetini kaydeder. Yanıtın `grant` alanı mevcut `create` için tek kullanımlık bearer olur. Süre en çok beş dakika ve cihaz onayı sonuna kadardır. Yanıt teslim edilemezse izin tekrar gösterilemez.
4. Operatör `revoke-device` yoluna `{deviceId}` gönderir. Kayıt, bekleyen challenge ve yalnızca bu kayda ait kullanılmamış izinler aynı işlemde kaldırılır. Açılmış odalar ve diğer cihazlar etkilenmez. Anahtar değişimi yeni onay gerektirir.

Aynı anda sekiz onay, her onay 24 saat, kayan dakikada iki, kayan saatte altı ve onay boyunca 24 izin sınırı vardır. Operatörün elle verdiği izinlerle ortak varsayılan sınır dakikada sekizdir. Tekrar onay yeni kota başlatır. Sayaçlar için izin özetleri onay bitimine veya iptale kadar tutulur. v1 denetim kaydı en çok 256 olay ve 24 saattir. Geçersiz denemeler mevcut örnek ve uç katmanı sınırlarına tabidir. Bu sınırlar maliyet veya hizmet sürekliliği garantisi vermez.

## Doğrulama sınırı

`node --import tsx --test src/tests/cloudflare-signaling.test.ts src/tests/device-provisioning-proof.test.ts` gerçek WebCrypto ve işlemsel bellek taklidi kullanır. Bu testler gerçek workerd SQLite, gerçek alarm zamanlaması, WAN, üretim veya tarayıcı akışını doğrulamaz. Ayrı çalışma zamanı kanıtı olmadan bu kontroller doğrulanmamış sayılmalıdır.


### 29 Aralık: ayrı yerel çalışma zamanı doğrulaması

Astra'nın ilk Node24 işlemsel bellek testlerinden sonra Dot, gerçek yerel
Miniflare/workerd ve SQLite Durable Object + yerel rate-limit bağlamında
varsayılan kapalı/missing limiter ret, operatör kaydı, gerçek P-256 imzası,
eşzamanlı tek challenge/grant/create kazananı, başka cihazdan hatalı imza,
replay, yalnız seçili cihazın kullanılmamış grant'inin iptali, mevcut/diğer
odaların kapanabilmesi ve eski operator grant uyumluluğunu doğruladı.
`scripts/device-enrollment-workerd-smoke.mjs` sentetik .invalid hedefi
yerel workerd'a dispatch eder; uzak DNS/HTTP veya hesap kullanmaz.

`BrowserDeviceProofVault.signChallengeRequest(origin,fingerprint,deviceId,issuedAt)`
ayrı yerel, açık ve tam scope'lu imza çağrısıdır. 30 saniyeden eski veya
gelecekteki timestamp reddedilir; gerçek imza öncesi/sonrası ve tekrar
IndexedDB kayıt kontrolü yapılır. Local forget bekleyen imzayı susturur,
server tarafında revoke sayılmaz. Real Chromium test harness, public
anahtar ve imzayı yalnız yerel workerd fixture'ına iletti; ana operatör
secret'ı Node fixture'da kaldı, browser'a gitmedi. Gerçek nonextractable
key ile enrollment onayı, reload, challenge/proof, tek kullanımlık create,
ayrı context izolasyonu, geç request imzasının local forget ile
engellenmesi ve ayrı operatör revoke kanıtlandı. **Gerçek normal uygulama UI
bağlantısı veya kullanıcı enrollment kanalı değildir.** Private key
dışa aktarılmaz; aynı-origin kötü amaçlı script/OS süreci karşısında
sandbox değildir. WAN, gerçek Cloudflare service, üretim auth, gerçek
alarm zamanlaması ve fiziksel Windows bu testlerden çıkarılamaz.

Fixture'lar için güvenilir yerel araç yolları ve açık izole opt-in gerekir:
`UAP_DEVICE_WORKER_FIXTURE=1 MINIFLARE_MODULE=... node scripts/device-enrollment-workerd-smoke.mjs`.
Browser + Worker fixture ayrıca `UAP_RTC_LOOPBACK=1`, güvenilir
`PLAYWRIGHT_MODULE`, `CHROMIUM_EXECUTABLE_PATH` ile
`node scripts/device-vault-workerd-smoke.mjs`. Bu parametreleri gerçek
hesap veya canlı hedefe yönlendirmeyin.

Node 24.24 üzerinde gerçek workerd ve browser harness başarılıydı.
Node 22.13'te aynı cihaz proof/Worker/vault odaklı 34 test başarılı;
ancak bu yerel fixture için kullanılan Miniflare/Undici sürümü Node
22.19+ ister, dolayısıyla gerçek workerd fixture Node22.13'te başlamadı.
Bu UAP unit test başarısı ve ayrı gerçek Node24 kanıtından farklıdır;
Node22.13 gerçek workerd çalışması doğrulanmamıştır.

## Deneysel yerel cihaz ayar ekranı

Yerel UAP'de `/device-setup` (Ayarlar > deneysel cihaz onayı) ayrı ve
açıkça kullanılacak bir sayfadır. Sayfayı açmak herhangi bir ağ çağrısı,
kimlik oluşturma, operatör onayı veya oda açma işlemi yapmaz.

1. Güvendiğiniz operatörden **tam HTTPS signaling origin** adresini ayrı
   kanaldan doğrulayın. Yerel kaydı okuyun ya da açıkça yeni anahtar oluşturun.
2. Yalnızca origin'e bağlı açık JSON'u (origin, spki, fingerprint, deviceId:null) güvenilir operatöre iletin. Eşleştirilmiş cihaz yeniden onay için kopyalanmaz.
   Operatör, staging açık olduğunda ve bağımsız kimlik/onay koşullarını
   sağladığında mevcut enroll-device sözleşmesiyle cihazı onaylar. Bunun için ayrı [operatör komut satırı](SIGNALING_DEVICE_ADMIN_TR.md) vardır; önce ağsız kontrol, sonra açıkça onaylanan kayıt veya iptal.
   Operatör master secret'ını browser'a, bu sayfaya veya model sohbetine
   vermeyin. Dönen deviceId'yi güvenilir ayrı kanaldan alın.
3. Tam origin ve açık anahtar için onayı teyit edip deviceId'yi yerel
   olarak bir defa eşleştirin. Bu aşama tek başına uzaktan yetkilendirme kanıtı değildir.
4. **Kısa oda kodu iste** düğmesi, private key'i dışarı çıkarmadan iki
   açık imzalı HTTPS çağrısı yapar. Başarı yalnız tam scope'lu, süreli,
   tek kullanımlık grant doğrulanınca gösterilir. Kodu bilinçli olarak
   mevcut Mesajlaşma ekranının oda açma alanına aktarın. Koda URL'de,
   local/session storage'da veya otomatik logda yer verilmez.
5. Kayıp challenge/grant cevabında güvenli duruş ve genel belirsiz sonuç,
   otomatik tekrar veya master token fallback yoktur. Yerel anahtarı
   unutmak **uzak cihaz iptali değildir**; operatör ayrıca revoke-device
   çağrısını yetkili olarak gerçekleştirmelidir. Tarayıcı local origin'i
   (örneğin farklı port) değişirse farklı IndexedDB alanı oluşabilir.

Gerçek Chromium + gerçek yerel Miniflare/workerd SQLite DO testinde
sayfa açılışında sıfır signaling isteği, browser'da operator secret'ı yok,
açık metadata ile ayrı fixture operatör onayı, yerel eşleştirme, maskeli
kısa grant, tek create/replay reddi, reload ve ayrı browser-context
izolasyonu, Worker'da commit edilen ama cevabı kaybolan grant için
otomatik tekrar yapılmaması, yerel forget ve ayrıca operatör revoke
doğrulandı. Gerçek kullanıcının canlı Worker'ı değildir; gerçek HTTPS
WAN/TLS, production identity ve güvenilir onay kanalı kabul testleri ayrı.
Alternatif olarak, aynı yerel uygulama origin'inde Mesajlaşma > Sinyal
adresi ayarla ile ayrı kanaldan doğruladığınız HTTPS adresini güvenilir
olarak kaydedin. Yeni Oda formunda **Onaylı cihazdan kısa kod al** düğmesi,
önceden yerel olarak eşleştirilmiş cihaz için açıkça iki imzalı istek gönderir.
Cihaz kaydı yoksa ağ isteği gönderilmez. Başarılı kısa kod yalnız maskeli
form alanına yerleşir; herhangi bir oda kendiliğinden açılmaz. Ayrı
**Oda oluştur** düğmesine basmanız gerekir. Form kapatılır, adres değiştirilir
veya sekme kapanırsa kod temizlenir; bu, server üzerindeki olası izni iptal
etmez. Belirsiz sonuçtan sonra aynı açık sayfada olası izin süresi boyunca
yeniden istek engellenir (challenge için 60 saniye, grant için 5 dakika).
Bu bekleme yeniden yüklemede kalıcı değildir; güvenlik sınırı Worker'ın
tek kullanımlık grant, cihaz ve kota denetimleridir. Manuel operatör kodu
akışı korunur; canlı pilotta staging özelliği açık varsayılmaz.

`scripts/messages-approved-device-smoke.mjs` aynı açık opt-in fixture ile
gerçek Chromium ve yerel Workerd'da güvenilir adres ve kayıt yokken ağ
isteği olmamasını, operatör anahtarının browser'a taşınmamasını, explicit
grant sonrası ayrı oda oluşturma HTTP 201 ve tekrar tüketim HTTP 403'ü,
kayıp cevapta otomatik tekrar olmamasını doğrular. Bu ayrı test fiziksel
WAN, gerçek TURN, ICE hazır durumu veya canlı Worker dağıtımı kanıtı değildir.

`scripts/device-setup-ui-smoke.mjs` yalnız açıkça etkinleştirilen yerel
fixture ile çalıştırılır, `UAP_DEVICE_WORKER_FIXTURE=1`,
`UAP_RTC_LOOPBACK=1`, güvenilir Miniflare/Playwright/Chromium yolları
gerekir. Browser'da yalnız sentetik yerel veriler kullanılır.
