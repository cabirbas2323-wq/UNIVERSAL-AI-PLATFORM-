# Universal AI Platform — önceden derlenmiş yerel önizleme

Bu belge genel staged preview paketine aittir. Windows'ta Node/Bun kurmadan
başlamak için ayrı `UAP-Windows-x64-Portable.zip` paketini kullanın; o pakette
Node çalışma zamanı ve kilitli üretim bağımlılıkları
bulunur, `Start-UAP-Portable.cmd` ile açılır. Portable ZIP kullanıcıları
aşağıdaki `bun install` ve `Start-UAP-Setup.cmd` adımlarını uygulamaz.

Bu klasör kaynak kodu dağıtımı veya Windows .exe kurucusu değildir.
Derlenmiş uygulama, yerel arayüz, başlatıcılar, kilitli paket manifestleri
ve sınırlı yerel kurulum belgeleri içerir. Kök README-ONIZLEME.md kısa başlangıçtır; aşağıdaki entegrasyon bağlantıları belge referansıdır, motor entegrasyon kaynakları bu pakete kurulmuş değildir. Node.js **22.13+** ve güvenilir,
kilit dosyasıyla uyumlu Bun sürümü kendi işletim sisteminizde gerekli.
Linux'ta kurulmuş node_modules başka bir işletim sistemine paketlenmez.
Projenin LICENSE dosyası içerilir; ayrı kurulan üçüncü taraf paketlerin
lisansları ve bildirimleri kendi paketlerine aittir. Lockfile/hash eşleşmesi
tedarik zinciri veya tüm lisans yükümlülüklerinin denetlendiği anlamına gelmez.

Bağımlılık kurulumundan sonra seçenekli yerel başlatma rehberi için Windows'ta
Start-UAP-Setup.cmd, Linux/macOS'ta sh Start-UAP-Setup.sh kullanabilirsiniz.
Ayrıntılar: önizleme kökündeki docs/LOCAL_SETUP_GUIDE_TR.md dosyası.

## Kullanıcı: derlemeden başlat

Güvenilir yayıncıdan SHA-256 özeti aldıysanız önce karşılaştırın.
Kaynak kodu ZIP'iyle bu önceden derlenmiş klasörü karıştırmayın.
PowerShell veya terminalde bu yeni klasörü açın.

```text
node scripts/stage-local-preview.mjs --verify <bu-klasörün-mutlak-yolu>
bun install --frozen-lockfile
node scripts/launch-local.mjs --check --temporary-owner
node scripts/launch-local.mjs --temporary-owner
```

Alternatif olarak ilk kez hazırlanan **temiz** önizleme klasöründe kendi
etkileşimli terminalinizden `Start-UAP-Setup` sihirbazının 4. seçeneğini
kullanabilirsiniz (Windows: `Start-UAP-Setup.cmd`, Linux/macOS:
`sh Start-UAP-Setup.sh`). Mevcut güvenilir Bun yolu ve tam
`bun install --frozen-lockfile` komutu gösterilir; açık onaydan sonra
manifest doğrulanır ve kilitli bağımlılıklar kurulur. Ağ/disk kullanımı
ve geçici ayrı önbellek vardır; Bun'un izinli paket kurulum betikleri
çalışabilir. Bun otomatik indirilmez; npm fallback, profil/token/sunucu
ve tarayıcı açma yoktur. Sonunda salt okunur hazırlık kontrolü yapılır;
başarılıysa aynı sihirbaz ana menüye döner ve 4. seçenek kaldırılır.
Oradan 1/2/3 ile başlatabilir, açılış öncesi tarayıcıyı ayrıca seçebilirsiniz.
Menüden q ile çıkış runtime başlatmaz. Var olan node_modules,
ek config veya temiz olmayan klasörde bu seçenek çalışmaz; hata halinde
otomatik kurulum tekrarlanmaz. [Ayrıntılar](LOCAL_SETUP_GUIDE_TR.md).

Yayıncının manifest SHA-256 değerini bağımsız güvenilir kanaldan aldıysanız
`--verify <mutlak-yol> --expect-manifest-sha256 <sha256>` kullanın.
Manifest yalnız listelenmiş uygulama dosyalarının boyutunu ve hash'ini
doğrular; bir imza, üretim güvenliği, yüklenen bağımlılık doğrulaması
veya başka dosyaların denetimi değildir. `bun install` hedef cihazınızın
kendi kurulumudur ve paketleri indirebilir. Önizleme başlatıcısı kendisi
kurulum veya indirme yapmaz. **npm run build gerekmez**; bu pakette kaynak
`src/` olmadığı için build/test komutları kaynak paketine aittir.

