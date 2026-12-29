# Yerel başlatıcı ön kontrol teşhisi

`node scripts/launch-local.mjs --check` ön kontrolünde gerçek kullanıcı
tokenı veya dosya yolu dökümü yerine sabit bir `UAP-LAUNCH:<kategori>`
satırı ve mevcut Türkçe açıklama gösterilir. Bilinen bir sistem hatası
varsa sonuna yalnız izin verilen sabit hata kodu eklenir.

- `DEPENDENCY_MANIFEST`: yerel Express manifesti eksik veya okunamadı.
- `DEPENDENCY_RESOLUTION`: Node, Express'in gerçek giriş dosyasını
  çözemedi/okuyamadı. `DEPENDENCY_ENTRY_SCOPE`: çözülmüş dosya gerçek
  Express paketinin dışına çıkıyor; üst dizindeki başka kurulum ya da
  paket dışına yönlenen main/exports kabul edilmez. Paket kökünün
  kurulum yöneticisi kaynaklı symlink/junction olması tek başına hata değildir.
- `COMPILED_ENTRY`, `PUBLIC_ASSETS`, `PEER_ASSETS`: eksik derleme
  veya arayüz dosyası. Eksik arayüz varlıklarının sabit adları gösterilir.
- `NODE_SQLITE`, `IDENTITY_IMPORT`, `IDENTITY_CONFIGURATION`:
  sırasıyla Node SQLite modülü, derlenmiş kimlik modülü veya yerel
  kimlik ayarı ön kontrolü geçmedi.
- `CONFIGURATION`, `NODE_VERSION`, `PROFILE`, `RUNTIME`:
  başlangıç yapılandırması, Node sürümü, profil veya genel çalışma hatası.

Offline launcher smoke, beklenmedik çıkışta yalnız bu kategori veya sınırlı
spawn/Node hata kodunu raporlar; ham stderr, environment, gerçek dosya
yolu, token ya da stack trace eklemez. `UNCLASSIFIED` kesin nedeni henüz
saptanmadı demektir; hata yok anlamına gelmez. Test, Unicode ve boşluk
içeren gerçek taşınmış derleme/bağımlılık/arayüz kopyası ve gerçek
loopback dinleyici kontrollerini korur. Eksik ve paket dışına yönlenen
giriş fixture'ları da sunucu/DB açmadan reddedilmelidir.

Bu ön kontrol yalnız yerel dosya varlığı ve giriş çözümlemesidir; bağımlılık
bütünlüğü, imza, tüm transitive importlar, port kullanılabilirliği ya da
Windows/Linux tüm kurulumu için güvenlik garantisi değildir. Her platformun
gerçek CI sonucu ayrıca değerlendirilmelidir.

## Taşınmış kopyanın ön kontrolü

Offline smoke, derleme/arayüz/kurulu bağımlılıkları doğrudan fiziksel
dosyalardan belirli sırayla geçici Unicode/boşluklu klasöre kopyalar.
Genel recursive `cpSync(dereference:true)` davranışına güvenmez.
Bun'un yerel paket ağacındaki iç dizin bağlantıları, kaynak yerine
**kopyanın kendi fiziksel hedeflerine** yeniden bağlanır (POSIX göreli
symlink, Windows test kopyası içinde junction). Diğer paket dosyası
bağlantıları iç hedefe kalır; yalnız `.bin` komut dosyası bağlantıları
içerik olarak kopyalanır. Test bu komutları çalıştırmaz. Kaynak ağacı
dışındaki, kırık, döngüsel ata dizine veya özel dosyaya yönlenen bağlantı
reddedilir. Dosya/adet sınırı ve sabit kopyalama/okuma hata kategorileri vardır.
Bu bir paket kurucusu veya dağıtım aracı değildir; özellikle Windows
junction'ları bu geçici kopyaya aittir, sonradan taşınma garantisi verilmez.

Çocuk launcher başlatılmadan gerçek kurulu Express'in `package.json`
ve Node tarafından çözülen fiziksel giriş dosyasının SHA256 değerleri
kopyayla karşılaştırılır. İki gerçek yol da ilgili yerel paket ağacında
kalmalıdır. Eksik veya değiştirilmiş kopya manifesti bu adımda reddedilir.
Sentetik iç bağlantılı paket fixture'ı, özgün kaynak geçici olarak
yok iken kopyadan transitive modül çözümlemeyi sınar. Eksik UI/peer asset,
Unicode/boşluklu tamamlanmış kopyada gerçek loopback Bearer runtime ve
diğer önceki launcher kontrolleri aynen kalır. Bu kontrol çalışırken
ağ erişimi, bağımlılık kurma veya gerçek kullanıcı kimliği kullanılmaz.
