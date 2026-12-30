# Yerel Bearer kimliği (deneysel)

Bu modül aynı bilgisayardaki yerel API için açıkça etkinleştirilen statik bir
kimlik doğrulama seçeneğidir. **Üretim kimliği, hesap oturumu, OAuth, TLS,
OS sandbox'ı veya ağ üzerinden erişim değildir.** Sunucu yalnızca loopback'e
bağlanmalı ve mevcut Host/Origin kontrolünü korumalıdır. Reverse proxy desteği
yoktur. Aynı OS hesabından işlem/bellek erişimine karşı koruma sağlamaz.

## Yapılandırma
- Her yerel aktör için ayrı, tahmin edilemeyen rastgele 32 bayt üret; padding
  olmadan base64url olarak kodla (43 karakter).
- Token metninin (ham baytlar değil) SHA-256 özetini küçük harfli hex olarak al.
  Modülün `localBearerFingerprint(token)` fonksiyonu aynı özeti üretir.
- Token'ı sadece yetkili istemcinin güvenli depolamasında sakla. Sunucuya yalnızca
  özeti ve bilinen yerel aktör kimliğini ver. Gerçek token'ı Git'e, log'a,
  sohbet'e, komut satırı geçmişine veya AI sağlayıcısına aktarma.
- `UAP_LOCAL_AUTH_JSON` bir JSON dizisidir; her kayıt yalnızca
  `actorId` ve `sha256` alanlarını içerir. Örnek şema (gerçek değer değildir):
  `[{"actorId":"user_owner","sha256":"<64 küçük harfli hex karakter>"}]`.
- En fazla 64 aktör, en fazla 16 KiB JSON. Tekrarlanan aktör veya özet kabul
  edilmez. Aktör kimliği 1–128 güvenli karakterden oluşmalıdır.
- `UAP_ENABLE_INSECURE_DEV_AUTH=true` ve production ile beraber kullanılamaz. Örnek .env veya önceki terminal ayarında bu değer true ise Bearer modu kullanmadan önce kaldırın veya false yapın.
  Ayarın mevcut ama boş/geçersiz olması başlangıcı hata ile durdurmalıdır;
  güvensiz moda geri dönüş yapılmaz.
- İstemci `Authorization: Bearer <yerel token>` gönderir.
  `x-actor-user-id`, proxy başlıkları veya birden fazla Authorization
  varsa güvenli mod isteği reddeder. Token'ın eşleştiği aktör kullanılır.
  Workspace/room membership ve eylem izinleri hâlâ ayrı kontrol edilir.
- Statik liste başlangıçta okunur: token iptali/rotasyonu için ilgili yerel
  süreç yeni konfigürasyon ile yeniden başlatılır. Özetlerin kendisi
  token yerine kullanılmaz. Hesap, RBAC veya şifre veritabanı oluşturulmaz.

## Sunucuya bağlama
`src/platform/local-identity.ts` içinden `loadLocalIdentity` import edilip
store/manager oluşturulmadan önce bir defa çağrılır. `actorFrom(req)`
fonksiyonunda production engelinden hemen sonra
`if (localIdentity) return localIdentity.resolve(req);` ile sonuç kullanılır;
hata durumunda development header'a dönülmez. Mevcut loopback ve Host/Origin
sınırları korunur. `assertRuntimeConfiguration(env)` da
`loadLocalIdentity(env)` çağrısıyla konfigürasyonu doğrulayabilir.
Bu modül HTTP sunucusunda bağlandı; yanlış konfigürasyon store/seed/manager
oluşturulmadan önce reddedilir. Tarayıcı dashboard'unda Yerel Bearer token modu açıkça seçilir; token parola
alanına girilip Alanları yükle düğmesine basılır. GET /api/identity sonucu
aktörü sunucudan doğrular. Token modunda x-actor-user-id gönderilmez.
Token sayfa belleğinde tutulur, giriş alanı hemen temizlenir. Mod değiştirince
veya Bağlantıyı kes düğmesine basınca kimlik ve önceki kapsam temizlenir;
geç gelen yanıtlar yeni kimlikle gösterilmez. Bu işlem sunucuda zaten
başlatılmış ajan/proses işlemlerini iptal etmez ve token'ı sunucuda iptal
etmez. Sayfa yenilenince yeniden bağlanmak gerekir. Dashboard otomatik
bağlanmaz. Yerel gerçek Chromium ile sentetik Bearer giriş, alan/oda ve kişisel not/oda kaynak bağlantıları doğrulandı. Fiziksel Windows, gerçek kullanıcı hesabı ve bütün ekran okuyucu/autofill kombinasyonları doğrulanmadı; Node VM DOM ve localhost HTTP kapsamı ayrıca mevcut.

## Doğrulama
`src/tests/local-identity.test.ts` sentetik token'larla özet eşleştirme,
iki aktör, yanlış/eksik token, duplicate header, proxy ve loopback
sınırlarını, yanlış konfigürasyon ve dev/production kombinasyonlarını
doğrular. Ayrı localhost HTTP testi Node rawHeaders üzerinden duplicate ve
spoof header reddini de sınar. Gerçek hesap veya gizli veri kullanılmaz.


src/tests/local-identity-runtime.test.ts hem kaynak hem temiz derlenmiş HTTP
sunucusunda ephemeral rastgele token'larla gerçek localhost isteklerini;
missing/yanlış token, sahte aktör header, workspace izolasyonu ve üretim/host/
çakışan konfigürasyonun kalıcı store oluşturulmadan reddini test eder.
