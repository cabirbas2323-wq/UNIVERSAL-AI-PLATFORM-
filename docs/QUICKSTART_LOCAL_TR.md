# Universal AI Platform · yerel hızlı başlangıç (Windows / Linux / macOS)

**Bu bir yerel geliştirme önizlemesidir.** Hazır Windows .exe veya üretim
kurulumu, doğrulanmış internet üzerinden P2P, gerçek AI hesabı kurulumu ve
OS sandbox'ı değildir. Başlatıcı yalnız loopback'e bağlanır; başka cihazın
localhost'una veya genel internete sunucu açmaz.

Windows'ta Node/Bun kurmadan başlamak için `UAP-Windows-x64-Portable.zip`
paketini indirin, yeni klasöre çıkarın ve `Start-UAP-Portable.cmd` dosyasını
açın. Portable paket ayrıntıları kaynak depoda `docs/WINDOWS_PORTABLE_SETUP_TR.md`
dosyasındadır.
Menüden geçici demo ya da mevcut/yeni profili seçin; tarayıcı açılışı
isteğe bağlıdır. Aşağıdaki kaynak adımları Node.js ve Bun gerektirir.

Bağımlılık kurulumundan sonra seçenekli yerel başlatma rehberi için Windows'ta
Start-UAP-Setup.cmd, Linux/macOS'ta sh Start-UAP-Setup.sh kullanabilirsiniz.
Ayrıntılar: [Yerel kurulum sihirbazı](LOCAL_SETUP_GUIDE_TR.md).
Temiz staged önizleme paketinde sihirbazın ayrı 4. seçeneği,
mevcut Bun ile kilitli bağımlılıkları açık onaydan sonra kurabilir; kaynak
paketinde bu seçenek yoktur. Otomatik profil/token/sunucu açılmaz.

## 1. İlk kurulum

Güvenilir yayıncıdan genel **staged yerel önizleme** paketi aldıysanız
[önizleme rehberini](PREBUILT_PREVIEW_TR.md) kullanın: hedef işletim sisteminde
kendi kilitli bağımlılıklarınızı kurarsınız, kaynak derleme adımını atlayabilirsiniz.
Bu staged paket Windows portable ZIP'inden farklıdır ve kendi başına `.exe`
kurucusu veya taşınabilir `node_modules` paketi değildir.

