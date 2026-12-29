# Deneysel P2P: güvenli kurulum ve bağlantı tanısı

Bu sayfalar iki cihaz arasında yalnız metin aktarımını gösterir. Cloudflare (kurulmuşsa) yalnız kısa ömürlü oda sinyalleşmesi için kullanılır; chat, AI sonucu, hesap/session anahtarı veya dosya gönderilmez. Mesaj kanalı ayrı WebRTC/WebCrypto katmanında şifrelenir. SDP/ICE adayları IP ve TLS fingerprint gibi ağ metadatası içerdiğinden bu tasarım, tüm metaverinin gizli kaldığı anlamına gelmez.

## Roller ve sırlar

- **Oda sahibi:** güvenilir HTTPS signaling origin'ini ve yetkili operatörden güvenli kanalla alınmış `uapg1_…` oda-create grant'ini girer. Bu kod tek bir başarılı oda oluşturur, beş dakika içinde geçerlidir, replay edilemez. UI global `SIGNALING_OPERATOR_TOKEN`'ı kabul etmez, depolamaz veya davete/signaling gövdesine koymaz.
- **Misafir:** aynı HTTPS origin'i ve oda sahibinden ayrı kanaldan gelen adresli tek kullanımlık özel daveti girer. Provisioning token'ına ihtiyaç duymaz. Davet bağlantı sırrını içerir; herkese açık sohbete/loglara koymayın.
- **Cloudflare Worker operatörü:** `SIGNALING_OPERATOR_TOKEN` değerini deployment ortamının secret binding'inde tutar; oda sahibine vermez. Sadece yetkili operatör HTTPS `/v1/signaling/grant` endpoint'ine aynı secret ile POST `{}` gönderip bir kısa ömürlü grant alır. Grant'i oda sahibine güvenli, kısa süreli kanalla iletir. Gerekirse yalnız aynı operator secret'ıyla `/v1/signaling/revoke-grant` endpoint'ine `{"grant":"uapg1_…"}` POST eder. Secret repo/config/HTML/ZIP/browser bundle içine girmez. Uygulama ham grant'i veya operator secret'ı loglamaz; HTTP provider/proxy metadata retention bu kodun dışındadır.
- **TURN sağlayıcısı:** kısa ömürlü TLS TURN url/username/credential'ı her katılımcı kendi cihazında ayrı ayrı yazar. Host UI bunu davete/signaling'e eklemez. Sayfa belleğinde yalnız bağlantı/grup ömrünce bulunur; sayfa/oda kapatılınca temizlenir. Başka cihazlara veya grup misafirlerine gizli credential kopyalanmaz.

## Yerel pilot

1. Yetkili operatör her oda-create işlemi için `/grant` çağrısıyla ayrı kod üretir; owner grant'i HTTPS Worker origin'inde UI formuna girer. İki bilgisayarda aynı, güvenilen HTTPS signaling origin'ini kullanın. Misafir davetini ayrı kanaldan verin.
2. Önce varsayılan **Yalnız yerel ağ** ile aynı makine/loopback testinde deneyin. Bu seçim STUN/TURN'e dış istek yapmaz; iki ayrı LAN/WAN cihazının bağlanacağı garantisini vermez.
3. Kendi ağınızda açıkça izin verilen STUN sağlayıcı adresiniz varsa iki cihazda da `Doğrudan + isteğe bağlı STUN / TLS TURN` seçin. STUN servisi bağlanabilir public IP adayınızı görebilir. Operatör size kısa ömürlü TLS TURN credentials verdiyse aynı cihaz modunda ayrıca ekleyin; relay kullanımı bir yedek sağlar. Yalnız TLS rölesini teşhis etmek için `Yalnız TLS TURN rölesi`ni seçin. Her grupta owner'ın aynı yerel seçim kullanılır; her misafire ayrıca kendi sağlayıcı credentials gerekir. `relay-only` başarısızsa direct'e sessiz fallback olmaz.
4. Çift cihaz sayfasında başarıyı **Şifreli oturum hazır** state'iyle doğrulayın. Mesaj gönderimi, uzaktaki kullanıcının aldığı/okuduğunu kanıtlamaz. Trio sayfasında her misafir owner ile ayrı bir şifreli çifte sahiptir; misafirler birbirine doğrudan bağlı değildir, grup anahtarı/mesh yoktur.
5. Kapatma/üyeyi çıkarma sonrası daveti tekrar kullanmayın. Yeni bağlantı için owner yeni davet üretir. Tarayıcı panosuna açıkça kopyalanan daveti kullanıcı ayrıca temizler.
6. Ana pair mesajlaşma ekranı seçili ICE yolunu yalnız `Doğrudan P2P yolu doğrulandı` veya `TURN rölesi doğrulandı (TLS/TCP/UDP)` şeklinde gösterir. Yerel/uzak adres, relay URL'si veya ICE username/password göstermez. Browser path raporu yoksa arayüz `Bağlantı yolu doğrulanamadı` yazar; bağlantı hazır olması ICE yolunun bu tarayıcıda ayrıca kanıtlandığı anlamına gelmez.

## Uzak pilot ve sınırlar

