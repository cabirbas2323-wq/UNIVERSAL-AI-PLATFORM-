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
