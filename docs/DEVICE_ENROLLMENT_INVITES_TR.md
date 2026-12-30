# Tek kullanımlık cihaz daveti (deneysel staging pilot)

Bu sözleşme kullanıcının global operatör anahtarını görmeden kendi cihazını onaylatıp daha sonra mevcut imzalı oda açma grant akışını kullanabilmesi için bir **operatör onaylı** ilk bağlantı adımıdır. Herkese açık anonim oda açma, hesap sistemi, kimlik doğrulamalı kullanıcı kaydı veya yeni Worker kurulumu değildir.

Mevcut staging kapısı aynen geçerlidir: `SIGNALING_DEVICE_PILOT=staging`, tam eşleşen kanonik HTTPS `SIGNALING_DEVICE_ORIGIN`, yapılandırılmış operatör anahtarı ve `SIGNAL_LIMIT` kenar sınırı. Varsayılan durumda yollar kapalıdır. Canlı dağıtım, DNS, Worker yapılandırması veya gizli anahtar değişikliği bu çalışmanın parçası değildir.

## Akış ve sözleşme

1. Kullanıcının cihazı yerel, dışa aktarılamayan P-256 imza anahtarı oluşturur. Her cihazın güvenilen operatöre yalnızca **public key fingerprint** bilgisini iletmesi gerekir. Operatör doğru kişi/cihazın parmak izini harici güvenli bir yöntemle doğrulamalıdır.
2. Operatör tam Worker HTTPS kaynağında `POST /v1/signaling/issue-device-invite`, operatör Bearer kimliği ve tam JSON `{"fingerprint":"<64 küçük harf hex>"}` gönderir. Yanıt 201: `{"invitation":"uapi1_<43 karakter kanonik base64url>","expiresAt":<ms>}`. Davet 10 dakika geçerlidir, bir kez kullanılabilir ve önceden onaylanan tek public key'e bağlıdır. Sadece kullanıcıya güvenli kanaldan iletilir.
3. Cihaz, mevcut proof primitive'inin `signDeviceEnrollmentInvite(privateKey, expectedOrigin, invitation, fingerprint)` yöntemini çağırır. İmza, alan ayrımlı `["uap-device-enrollment-invite-v1","enroll-device",origin,fingerprint,sha256(invitation)]` kanonik JSON UTF-8 verisine ECDSA P-256/SHA-256 ile atılır. Kod, global operatör anahtarı veya oda açma grant'i değildir.
4. Cihaz `POST /v1/signaling/redeem-device-invite` yoluna daveti Bearer olarak, tam JSON `{"spki":"<kanonik P-256 SPKI base64url>","fingerprint":"<aynı hex>","signature":"<kanonik 64-byte imza base64url>"}` gönderir. İmza ve fingerprint doğrulanır; davetin durumu, sona erme zamanı, origin ve cihaz kapasitesi tekrar atomik olarak kontrol edilir. Tek işlemde yeni kayıt ve davet tüketimi kaydedilir. 201 yanıtı yalnızca `{"deviceId":"<32 küçük harf hex>"}` içerir. Cihaz kimliği tek başına yetkilendirme değildir; takip eden grant çağrıları aynı özel anahtarla imzalanır.
5. Kullanıcının cihazı bu cihaz kimliğiyle mevcut `device-challenge` / `device-grant` yollarını kullanır. Mevcut grant ve oda açma kısıtları korunur; davet doğrudan oda açamaz.
6. Operatör `POST /v1/signaling/revoke-device-invite`, operatör Bearer'ı ve tam JSON `{"invitation":"<davet>"}` ile kullanılmamış daveti iptal edebilir. Yanıt 200 `{"ok":true}`; mevcut olmayan veya zaten tüketilmiş davet hakkında ayrı bilgi vermez. Oluşturulmuş cihazı iptal etmek için normal `revoke-device` gerekir. Bir cihazın doğrudan operatör tarafından kaydedilmesi veya iptali, aynı parmak izine ait bekleyen davetleri devre dışı bırakır.