Windows'ta bağımlılıklar kurulduktan sonra Start-UAP-Preview.cmd;
Linux/macOS'ta terminalden `sh Start-UAP-Preview.sh` çalıştırılabilir.
Geçici token yalnız kendi etkileşimli terminalinizde gösterilir; chat'e
veya log'a göndermeyin. Tarayıcıda terminalin gösterdiği yerel loopback
adresini açın, Yerel Bearer modunda tokenı girin. Ctrl+C ile kapatın.
İsterseniz etkileşimli kurulum sihirbazında başlatma öncesi tarayıcı açılışını
seçin veya `node scripts/launch-local.mjs --temporary-owner --open-browser`
komutunu kullanın. Bu varsayılan değildir; token URL'ye eklenmez, pencere açılışı
garanti edilmez ve Ctrl+C tarayıcıyı kapatmaz. Grafik oturumu/işleyici yoksa
terminal adresini elle açın. Ayrıntılar QUICKSTART_LOCAL_TR.md.
Gerçek AI hesapları, native masaüstü/oyun adaptörleri ve internet P2P
ayrıca yapılandırma gerektirir. Bu önizleme yalnız yerel sürümdür.
Kalıcı profil/SQLite ve ayrıntılı seçenekler için
`docs/QUICKSTART_LOCAL_TR.md` (ilk kaynak derleme bölümü bu paket için
geçerli değildir), sağlayıcılar için ACP belgeleri; diğer entegrasyonlar
ve geliştirici testleri için ayrı güncel kaynak ZIP'i kullanılır.

## Yayıncı: kaynak klasöründen hazırla

Önceden güvenilir frozen install, typecheck ve build yapılmış **kaynak**
kökünde aşağıdaki açık komut sadece yeni, kaynak dışında mevcut
olmayan bir klasör üretir. Mutlak çıktı yolunun üst dizini var olmalıdır;
yerel diski seçin (Windows UNC ağ yolları kabul edilmez).

```text
node scripts/stage-local-preview.mjs --output <yeni-mutlak-klasör>
```

Script yalnız projenin mevcut dar tsconfig biçimini kabul eder ve zaten kurulmuş yerel TypeScript compiler'ını geçici klasöre
bağımsız derleme için çalıştırır; mevcut runtime dist baytları birebir
eşleşmezse, zorunlu dosya eksikse veya beklenmeyen runtime/public çıktı
varsa reddeder. Kaynak dist değiştirilmez, ağ/kurulum yapılmaz.
Yalnız izinli derlenmiş runtime (test çıktıları yok), public, paket/lock,
başlatıcılar, yerel yardımcı script'ler ve belgeler seçilir.
`node_modules`, kaynak, test logları, .git, .env, profil/DB/anahtar,
kullanıcı dosyası ve başka konfigürasyonlar kopyalanmaz.
Mevcut çıktı üstüne yazılmaz; kısmi çıktı doğrulanmış değildir ve
yeniden kullanım için yeni klasör gerekir. Son manifestin SHA-256
değeri yazdırılır. Arşiv oluşturmak, imzalamak ve dağıtmak ayrı işlemdir.

## Bu önizlemenin kullanım rehberleri

