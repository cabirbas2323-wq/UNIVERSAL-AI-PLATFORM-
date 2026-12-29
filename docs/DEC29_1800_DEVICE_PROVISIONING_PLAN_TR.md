# Cihaz onayı ve normal oda sahibi — tehdit modeli / karar

**Başlangıç:** `9d4acc61d027c7e608d1f666b3c9ba99f6e06205` (`dot/dec29-1200`)

## Mevcut güven sınırı

- Worker yalnız operator-only `/grant` ve `/revoke-grant` ile 5 dakika geçerli, bir başarılı create hakkı olan `uapg1_…` bearer verir. Grant hash-only saklanır, tüketim room create ile aynı atomic transaction içindedir; expiry/replay/revoke ve issue/audit bütçeleri vardır.
- `SIGNALING_OPERATOR_TOKEN` yalnız Worker/admin tarafında kalır. Public UI bunu reddeder. Eski doğrudan operator-token create API'si geriye uyumludur.
- Projede Worker owner-account/user mapping'i, production login provider'ı, cihaz kayıt tablosu, admin enrollment UI'si veya kullanıcı kurtarma/recovery authority'si yoktur. Browser `Origin`, IP, device label veya yalnızca `deviceId` insan kimliği kanıtı değildir.

## Tehditler

1. **Self-registration:** Herkese public key/device ID kaydetme izni vermek, grant endpoint'ini korusa bile hesap açmadan oda oluşturma iznine dönüşür. IP/rate limit abuse riskini azaltır; kimin yetkili olduğunu belirlemez.
2. **Bearer/device theft:** Mevcut room-create grant'i 5 dakika içinde ilk kullanan bearer için geçerlidir. Kalıcı device private key çalınırsa attacker, revoke edilene ve quota dolana kadar yeni grant isteyebilir.
3. **Replay/race:** İmzalı proof veya challenge tekrar kullanılırsa iki grant çıkar. Proof challenge tek kullanımlı, kısa TTL'li olmalı ve tüketim ile device/global quota ve yeni scoped grant aynı DO transaction'ında yazılmalıdır.
4. **Operator/key lifecycle:** Enrollment, revoke, key rotation ve kaybolan cihaz kurtarma sahibi yoksa hesap sahipliği taklidi veya kilitlenme doğurabilir. Browser non-extractable key dahi aynı-origin XSS/compromised browser kullanımını engellemez.
5. **Abuse/cost:** Per-device limit tek başına yetmez; yeni endpoint global/edge limit, cihaz başına saat/gün bütçesi, toplam cihaz sayısı, hata redaction ve hash-only bounded audit ister. Limiter fatura/DDoS garantisi değildir.

## Minimum güvenli tasarım

Operatör onayıyla **cihaz** güveni (insan hesabı iddiası olmadan):

1. Tarayıcı, yalnız worker origin'i için ECDSA P-256 key pair üretir; private `CryptoKey` non-extractable olur ve `localStorage` yerine origin-scoped IndexedDB'ye yazılır. Dışarı yalnız canonical public SPKI/fingerprint çıkar.
2. Yetkili operator public key'i güvenilir ayrı kanaldan onaylayıp Worker'a operator-only enroll eder. Worker random `deviceId` döndürür. Owner deviceId alır, master secret almaz. Enrollment akışı olmayan public create/register endpoint'i olmaz.
3. Grant isteğinden önce Worker 60 saniye TTL'li random challenge verir. Cihaz domain-separated canonical mesajı (`origin`, `deviceId`, challenge, expiry, `create` action) imzalar. Worker signature'ı kayıtlı public key ile doğrular; unknown key, invalid signature, stale/consumed challenge aynı genel ret davranışı verir.
4. Başarılı proof ile DO tek transaction içinde challenge'ı tüketir, device hourly/daily counter ve global budget'ı artırır, mevcut formatta 5 dakika geçerli tek-create grant'i hash-only yazar. Mevcut create endpoint'i aynen atomic tüketir. Public room create hiçbir zaman anonymous olmaz.
5. Operator-only device revoke pending challenges ve o cihaza bağlı kullanılmamış grants'ı iptal eder; key rotation yeni enrollment ile yapılır. Audit en fazla 24 saat/256 hash-only event'tir. Edge rate limit challenge ve proof routes'ı da kapsar.