İstekler yalnızca HTTPS POST, tam origin ve sabit yollarla çalışır. Query string, token içeren URL, farklı alanlar, iç içe JSON ve tekrar eden (kaçış karakterleriyle gizlenmiş dahil) alan adları reddedilir. Davetin ham değeri ve imza loglanmamalı, paylaşım ekranında saklanmamalı ve cihaz hesabında kalıcı olarak tutulmamalıdır.

## Limitler, gizlilik ve hata durumları

- Azami 8 aktif davet (ve mevcut 8 onaylı cihaz sınırı); son 60 saniyede 2, son 1 saatte 6, son 24 saatte 24 davet çıkarılabilir. Kullanılmış/iptal/sona ermiş davetler bu sayımı sıfırlamaz.
- Eşleşen geçerli davet için 5 kalıcı proof deneme hakkı; yanlış imzalı denemeler de sayılır. Biçimsiz, yanlış fingerprint veya bilinmeyen token yeni kayıt oluşturmaz. Kenar IP sınırı ve mevcut istek paralellik/sıklık sınırları ayrıca uygulanır; bunlar genel DDoS savunması değildir.
- Yerel Durable Object kayıtları davetin SHA-256 hash'i, hedef HTTPS origin, public fingerprint, süreler, deneme adedi ve durumunu içerir; ham davet, özel anahtar, imza, mesaj veya AI hesabı saklanmaz. Kota geçmişi 24 saatlik kayan pencere boyunca saklanır, sonra alarm/temizleme ile silinir. Platform yedeklerinde/PITR'da eski kayıtların fiziksel olarak silinmesi garanti edilmez.
- Tüketilmiş, iptal edilmiş, süresi dolmuş, yanlış fingerprint'li ya da geçersiz imzalı davet reddedilir. Kota 429, bozuk depolama/konfigürasyon 503 döndürebilir. Yanıt hata gövdeleri genel ve gizli veri içermez.
- Yerel /device-setup ekranında güvenilir origin onayı, yerel public kimlik çıktısı, maskelenmiş tek kullanımlık davet girişi ve açıkça başlatılan kayıt işlemi bulunur. Oda grant'i bundan sonraki ayrı kullanıcı eylemidir. Otomatik yeniden istek/kurtarma yapılmamalıdır. Yanıt kaybolduğunda tüketim ve cihaz kaydı gerçekleşmiş olabilir; ikinci istek cihazı yeniden kaydetmez. Cihaz kimliğini kayıp yanıttan sonra güvenli geri alma bu sürümde bulunmaz; mevcut onay süresi 24 saattir.
- Üretim hesabı, gerçek WAN, cihazlar arası TURN/WebRTC veya canlı Cloudflare dağıtımı test edilmedi. İçerik sadece yerel sentetik Workerd/SQLite DO testleriyle doğrulanmaktadır.

## Yerel ekran ve operatör komutu

Kullanıcı yerel uygulamada `/device-setup` ekranından staging Worker origin'ini
doğrular, kendi cihaz anahtarını oluşturur ve public kimlik JSON'unu güvenilen
operatöre iletir. Operatör bu kimliği bağımsız doğrular ve mevcut operatör
anahtarı ile şu komutları kullanabilir:

```sh
node scripts/signaling-device-admin.mjs --check-issue-invite --confirm-origin https://your-worker-origin.example
node scripts/signaling-device-admin.mjs --issue-invite --confirm-origin https://your-worker-origin.example
```

İkinci komut yalnız özel etkileşimli terminalde çalışır; üretilen kodu yalnız
onaylanan cihaza güvenli biçimde iletin. Kullanıcı aynı yerel tarayıcıda
davet kodunu girer ve kaydı başlatır. Ağ sonucu belirsizse tekrar basılmaz:
operatör güvenli ayrı kontrol yapar, cihaz ID'si tahmin edilmez. Ayrıntılar
[SIGNALING_DEVICE_ADMIN_TR.md](SIGNALING_DEVICE_ADMIN_TR.md).

Onaylı cihaz ile grup odasındaki her bağımsız misafir için ayrı kısa kod ve açık davet oluşturma akışı: [PEER_OWNER_GROUP_TR.md](PEER_OWNER_GROUP_TR.md).