- [Oda kaynak bağlantıları](ROOM_REFERENCES_TR.md), [bağlı AI için isteğe bağlı MCP bridge](MCP_HOST_BRIDGE_TR.md) ve Linux-only [çevrimdışı ACP initialize tanısı](ACP_SETUP.md).
- [Manuel oda görevleri](ROOM_TASKS_TR.md), [oda görev SDK'sı](ROOM_TASK_SDK_TR.md) ve [kişisel yerel oda notu](ROOM_NOTES_TR.md) ve [not SDK kılavuzu](ROOM_NOTES_SDK_TR.md).
- [Başlatılmamış kişisel AI kaydının etiketini düzenleme](SESSION_LABEL_TR.md).
- [Yapısal ortam bağlamı](STRUCTURAL_CONTEXT_API_TR.md), [eylem doğrulama](STRUCTURAL_ACTION_VERIFICATION_TR.md) ve [masaüstü Touchpoint kurulumu](DESKTOP_TOUCHPOINT_SETUP.md) ve [yerel oyun durumu SDK'sı](GAME_STATE_SDK_TR.md).
- [Grup odası bağlantı durumu](PEER_OWNER_GROUP_TR.md) ve [sağlayıcı kurulum raporu](ACP_PROVIDER_PREFLIGHT_TR.md).
- [Deneysel, operatör onaylı cihaz daveti](DEVICE_ENROLLMENT_INVITES_TR.md). 
  Yerel önizleme kendi başına canlı Worker kurmaz veya ayarlarını değiştirmez.
  Operatör CLI'sı sadece ayrı ve açıkça yetkilendirilmiş staging işlemi içindir;
  normal kullanıcının operatör anahtarı girmesi gerekmez. Gerçek hesap ve internet
  cihazları arasındaki bağlantı doğrulaması ayrı gereklidir.

Paket yalnız kaynak dışındaki derlenmiş çalışma dosyalarını, sabit arayüz
varlıkları, gerekli kurulum/kılavuz dosyaları ve kilitli bağımlılık tanımını
içerir. Operatör anahtarı, kişisel profil, AI hesabı, çalışma deposu ve yerel
veritabanı içermez.

Dilerseniz açık tercih olarak Windows'ta **Start-UAP-Browser.cmd** dosyasını,
Linux/macOS'ta **sh Start-UAP-Browser.sh** komutunu kullanın. Bunlar geçici
yerel önizlemeyi başlatır ve hazır olduğu doğrulanan loopback adresini normal
varsayılan tarayıcıya devretmeyi dener. Mevcut Preview/Setup sarmalayıcıları
otomatik tarayıcı açmaya başlamaz; terminal kapanınca yerel sunucu da
kapanır. Tarayıcı normal adres çubuğunu korur; native .exe/installer değildir.
İşletim sistemi pencere devri fiziksel test edilmediyse URL'yi kendiniz
terminalden açın, gerçek açılış iddia edilmez.

### İsteğe bağlı geliştirici tarayıcı kabul testi

Kaynakta kilitli bağımlılıklar kurulmuş ve derleme yapılmışsa, atılabilir
yerel test ortamında güvenilen Chromium/Playwright yollarıyla:

```sh
UAP_RTC_LOOPBACK=1 PLAYWRIGHT_MODULE=/trusted/playwright/index.mjs CHROMIUM_EXECUTABLE_PATH=/trusted/chromium node scripts/prebuilt-browser-smoke.mjs
```

Test kaynak dosyalar içermeyen geçici prebuilt paket üretir, manifest
hash'ini kontrol eder, yalnız aynı test işletim sistemine kurulmuş
bağımlılıkları atılabilir kopyaya alır. Gerçek tarayıcıda sentetik Bearer
kimliğiyle giriş yapar, alan/oda/manuel görev/özel not ve açık oda referans bağlantısı oluşturur ve
bağımsız yerel API okumasıyla doğrular. Gerçek hesap, model çalıştırma,
canlı Worker, bağımlılık dağıtımı veya harici ağ yoktur. Bu script son
kullanıcı kurulumu için gerekli değildir.

### 30 Aralık 16.15 arşivinin bağımsız kabulü

Commit 3a5b94a'nın kaynak ve yerel önizleme ZIP'leri ayrı geçici
dizinlerde, arşiv yolu/CRC ve SHA-256 kontrolleriyle açıldı. Kaynakta
288/288 değişen Git blob özeti ve boyutu eşleşti; Node 24.24 ile
tip kontrolü, derleme ve 905/905 test geçti. Önizlemenin 334 manifest
dosyası açılış öncesi/sonrası doğrulandı. Gerçek yerel Chromium'da
ana ekran, odalar ve oda yönetimi, ayrı sentetik Bearer ve bellek içi
profil ile açıldı; yetkisiz API reddedildi, dış istek veya sağlayıcı
başlatma yapılmadı, süreç temiz kapandı.

Bu kabul daha önce doğrulanmış kilitli bağımlılıkları her kopyanın
kendi klasörüne kopyalayıp mutlak Bun cache bağlantılarını o kopyanın
içine taşıyarak yapıldı. Yeni hedef OS'de bağımlılık kurulumunun,
fiziksel Windows kullanımının, gerçek AI hesabının veya canlı
Cloudflare'ın doğrulandığı anlamına gelmez.

Ayrıca aynı 16.15 arşivinden çıkarılmış önceden derlenmiş uygulamada,
PATH yalnız geçici sahte ACP fixture ve Node ile sınırlıyken, gerçek
Chromium oda yönetiminden tek sentetik Codex kaydı oluşturuldu. Açık
başlatmada fixture hazır oldu; bir sentetik echo isteminin yanıtı
arayüzde göründü; açık durdurma ve son okuma sonrası fixture PID
kapanmıştı. Yerel sunucu temiz sonlandı. SHA-256 ve 334/334 manifest
yeniden eşleşti. Bu gerçek model veya gerçek Codex hesabı değil,
dağıtılmış önizlemenin sentetik ACP süreç entegrasyon kabulüdür.