Kendi bilgisayarındaki güvenilir kaynak ZIP'ini ayrı bir klasöre çıkar.
PowerShell (Windows) veya terminalde **package.json ve scripts/** bulunan
kaynak kökünü aç. Önceki kurulumu üzerine yazma. Başlatıcı hataları için sabit [tanı kategorileri](LOCAL_LAUNCH_DIAGNOSTICS_TR.md) vardır; hesabın/tokenın veya ham ortam verisinin loglanması gerekmez. Yayımlayan kişi ZIP için
SHA-256 özeti verdiyse arşivi çıkarmadan önce karşılaştır. Windows'ta:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\INDIRDIGIN-DOSYA.zip'
```

Dosya adını kendi indirdiğin arşivin adıyla değiştir. Sonucu yalnız aynı
sürümün güvenilir kaynakta yayımlanmış SHA-256 değeriyle karşılaştır; farklı
özet veya bilinmeyen kaynağı çalıştırma. Özet eşleşmesi yayın sahibinin
güvenilir olduğunun veya uygulamanın güvenli olduğunun tek başına kanıtı değildir.

```text
node --version
bun --version
bun install --frozen-lockfile
npm run build
```

Node.js **22.13.0 veya üstü** (22/24 için test matrisi) ve lockfile ile uyumlu
Bun kurulmalıdır. Bu komutlar kullanıcının bilinçli kurulum/derleme adımlarıdır.
Başlatıcı kendisi paket indirmez, yüklemez, yükseltmez, shell komutu
çalıştırmaz veya AI hesabına giriş yapmaz. Kaynak güncellendiğinde yeniden
frozen install (gerekliyse) ve build çalıştır; ön kontrol eski bir derlemenin
güncel kaynakla aynı olduğunu kanıtlamaz.

## İsteğe bağlı: normal tarayıcıda aç

Kurulumdan sonra tarayıcı adresini elle açmak yerine, kendi bilgisayarınızın
etkileşimli terminalinde açıkça şu seçeneği kullanabilirsiniz:

```text
node scripts/launch-local.mjs --temporary-owner --open-browser
```

Kalıcı yerel sahip profiliniz varsa mevcut `--profile DIZIN` komutuna
`--open-browser` ekleyebilirsiniz. Varsayılan başlatıcılar ve kurulum sihirbazı
eskisi gibi tarayıcıyı kendiliğinden açmaz. Bu seçenek yalnız sunucu gerçekten
127.0.0.1 üzerinde dinlemeye başladığında gerçek portunu, normal sistem
tarayıcısı/URL işleyicisine tek seferlik açma isteği olarak iletir.
`--port 0` gerçek tahsis edilen portu kullanır. Token, profil yolu veya AI
hesap bilgisi URL'ye/başlatılan işleyiciye aktarılmaz; Bearer'ı yalnız yerel
parola alanına yine kendiniz girersiniz.

Grafik oturumu olmayan Linux, yönlendirilmiş terminal çıktısı, IPv6 loopback,
desteklenmeyen platform veya işleyici hatasında gerçek **listening on**
adresini kendiniz açın. `--check` hiçbir tarayıcı veya sunucu başlatmaz.
İşleyicinin çalıştırılması pencerenin gerçekten açıldığı anlamına gelmez.
Normal tarayıcı mevcut kullanıcı profilini ve ayarlarını kullanabilir; bu
özellik bir tarayıcı sandbox'ı, özel pencere veya native .exe değildir.
Tarayıcı sekmesini kapatmak UAP sunucusunu kapatmaz. İş bitince terminalde
Ctrl+C; UAP mevcut tarayıcı işlemlerini kapatmaya çalışmaz. Windows/macOS
işleyicileri fiziksel cihazda doğrulanmamıştır.

## 2. İlk kez dene: tek çalıştırmaya özel yerel Bearer (önerilen demo)

Güvenilir kendi bilgisayarının etkileşimli terminalinde, önceden
UAP_LOCAL_AUTH_JSON ya da güvensiz geliştirme modu ayarlamadıysan:

İlk kurulum/derleme tamamlandıktan sonra Windows'ta kaynak kökündeki
Start-UAP-Preview.cmd dosyasına çift tıklayabilir, Linux/macOS'ta kendi
terminalinden sh Start-UAP-Preview.sh çalıştırabilirsin. Bu küçük sarmalayıcılar
aynı açık temporary-owner memory demosunu çalıştırır; Node/Bun yüklemez,
kaynakları derlemez, tarayıcıya otomatik token göndermez, internete deploy
etmez. POSIX sarmalayıcı izole fixture'da doğrulandı. GitHub Actions üzerindeki
Windows Node 22 ve 24 testlerinde üç .cmd sarmalayıcısı, boşluk ve Türkçe
karakter içeren geçici klasörde doğru giriş/argümanlarla yalnız fixture
çalıştırdı. Bu fiziksel Windows çift tıklama veya gerçek tarayıcı/AI
kurulumu testi değildir; bir .exe de değildir.


~~~text
node scripts/launch-local.mjs --check --temporary-owner
node scripts/launch-local.mjs --temporary-owner
~~~

İlk komut hiçbir token göstermez, ağ dinleyicisi veya DB açmaz. İkinci
komut yalnız bu çalıştırmaya özel rastgele yerel Bearer tokenı üretir ve
kendi terminalinde bir defa gösterir; varsayılan aktör user_owner, veri
**geçici memory** olur. Terminalin gerçek listening on adresini tarayıcıda
aç, Yerel Bearer modunu seç ve sadece yerel parola alanına tokenı gir.
Tokenı chat, Git, URL, ekran görüntüsü veya log ile paylaşma. Yönlendirilmiş
stdout/TTY olmayan çalıştırmada yeni token gösterilmez; başlatma reddedilir.
Aynı OS hesabından terminal kaydı, pano veya bellek erişimine karşı mutlak
koruma yoktur. İş bitince Ctrl+C, token yenilemek için tekrar başlat.
Bu AI hesabı, Cloudflare secret, kalıcı yerel SQLite kimliği veya üretim
auth değildir. Kalıcı işler için aşağıdaki önceden yapılandırılmış yerel
Bearer yolunu kullan; geçici sahip mevcut veritabanını açmaz.

### Alternatif: Geçici ve bilinçli güvensiz geliştirme modu

```text
node scripts/launch-local.mjs --check --dev --memory
node scripts/launch-local.mjs --dev --memory
```

İlk komut yalnız Node, bağımlılık, derleme ve kimlik konfigürasyonunu kontrol
eder. Ana arayüz, mesajlaşma kaynakları ve derlenmiş tarayıcı modüllerinin
eksik/boş olup olmadığını da denetler. Sunucuyu/DB'yi açmaz veya portu ayırmaz. İkinci komut, geçici bellekte
yerel runtime'ı başlatır. Terminalin **listening on** satırındaki gerçek
adresi kendi tarayıcında aç (varsayılan http://127.0.0.1:3000). Panelde açıkça
geliştirme kimliği modunu ve varsayılan `user_owner` aktörünü seçip alanları
yükle. Bu aktör, doğrulanmış gerçek kişi veya AI hesabı değildir.

`--dev` gerçek kimlik doğrulama **değildir**; yalnız kendi cihazındaki izole
denemede kullan. LAN, internet, tünel/reverse proxy veya güvenilmeyen yerel
süreçlere açma. `--memory` ile yerel durum süreç kapanınca kaybolur. Kalıcı
yerel veriye ihtiyaç olduğunda ve güvenilir konum seçtiğinde `--memory`
seçeneğini kullanma (varsayılan yerel SQLite); önceki veri dosyalarını silme.
Ajanlar başlatılırsa OS hesabının yetkilerini taşıyabilir: yeni uygulama
başlatıcısı bunları sandbox'lamaz.

### İlk çalışma alanınızı açın

Yerel bağlantı doğrulandıktan sonra **Ana Ekran → İlk çalışma odanızı oluşturun**
ile yalnız çalışma alanının adını yazın. Ana ekrana dönüp **İlk alt odanızı
oluşturun** ile bir çalışma odası ekleyin. Bu işlemler AI hesabı açmaz, AI
başlatmaz, P2P daveti veya araç izni oluşturmaz. Hiç çalışma alanınız yoksa
**Odalar → Hazır odalar** bölümünden bir şablon da seçebilirsiniz. Önce adını
verdiğiniz boş çalışma alanı oluşturulur; ardından hangi alt odaların
ekleneceğini ayrı bir pencerede onaylarsınız. İkinci adımı iptal ederseniz
boş çalışma alanı kalır, alt oda veya AI oluşturulmaz. Mevcut bir çalışma
alanına hazır oda eklemek için düzenleme yetkisi gerekir. İlk oluşturma yanıtı
doğrulanamadığında şablon otomatik başlatılmaz; **Yenile** ile mevcut durumu
kontrol edin. AI bağlamak isterseniz
alt odanın üç noktalı menüsünden **AI Ekle**'yi seçin: yapılandırma kaydı
ve kendi kurulu sağlayıcınızı başlatma ayrı işlemlerdir. Kayıt oluşturma
cevabı doğrulanamıyorsa **AI Ekle → Kaydı kontrol et** ile aynı kayıt
kimliğini salt okunur sorgulayın. Önceki POST yeniden gönderilmez. Kayıt
bulunmazsa gecikmiş işlemin olmadığı kanıtlanamaz; **Bu denemeyi bırak**
yalnızca açık onayla ayrı bir yeni kayıt oluşturmaya izin verir. Kontrol
bilgisi bu sayfa ve bağlı yerel kimlik açıkken bellektedir, tarayıcı
yeniden açıldığında veya kimlik değiştirildiğinde korunmaz. Böyle bir
durumda yeniden kayıt eklemeden önce mevcut oda listesini kontrol edin.
Bu akış AI süreci başlatmaz veya başka cihazla paylaşım yapmaz.
Ana Ekran'da **Yerel sağlayıcı oturum kayıtları → Yönet** veya
sağlayıcı kartındaki **Oturumları gör** ile ayarlara gitmeden seçili
çalışma alanının alt odalarını inceleyebilirsiniz. Alt oda seçip
**Oturumları getir** düğmesine basın. Sağlayıcı ve durum filtreleri
okunan yerel kayıtlar üzerinde çalışır; diğer oda üyelerinin oturum
etiketleri bu listede gösterilmez. **Odayı aç** yalnız odayı açar,
**Oturumu aç** kendi seçtiğiniz kaydı yeniden doğrulayıp oda yönetimine
götürür. Kullanıcı ayrıca başlatmadıkça sağlayıcı çalışmaz. Buradaki
durumlar yerel oturum kayıtlarıdır, hesap veya kurulum doğrulaması değildir.

## 3. Kalıcı yerel sahip profili (yeni ve ayrı)

Tek bir yerel sahip için elle JSON yazmadan yerel SQLite kullanabilirsin.
Bu işlem kendi bilgisayarındaki güvenilir, yerel, özel dizinde yapılır.
Kaynak kodundan **ayrı**, henüz bulunmayan bir profil dizini seç. Örneğin
Windows PowerShell (Belgeler altındaki senkronize/ağ klasörleri yerine
kendi yerel ve güvenilir kullanıcı dizinini seç):

```powershell
$profil = Join-Path $env:USERPROFILE "UAP-Local-Profile"
node scripts/local-owner-profile.mjs --init "$profil"
node scripts/launch-local.mjs --check --profile "$profil"
node scripts/launch-local.mjs --profile "$profil"
```

Linux/macOS terminaline örnek (kendi yerel ve güvenilir HOME dizininde):

```sh
profil="$HOME/UAP-Local-Profile"
node scripts/local-owner-profile.mjs --init "$profil"
node scripts/launch-local.mjs --check --profile "$profil"
node scripts/launch-local.mjs --profile "$profil"
```

- `--init` yalnız etkileşimli terminalde, yeni bir profil dizini yaratır.
  Var olan dizini, eski kimliği, veritabanını veya dosyaları değiştirmez.
  Tokenı yalnız bir defa gösterir; kendi güvenli yerel parola kasana kaydet.
  Token geri gösterilmez, unutulan token için otomatik kurtarma/rotasyon yoktur.
- Profilde yalnız `owner-auth.json` içerisinde tokenın SHA-256 özeti kayıtlıdır;
  başlatıldığında aynı dizinde `workspace.sqlite` kullanılır. ACP/MCP yerel
  çalışma kökü o profilin `workspaces` alt dizinidir. Veriler bu ayrı profilde
  kalır, eski varsayılan UAP veritabanı otomatik taşınmaz veya açılmaz.
- `--check --profile` profil kimlik dosyasını ve başlatma gereksinimlerini okur;
  SQLite DB'yi açmaz ve bütünlük/şema kontrolü yapmaz. DB sağlığını ayrıca
  doğrulamak için [offline profil yedekleme kılavuzundaki](SQLITE_SNAPSHOT_TR.md)
  `validate` komutunu kullan. Bu kontrol DB oluşturmaz veya değiştirmez.
  Başlatırken URL'yi terminalden al; Yerel Bearer modunda kendi tokenını gir.
  Sonraki açılışlarda sadece `--profile "$profil"` kullan. Aynı anda aynı profili
  birden fazla süreçle açma.
- Hazır `UAP_LOCAL_AUTH_JSON`, `UAP_DB_PATH`, `UAP_WORKSPACE_ROOT`,
  `UAP_STORAGE`, `--memory`, `--dev` veya `--temporary-owner` ile birleştirme.
  Güvensiz moda otomatik dönülmez.
- Bu profil internet hesabı, Cloudflare kimliği, OS sandbox'ı, şifre kasası
  veya aynı OS kullanıcısındaki kötü niyetli sürece karşı güvenlik değildir.
  Dizin yerelliğini ve güvenilirliğini kendin doğrula; ağ diski, senkronize
  klasör, paylaşılan/başkasının yazabildiği konum kullanma. POSIX'te 0700 dizin,
  0600 kimlik dosyası doğrulanır; Windows ACL davranışı doğrulanmadı ve bu
  önizleme fiziksel yerellik veya her türlü yarışa karşı kesin garanti vermez.
  Kayıp token geri gösterilemez; eski verileri silme. Token özeti eski profilde
  saklandığı için kurtarma, yalnız offline `local-profile-snapshot.mjs`
  yordamıyla veritabanını yeni, ayrı ve boş profile kopyalayarak yapılabilir.
  Bu işlem yeni profil/token oluşturur; token, yerel dosyalar, AI/MCP hesapları
  veya çalışan süreçler yedekten taşınmaz. Var olan profile veya yedek dosyasına
  yazılmaz. Adımlar için [yedekleme ve yeni profil kurtarma](SQLITE_SNAPSHOT_TR.md)
  bölümünü kullan.

Yerel doğrulama: POSIX PTY ve iki ayrı gerçek SQLite runtime açılışıyla
ilk token oluşturma, ön kontrolün DB açmaması, 401/200 kimlik kontrolü,
eşzamanlı ikinci yazıcının reddi, kalıcı çalışma alanı ve temiz kapanma sınandı.
Ayrıca gerçek Chromium sentetik profille Bearer girişinde token alanının
temizlenmesi, local/session storage'a yazılmaması, normal ana/alt oda
oluşturma ve ayrı yeniden başlatmada iki kaydın tekrar görülmesi doğrulandı.
Windows native, gerçek AI ve dış ağ bu senaryoda doğrulanmadı.

Ayrı DB yedeği ve yeni profil içine güvenli, üstüne yazmayan geri yükleme
için [yerel profil yedekleme kılavuzuna](SQLITE_SNAPSHOT_TR.md) bak.
Yedek bearer tokenı veya çalışma dosyalarını içermez; ancak DB'deki özel
mesajları içerebileceği için yalnız kendi güvenilir yerel konumunda tut.

### Alternatif: elle yapılandırılmış yerel Bearer kimliği

[Yerel Bearer kimliği](LOCAL_BEARER_IDENTITY_TR.md) deneysel,
aynı bilgisayardaki API için kimliği ayrı tutar. Sunucuya **ham token değil,
yalnız SHA-256 özeti** ve aktör adı ver. Token'ı güvenli, yerel
istemci/şifre kasasında koru; Git, chat, log, URL veya komut geçmişine yazma.

Windows PowerShell'de ilk kez kendi varsayılan yerel aktörün için rastgele
token oluşturmanın bir yolu (yalnız kendi güvenilir terminalinde):

```powershell
$random = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($random) } finally { $rng.Dispose() }
$uapToken = [Convert]::ToBase64String($random).TrimEnd('=').Replace('+','-').Replace('/','_')
$sha = [System.Security.Cryptography.SHA256]::Create()
try {
    $fingerprint = [BitConverter]::ToString(
        $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($uapToken))
    ).Replace('-','').ToLowerInvariant()
} finally { $sha.Dispose() }
$env:UAP_LOCAL_AUTH_JSON = ConvertTo-Json -Compress -InputObject @(
    @{ actorId = 'user_owner'; sha256 = $fingerprint }
)
$env:UAP_ENABLE_INSECURE_DEV_AUTH = 'false'
node scripts/launch-local.mjs --check
```

Bu örnek secret'ı stdout'a veya komut satırı argümanına yazmaz. Token
`$uapToken` değişkeninde, o PowerShell oturumunun belleğindedir. Yetkili
yerel istemciye güvenli biçimde aktar; örneğin kendin açıkça kullanmak
istersen, **pano geçmişi ve eşitleme kapalıyken** `Set-Clipboard -Value $uapToken`
ile geçici olarak kopyala. Pano kopyasını hemen kullanım sonrasında yerel
olarak temizle; pano geçmişi açıksa geçmiş kopyaları da ayrıca temizlemek
gerekebilir. Ekran görüntüsü veya ekran paylaşımı yapma. Bu elle yapılandırılmış başlatma yolu token
üretmez, göstermez, saklamaz ve panoya yazmaz.

```powershell
node scripts/launch-local.mjs
```

Tarayıcı dashboard'unda **Yerel Bearer** modunu seç: token'ı parola alanına
girip alanları yükle. Bu modda `--dev` kullanma. `UAP_LOCAL_AUTH_JSON`
geçersiz/boşsa veya güvensiz kimlik de açıksa başlatıcı durur.
Yerel Bearer bile üretim kimliği veya aynı OS hesabından belleğe/işleme
erişime karşı güvenlik garantisi olmaz. Token'ı değiştirmek için runtime'ı
kapatıp yeni fingerprint ile yeniden başlat. İş bitince PowerShell'deki
token değişkenini kaldır (belleğin güvenli silinmesi garantisi değildir).

## 4. Başlatıcı ve sorun giderme

- `node scripts/launch-local.mjs --help`: seçenekler.
- `--check`: çalıştırmadan ön kontrol; portun boş olduğunu, güncel derleme,
  provider hesabı veya WAN bağlantısını doğrulamaz.
- `--port 3001`: başka yerel port. `--port 0`: OS port seçer; terminaldeki
  dinleyici adresini kullan. PORT ortam değişkeni varsayılanı değiştirebilir;
  yalnız ondalık 0–65535 kabul edilir.
- HOST yalnız `127.0.0.1`, `localhost` (127.0.0.1'e sabitlenir)
  veya `::1` olabilir. Dış IP ve üretim/test modu reddedilir.
- NODE_ENV önceki terminalde production veya test ise bu yerel başlatıcıyı
  kullanmadan önce, gerçekten yerel deneme istiyorsan, yalnız o terminalde
  development ayarla.
- "Bağımlılıklar/derlenmiş uygulama" veya "Derlenmiş tarayıcı modülleri eksik":
  1. adımı tamamla. Ön kontrol derlemenin bütün içeriğini veya kaynaklarla
  birebir eşleşmesini kriptografik olarak doğrulamaz.
- "Arayüz kaynak dosyaları eksik veya boş": güvenilir kaynak ZIP'ini ayrı
  temiz bir klasöre yeniden çıkar. Eksik JavaScript/CSS ile sunucu açılmış
  görünse bile arayüz çalışmayabilir.
- "Port zaten kullanılıyor" veya başlatma hatası: eski kendi UAP oturumunu
  normal durdur veya `--port 3001` gibi başka boş bir port seç. Başlatıcı
  başka bir süreci otomatik öldürmez.
- Uygulamayı kapatmak için çalıştığı terminalde Ctrl+C. Başlatıcı ayrı shell
  veya supervisor süreci oluşturmaz; mevcut runtime'ın kendi kapanış ve
  ACP/MCP drain mekanizmasını kullanır. Windows'ta gerçek Ctrl+C/sağlayıcı
  cleanup davranışı ayrıca sınanmalıdır; zorla kapanan işlemin dış etkisini
  geri aldığı varsayılamaz.
- Göreli veri/çalışma dizini ayarları kaynak kökünden çözülür. Başka bir
  klasörden mutlak başlatıcı yolu ile çağırmak yanlış DB/workspace seçimine
  yol açmaz. `.env` dosyasını otomatik yüklemez; ayarları çevrim ortamında
  bilinçli olarak yapılandır. Yeni kimlik veya port seçimi başka bir
  çalışır durumda olan UAP instance'ını değiştirmez.
- İlk gerçek araç veya AI hesabı için ayrı, açık yetkilendirme gerekir:
  [ACP](ACP_SETUP.md), [yerel MCP](MCP_SETUP.md), [P2P deneysel kurulum](PEER_SAFE_SETUP_TR.md).

## Doğrulama komutu

Locked bağımlılıklar kurulduktan ve derleme tamamlandıktan sonra:

```text
node scripts/local-launch-smoke.mjs
```

Sadece disposable loopback fixture; iki kimlik akışı, hatalı seçenekler,
*check* modunun veri oluşturmaması ve yerel HTTP/kapama kontrolü. Gerçek
hesap, internet veya kullanıcı verisi kullanılmaz; Windows OS davranışı
yalnız Windows'ta ayrıca doğrulandığında tamamlanmış sayılabilir.

### Ana ekran ve oda özetleri

Özet, seçili yerel çalışma alanındaki izinli oda ve oturum kayıtlarını
sınırlı sayfalarda okur. Yanlış alan/rol, yinelenen oda veya oturum kimliği,
bozuk sayfa ilerlemesi veya cevap kaybında doğrulanmayan sayaç ve durum
rozetleri gösterilmez (— / —). Eksik oturum örneğinde görünen sayılar
`≥` ile alt sınır olarak gösterilir; genel oran bilinmez ve ilerleme
çubuğu gizlenir. İzinli oda listesi boş ve başarılı okuma tamamlanmışsa
gerçek sıfır gösterilebilir. Özet bir hesap/kurulum doğrulaması değildir.
Sayfalama için sunucu atomik snapshot tokenı sağlamadığından eşzamanlı
içerik değişimlerinde tam atomik anlık ölçüm garantisi yoktur; Yenile ile
güncel kapsamı tekrar kontrol edin.

Dilerseniz açık tercih olarak Windows'ta **Start-UAP-Browser.cmd** dosyasını,
Linux/macOS'ta **sh Start-UAP-Browser.sh** komutunu kullanın. Bunlar geçici
yerel önizlemeyi başlatır ve hazır olduğu doğrulanan loopback adresini normal
varsayılan tarayıcıya devretmeyi dener. Mevcut Preview/Setup sarmalayıcıları
otomatik tarayıcı açmaya başlamaz; terminal kapanınca yerel sunucu da
kapanır. Tarayıcı normal adres çubuğunu korur; native .exe/installer değildir.
İşletim sistemi pencere devri fiziksel test edilmediyse URL'yi kendiniz
terminalden açın, gerçek açılış iddia edilmez.

Yeni boş yerel profil, sabit kimlikleri korunmuş Türkçe adlandırılmış
“Varsayılan Çalışma Alanı” ve “Genel İş Birliği Odası” ile açılır.
Bunlar örnek bot veya bağlı AI hesabı değildir; AI oturumu otomatik
başlatılmaz. Mevcut kayıtlı profilinizdeki oda/alan adları yeniden
yazılmaz.
