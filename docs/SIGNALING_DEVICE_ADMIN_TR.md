# Deneysel cihaz onayı: operatör komut satırı

Bu yardımcı **yalnızca yetkili operatörün açıkça başlattığı staging cihaz
onayı/iptali** içindir. Tarayıcı/UAP uygulaması çalıştırmaz, otomatik kayıt
yapmaz, Cloudflare'a kod göndermez, ücretli hizmet başlatmaz. Yeni cihaz
pilotunun Worker tarafında zaten etkin, doğru HTTPS origin'e bağlı,
`SIGNAL_LIMIT` ve diğer gerekli bağlamlarla yapılandırılmış olması gerekir
([staging sözleşmesi](DEVICE_WORKER_STAGING_README_TR.md)). Varsayılan pilot
kapalıdır. Bu araç hesap veya insan kimliği doğrulamaz.

## Hangi veriyi hazırlamalısınız?

UAP yerel cihaz kurulum ekranı, onay bekleyen anonim cihazın **açık**
P-256 anahtar bilgisini verir. Operatör kişiden gelen JSON'u güvenilir
ayrı kanaldan ve parmak iziyle eşleştirerek kabul etmelidir. Format tam
olarak şudur; aşağıdaki değerler geçerli anahtar/depo değildir:

```json
{
  "origin": "https://your-worker-origin.example",
  "spki": "<kanonik P-256 public SPKI base64url>",
  "fingerprint": "<SPKI DER SHA-256, 64 küçük harfli hex>",
  "deviceId": null
}
```

`origin` operatörün bağımsız olarak doğruladığı Worker HTTPS origin'iyle
aynı olmalıdır (sonunda slash/path/query/fragment, kullanıcı veya parola
olmaz). `deviceId:null` henüz bağlanmamış anahtarı belirtir. Zaten
bağlı bir cihaz, başka hedef veya sadece iki alanlı Worker body'si
kabul edilmez. Özel anahtar, parola, login/AI anahtarı veya operatör
token'ı bu JSON'a konmaz. JSON tam alan, canonical SPKI/P-256, SHA-256,
boyut ve duplicate-key bakımından yeniden doğrulanır. Bu sadece anahtarın
biçimini ve parmak izi bağını doğrular; gönderen kişinin kimliğini veya
private key'in güvenli olduğu gerçeğini kanıtlamaz.

Operatörün **master** token'ı yalnızca bu güvenilir yerel terminal
sürecinin environment'ına verilir. Tarayıcıya, oda üyesine, AI modeline,
Git'e, komut satırı argümanına, URL'ye veya sohbete konulmaz.
Yetkili token 32 baytın canonical base64url biçimidir. Başka cihaz,
create grant veya public key değildir. Terminalin/sürecin işletim
sistemi tarafından güvende tutulması gerekir; environment statik master
sırrı bir OS sandbox'ı veya donanım güvenlik modülü değildir.

## Windows PowerShell (Node 22.13+ / Node 24)

Kaynak dosyadan çalışır; derleme veya yeni paket zorunluluğu yok.
Doğru Worker origin'i ve unbound public JSON'u bağımsız olarak
doğruladıktan sonra, **gerçek değeri chat'e yazmadan** şu env
değişkenlerini hazırlayın. Buradaki origin sadece yer tutucudur; kendi
güvendiğiniz tam HTTPS origin'i ile değiştirin. JSON'u tek satır halinde
girin.

```powershell
$env:SIGNALING_ORIGIN = 'https://your-worker-origin.example'
Remove-Item Env:SIGNALING_DEVICE_ID -ErrorAction SilentlyContinue
$env:SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON = Read-Host 'Unbound public identity JSON'
$secret = Read-Host 'Operator token' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
  $env:SIGNALING_OPERATOR_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  $secret.Dispose()
}
```

Önce yalnızca yerel kontrol:

```powershell
node scripts/signaling-device-admin.mjs --check-enroll --confirm-origin https://your-worker-origin.example
```

Çıktı `{"configured":true,"networkChecked":false}` ise girdi biçimi
doğrudur; Worker'a istek atılmadı, hesap/onay doğrulanmadı.
Kişiyi, public anahtarı, origin'i ve operasyonu gerçekten onayladıysanız
**ayrı komut** ile tek kayıt isteği yapın:

```powershell
node scripts/signaling-device-admin.mjs --enroll --confirm-origin https://your-worker-origin.example
```

Başarıda sadece `{"deviceId":"<32 küçük harfli hex>"}` alınır.
Bu cihaz ID'sini yalnızca onaylanan kişinin aynı local public key/origin
ekranına güvenilir kanaldan aktarın. Bu aşamada private key yerel
cihazda kalır; master token aktarılmaz. Local bind tek başına server
kaydını/aktif onayı kanıtlamaz.

Master ve enrollment verisini artık kullanmayacaksanız temizleyin:

```powershell
Remove-Item Env:SIGNALING_OPERATOR_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON -ErrorAction SilentlyContinue
```

## İptal

Yalnızca tam olarak iptal etmek istediğiniz cihaz ID'sini ve origin'i
doğrulayın. Master'ı yukarıdaki güvenli yöntemle geçici env'e verin.
Kayıt JSON'u ile iptal ID'si aynı anda gönderilemez:

```powershell
Remove-Item Env:SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON -ErrorAction SilentlyContinue
$env:SIGNALING_DEVICE_ID = Read-Host 'Iptal edilecek tam device ID'
node scripts/signaling-device-admin.mjs --check-revoke --confirm-origin https://your-worker-origin.example
```

Yerel kontrol başarılıysa ve iptal gerçekten isteniyorsa:

```powershell
node scripts/signaling-device-admin.mjs --revoke --confirm-origin https://your-worker-origin.example
```