- Signaling servisini HTTPS altında operatörün tuttuğu Worker runtime secret ile kurun; önce yerel staging/controlled pilot. Owner'ın `uapg1_…` grant'i dışında bu secret'ı normal kullanıcıya/guest'e vermeyin. Cloudflare signaling IP metadatası içeren yalnız SDP/ICE verisi ve hashlenmiş capabilities taşır. Cloudflare log/backup retention ve alt-katman metadata silinmesinin mutlak garantisi yoktur.
- Kullanıcının ayrı bir sohbetten verdiği güncellemeye göre Cloudflare pilotu orada kuruldu ve anonim create isteği `403` döndürdü. Bu branch canlı ayara bağlanmadı, ayarları değiştirmedi ve yanıtı bağımsız doğrulamadı.
- Mevcut live pilotun bu yeni `/grant` API'sini desteklediği varsayılmaz. Yetkili owner deploy/review yapmadan, `uapg1_…` giren UI güncellenmemiş Worker'da çalışmaz; bu branch deployment yapmadı.
- Normal kullanıcıların platform/Cloudflare/Termux kurmadan oda açması ürün hedefidir; oda sahibine shared operator secret vermek gerekmez. Oda oluşturma **anonim değildir**: yetkili operatör her oda/create başına kısa ömürlü grant verir. Operatör provisioning'in self-service kimlik broker'ı yok; token holder'ın gerçek kişi/hesabı kanıtlanmaz. Grant'i alan kişi ilk create'i yapabilir.
- Grant `uapg1_…` biçimindedir, 5 dakika geçerlidir, yalnız bir başarılı create hakkı verir, hash olarak tutulur, room kaydıyla aynı DO SQLite transaction'ında tüketilir, replay/expiry/revoke başarısız olur. Durable DO issuance varsayılanı dakika başına en fazla 8 ve aynı anda en fazla 128 grant; create limiti ayrıca geçerlidir. `SIGNAL_LIMIT` (konfigüre edilmişse) grant/revoke/create/join isteklerini de sınırlar. Eski doğrudan operator-token create API uyumludur, ancak public UI bu token'ı kabul etmez. Ayrıntı `docs/DEC29_1200_STAGE2_PLAN_TR.md` içindedir.
- Mesajlaşma ana ekranı pair, grup ve deneysel trio artık ICE seçimini ana akışta sunar. Host-only varsayılan; her uç/cihaz kendi ICE provider/credential'ını ayrıca yapılandırır; ICE secret invite'e taşınmaz.
- Gerçek cihaz/WAN/NAT başarı, ücretsiz servis kullanımı/kota, Cloudflare canlı deployment, uzak TURN sağlayıcısı, provider'ın log/retention/credential politikası veya Windows davranışı bu kaynak ağacında doğrulanmamıştır. Yerel Chromium + local Workerd + local coturn kanıtı bunların yerine geçmez.
- İşletim sistemi güvenlik uyarılarını veya sertifika doğrulamasını kapatmayın; `turn:` UDP, host ICE, URL içine userinfo, keyfi origin path/query, uzun ömürlü credential veya gerçek hesap secret kullanmayın. UI yalnız TLS `turns:` TCP biçimini kabul eder.

## Hızlı tanı

| Belirti | Güvenli kontrol |
| --- | --- |
| Owner oda açamıyor | Origin tam HTTPS mi? `uapg1_…` kodu süresi dolmadan, daha önce kullanılmadan mı girildi? 5 dk dolduysa operatörden yeni grant alın. Operator secret'ını kullanıcı formuna yazmayın. |
| Create grant 403/429/503 alıyor | Ekran yalnız HTTP sınıfına göre güvenli yönlendirme verir; sunucu hata gövdesi/secret gösterilmez. 403'te grant ve deployed Worker/origin uyumunu, 429'da rate limit'i, 503'te Worker yapılandırmasını yetkili operatörle doğrulayın. |
| Misafir “origin eşleşmiyor” alıyor | Davet içindeki origin ile yazılan origin aynı olmalı. Daveti başka origin'e yönlendirmeyin. |
| Host-only'de aday yok / bağlanmıyor | Bu mod yalnız host adaylarını kullanır. İki uç aynı LAN'da olmalı; değilse operatörce izin verilmiş, STUN ve/veya kısa ömürlü TLS TURN'i her uçta açıkça yapılandırın. |
| TURN alanları reddediliyor | `turns:host[:port]?transport=tcp` girin. Kullanıcı/parola yazdırılabilir ASCII ve expiresAt en fazla bir saatliktir; UI bir deneme için 15 dk sınır koyar. Credential ve gerçek URL içeren ekran görüntüsü paylaşmayın. |
| TURN-only başarısız | Direct fallback yoktur. Sağlayıcıya/operatöre credential süre sonunu, TLS host/port ve ulaşılabilirliği ayrı güvenli kanalda sorun. Yeniden denemeden önce yeni geçici credential alın. |
| Oda kapandı / izin kaldırıldı | Yeni tek kullanımlık davet üretin; eski ticket/room replay edilmemelidir. Yerel ekran geçmişi oda kapanınca silinir, clipboard kopyasını ayrıca temizleyin. |

Bu arayüz bağlantı/credential tanısı için provider'a yeni başvuru yapmaz; gerçek ağ arızasını ayırt etmek her zaman mümkün değildir. Ayrıntılı browser stats'tan IP, host, URL veya credential çıkarmayın. UI yalnız `stun:` hostname/port girdisini kabul eder; TLS TURN için yalnız `turns:` TCP.