## Bu aşamada kod kararı

Operator'ın **hangi insanı/cihazı** onaylayacağı, cihaz başına limit/kurum kotası, kayıp cihaz recovery'si ve enrollment UI/kanalı belirlenmeden Worker'a key registration/proof endpoint'i eklemek güvenli minimum değildir; endpoint tek başına yetkilendirme politikasını icat eder. Yalnız signature helper veya key store eklemek de çalışır owner akışı vermez. Bu yüzden device enrollment bu commit'te uygulanmıyor; önce ürün sahibi/operatör bu dört politikayı belirlemeli ve staging release sahibi ayrı deploy onayı vermelidir. Mevcut `/grant` pilotu korunur.

## Stage 7 tarihsel P2P UX dilimi (sonraki güncellemeler ayrı)

Pair ekranı seçili ICE yolunu kaba ve adres içermeyen biçimde gösteriyor; trio satırları artık her bağımsız pair için `Doğrudan P2P`, `TURN rölesi (TLS/TCP/UDP)` veya `Bağlantı yolu doğrulanamadı` gösteriyor. ICE stats gözlemi bir saniyede sınırlıdır, readiness'i bekletmez ve geç gelen sonucu kapatılmış/değişmiş bağlantıya yazmaz. IP, URL, candidate, TURN credential, davet veya mesaj gösterilmez. Bu tarihsel commit grup ekranını değiştirmedi. Sonraki Stage9 ve birleşik 29 Aralık yerel doğrulamasında grup per-peer ICE tanısı ve yerel TLS TURN test edildi. WAN veya canlı deployment başarısı iddia edilmez.

## Doğrulama sınırı

Bu kod tabanında seçili ICE özetleyicisinin candidate-pair sınıflandırması ve geciken stats davranışı unit testleriyle doğrulanır; trio sayfasının kaynak/build HTTP serve ve CSP/route sınırları test edilir. Bu küçük dilimde gerçek browser trio kurulumu, gerçek TURN servisi, iki cihaz/WAN veya Cloudflare pilotu çalıştırılmadı. Parent thread ayrı Workerd/browser fixture uyarlaması yürütüyor; bu dilim onun üç smoke scriptini değiştirmedi.

## Yerel proof primitive (yetkilendirme/deployment değil)

`src/collaboration/device-provisioning-proof.ts` operator-onaylı cihaz için kullanılması değerlendirilen ayrık P-256 WebCrypto proof primitive'idir: canonical SPKI public-key fingerprint, nonextractable private key, origin/device ID/nonce/action/expiry bağlı domain-separated imza, tam alan/canonical encoding ve yanlış key/yanlış scope kontrolü. Yerel sentetik Node testlerinde imza doğrulanır. İmza doğrulaması tek başına oda açma yetkisi değildir; aynı proof tekrar matematiksel olarak doğrulanabilir, bu nedenle gerçek Worker'ın kaydedilmiş nonce'u ve onaylı enrollment'ı aynı atomic transaction'da kontrol edip tek kullanımlı tüketmesi zorunludur. Bu modül endpoint, kayıt tablosu, client key persistence, grant creation veya Cloudflare deployment eklemez. Kullanıcının mevcut pilotu değiştirilmedi.


[Operator-onaylı staging uygulama planı](DEVICE_ENROLLMENT_PILOT_PLAN_TR.md) mevcut Worker grant state ve atomik challenge tüketimi etrafında önerilen sonraki adımı tanımlar. Gerçek yerel Chromium nonextractable P-256 ile canonical challenge imzalama, Node WebCrypto'da exact scope doğrulaması ve yanlış cihaz/origin/expiry reddi ayrıca izole browser fixture'da doğrulandı. Bu hâlâ enrollment ya da grant issuance değildir.