Başarılı cevap yalnızca `{"revoked":true}` olur. Sonra master ve
device ID env'lerini kaldırın.

Bash için aynı değişkenler kullanılabilir: master'ı gizli etkileşimli
`read -r -s SIGNALING_OPERATOR_TOKEN` ile okuyup export edin;
iş bitince `unset SIGNALING_OPERATOR_TOKEN SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON SIGNALING_DEVICE_ID`
çalıştırın. Gerçek token'ı literal komut satırına yazmayın.

## Sınırlar ve belirsiz sonuçlar

- Her ağ komutu yalnızca doğrulanan HTTPS origin'e, sabit
  `POST /v1/signaling/enroll-device` (`{spki,fingerprint}`) veya
  `POST /v1/signaling/revoke-device` (`{deviceId}`) gönderir.
  Standart Node TLS doğrulaması, redirect engeli, 10 saniye deadline,
  exact 201/200 response, 2 KiB JSON cap ve duplicate-key reddi vardır.
- Check komutları hiçbir HTTP isteği yapmaz. CLI'da kullanıcıymış gibi
  kayıt, başka origin'e otomatik geçiş, scanning, yeniden deneme ve
  master/URL/JSON/error stack loglama yoktur. Normal kayıt/iptal çıktısı yalnızca
  onay ID'si veya iptal durumudur; davet komutu yalnız özel terminalde kod döndürür.
- Worker, cihazları en çok 24 saat onaylar ve kendi eşzamanlı cihaz ve
  grant kotalarını uygular. İptal edilen cihazın kaydı, pending challenge,
  kullanılmamış grant'leri kaldırılır; başka cihazlar ve önceden açılan
  odalar kapanmaz. Local forget uzak revoke değildir.
- Yanıt kaybı, timeout, 403/429, bozuk cevap veya yanlış HTTP status
  durumunda genel **başarısız veya sonucu bilinmiyor** mesajı gelir. Ağ
  isteği Worker'da gerçekleşmiş olabilir. Otomatik replay yapmayın.
  Mevcut protokol güvenli bir enrollment readback/id kurtarma endpoint'i
  sağlamaz; operatör ayrı yetkili kontrol yapmalı, gerekirse onayın
  süresinin dolmasını beklemelidir. Kayıt/iptal işlemini success olarak
  tahmin etmeyin. Check komutu uzak kayıt durumunu doğrulayamaz.
- Gerçek Cloudflare hesabı, internet/WAN, Windows runtime ve canlı site
  entegrasyonu bu yerel kanıttan çıkarılamaz; testler sentetik fixture.
  CLI kullanıcı/operatör trust boundary'sinin yerini almaz.

## Geliştirici doğrulaması

```sh
node --import tsx --test --test-concurrency=1 src/tests/signaling-device-admin.test.ts
```

Source fixture gerçek WebCrypto P-256, malformed/replay/oversize,
fixed deadline, child CLI ve fake dispatch kullanır; `dist` gerekmez.
Mevcut açıkça etkinleştirilmiş yerel Workerd fixture ile yalnız geliştirme
ortamında ayrı smoke:

```sh
npm run build
UAP_DEVICE_WORKER_FIXTURE=1 MINIFLARE_MODULE=/absolute/trusted/local/module.js node scripts/signaling-device-admin-workerd-smoke.mjs
```

Bu smoke yalnız sentetik .invalid hedefini aynı bilgisayardaki gerçek
Miniflare/Workerd SQLite DO'ya dispatch eder; gerçek internet, deploy,
Cloudflare hesabı veya ödeme yapmaz. Node 24 çalışma zamanı doğrulaması
ayrı; desteklenen uygulama Node22 unit/CLI testi gerçek Workerd sürümünün
Node22.13 uyumunu kanıtlamaz.

## Staging tek kullanımlık kayıt daveti

Mevcut ve açıkça etkinleştirilmiş staging pilot için `--check-issue-invite`
yerel doğrulama, `--issue-invite` operatör tarafından doğrulanmış public
kimliğe 10 dakikalık tek kullanımlık kayıt daveti üretir. Önceki enroll
bölümündeki `SIGNALING_ORIGIN`, `SIGNALING_OPERATOR_TOKEN` ve
`SIGNALING_DEVICE_PUBLIC_IDENTITY_JSON` kullanılır. `SIGNALING_DEVICE_ID`
ve `SIGNALING_ENROLLMENT_INVITE` boş/ayarsız olmalıdır.

```sh
node scripts/signaling-device-admin.mjs --check-issue-invite --confirm-origin https://your-worker-origin.example
node scripts/signaling-device-admin.mjs --issue-invite --confirm-origin https://your-worker-origin.example
```

Check hiçbir istek atmaz. Issue yalnız etkileşimli terminalde çalışır; çıktı
kısa ömürlü gizli davet kodudur. Paylaşılan terminal, kayıtlı oturum, shell
logu, ekran görüntüsü veya GitHub'a koymayın. Onaylanan cihaz sahibine özel
kanaldan iletin. Yakalanan yanıt kaybında yeniden göndermeyin.

İptal için doğrulanmış origin ve operatör env'leriyle public JSON/device ID
env'lerini kaldırın; `SIGNALING_ENROLLMENT_INVITE` değişkenini güvenli
etkileşimli şekilde okuyun. `--check-revoke-invite`, ardından gerekliyse
`--revoke-invite --confirm-origin https://your-worker-origin.example`.
Her iki komutta da `--confirm-origin` parametresi gerekir. İptal
yalnız kullanılmamış daveti durdurur, kayıtlı cihazı değil. Sonra ilgili env
değişkenlerini kaldırın. Gerçek canlı Worker ayarları değiştirilmez.
