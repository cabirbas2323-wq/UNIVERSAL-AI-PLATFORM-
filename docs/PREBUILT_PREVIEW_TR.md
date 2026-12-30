# Universal AI Platform — önceden derlenmiş yerel önizleme

Bu klasör kaynak kodu dağıtımı veya Windows .exe kurucusu değildir.
Derlenmiş uygulama, yerel arayüz, başlatıcılar, kilitli paket manifestleri
ve sınırlı yerel kurulum belgeleri içerir. Node.js **22.13+** ve güvenilir,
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
