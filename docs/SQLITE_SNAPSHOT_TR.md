# Yerel SQLite yedek ve ayrı dosyaya geri yükleme

Yerel veritabanınız için açık komutla çalıştırılan deneysel bir **offline**
CLI/SDK. Yeni bir dosya oluşturmaktan başka hiçbir UAP işlemi yapmaz; HTTP
endpoint, otomatik yedekleme, paylaşım, bulut yükleme veya production yönetim
servisi eklemez. Kaynak ve hedef yolunu kullanıcı açıkça belirtmelidir.

Önce `npm run build`:

```bash
node scripts/sqlite-snapshot.mjs validate ./data/universal-ai-platform.sqlite
node scripts/sqlite-snapshot.mjs backup ./data/universal-ai-platform.sqlite ./backups/new-backup.sqlite
node scripts/sqlite-snapshot.mjs restore ./backups/new-backup.sqlite ./data/new-restored.sqlite
```

Hedef klasörü önceden oluşturmuş olun. Hedef dosya **mevcut olmamalı**;
uyumsuz veritabanının modern sürüme otomatik geçirilmesi, dosya üstüne yazma,
mevcut canlı veritabanını değiştirme veya silme yapılmaz. Hedefin SQLite
yan dosyaları (`-wal/-shm/-journal`) kalmışsa da reddedilir. Restore,
yedekten yeni bağımsız veritabanı oluşturur; kaynak ve yedek korunur.

SQLite çalışma zamanı, yalnız birebir doğrulanmış eski v1–v7 veritabanını
atomik olarak güncel v8'e geçirir; özellikle v7 veritabanı v8'e yükseltilir.
Önce bağımsız yedek almanız önerilir. Snapshot/restore işlemleri veritabanını
yükseltmez: validate/backup/restore kaynak şema sürümünü aynen korur; v1–v8
dosyası kendi özgün şema sürümünde kalır. V2, oda şablonunun tekrar anahtarlarını (30 dakika,
1024 kayıt); v3, görev yürütme tekrar önleme/terminal metadata'sını; v4 ise
oda açıklaması ve revision bilgisini; v5, oda bazında sınırlı repo/fork bağlantı metadatasını; v6, kullanıcıların oda içinde açıkça oluşturduğu görev listesini (başlık, tamamlanma, kayıt sürümü) ekler; v7, oda ve yerel kullanıcıya özel kişisel notları; v8 ise açıkça girilen oda referans bağlantılarının yalnız başlık/URL metadatasını ekler. AI aktarım görevi metni/sağlayıcı sonucu v3
ledger'ına yazılmaz.

## Ayrı yerel sahip profili için kısa yol

[Kalıcı yerel sahip profili](QUICKSTART_LOCAL_TR.md) kullananlar DB yolunu
elle bulmadan, yalnızca açıkça seçilmiş mevcut profilden **veritabanı** yedeği
alabilir. Profildeki token özeti, bearer token, çalışma dosyaları, AI/MCP
hesapları ve process'ler dışa aktarılmaz. Yedek **şifrelenmez**; yalnız güvenilir
özel yerel dizinde tut, buluta/mesajlaşmaya yükleme.

Başlatıcıyı durdurup güvenilir, kaynak deposu ve profil dışındaki mevcut bir
yerel üst dizini seç. Örnek Windows PowerShell (değerleri kendi yerel
dizinlerinle değiştir; var olan yedek dosyasının üzerine yazılmaz):

```powershell
$profil = Join-Path $env:USERPROFILE "UAP-Local-Profile"
$yedek = Join-Path $env:USERPROFILE "UAP-2026-12-29.sqlite"
node scripts/local-profile-snapshot.mjs validate "$profil"
node scripts/local-profile-snapshot.mjs backup "$profil" "$yedek"
```

Geri yükleme sadece **yeni ve boş, ayrı bir sahip profiline** yapılır. Önce
yeni dizin/tek seferlik yeni token oluştur; profili henüz başlatma:

```powershell
$yeniProfil = Join-Path $env:USERPROFILE "UAP-Restored-Profile"
node scripts/local-owner-profile.mjs --init "$yeniProfil"
node scripts/local-profile-snapshot.mjs restore-new-profile "$yedek" "$yeniProfil"
node scripts/launch-local.mjs --check --profile "$yeniProfil"
node scripts/launch-local.mjs --profile "$yeniProfil"
```

Eski kimliğin tokenı yeni profilde çalışmaz; yeni tokenı güvenli yerel
parola kasanda sakla. DB içerdiği özel oda/mesaj/kişisel oda notu/izin/audit kayıtlarını
korur, yerel proje dosyalarını/eklenti çalıştırma ortamını taşımaz.
Var olan DB, writer lease yan dosyası, çalışma dizini veya başka dosya
bulunan hedef profil reddedilir. Kaynak ve eski profil aynen korunur.
Linux/macOS'ta da aynı Node komutları, gerçek mutlak yerel yollarla
kullanılır. Paylaşımlı/ağ diski, senkronize dizin, güvenilmeyen yerel süreç
veya aynı OS hesabındaki kötü amaçlı değişiklikler karşısında sandbox
değildir. Native Windows ACL/physical disk doğrulaması yoktur.

### Windows taşınabilir ZIP'inde

Taşınabilir ZIP'in kök dizininde PowerShell açıp aşağıdaki yolları kullanın.
`runtime\node.exe` paketin içindeki Node'dur; ayrıca Node/Bun kurmak veya PATH
ayarlamak gerekmez. Profil ve yedek için ZIP/`app` klasörünün dışında güvenilir,
özel ve yerel bir kullanıcı dizini seçin. `Start-UAP-Portable.cmd` çalışıyorsa
önce terminalinde Ctrl+C ile durdurun.

```powershell
$paket = (Get-Location).Path
$node = Join-Path $paket 'runtime\node.exe'
$yardimci = Join-Path $paket 'app\scripts\local-profile-snapshot.mjs'
$profil = Join-Path $env:LOCALAPPDATA 'UAP-Local-Profile'
$yedek = Join-Path $env:LOCALAPPDATA 'UAP-Local-Backup.sqlite'
& $node $yardimci validate $profil
& $node $yardimci backup $profil $yedek
```

Yeni profille kurtarma için henüz bulunmayan ayrı bir hedef dizin seçip:

```powershell
$yeniProfil = Join-Path $env:LOCALAPPDATA 'UAP-Restored-Profile'
$olustur = Join-Path $paket 'app\scripts\local-owner-profile.mjs'
$baslatici = Join-Path $paket 'app\scripts\launch-local.mjs'
& $node $olustur --init $yeniProfil
& $node $yardimci restore-new-profile $yedek $yeniProfil
& $node $baslatici --check --profile $yeniProfil
```

Yardımcılar offline çalışır; yalnız veritabanını taşır. Token, dosyalar, AI/MCP
hesapları ve çalışan süreçler kopyalanmaz. Hedef profil mevcutsa üzerine yazılmaz.

## Doğrulama ve tutarlılık

- Kaynak veri yalnız SQLite read-only bağlantısı ile açılır;
  `VACUUM INTO ?` parametreli SQLite işlemi committed WAL verisi dahil
  tutarlı, tek dosyalık bir snapshot oluşturur. İşlem canlı, committed
  değişiklikleri alabilir; henüz commit edilmemiş veri, OS süreçleri veya
  MCP/ACP hesap oturumları yedeğe girmez. Read-only WAL açılışında SQLite
  yardımcı SHM/WAL dosyalarına ihtiyaç duyabilir; ana kaynak DB düzenlenmez.
- Kaynak ve staging snapshot için canonical UAP şema v1–v8 (karşılaştırma
  migration kodundan in-memory elde edilir), migration kaydı, SQLite
  integrity check ve foreign key check doğrulanır. Eksik, farklı, ekstra
  tablo/view/trigger/index içeren veya başka sürüm dosyaları reddedilir;
  uyumlu şema üstüne özel eklemeler varsa uyumlu görünse dahi kabul edilmez.
  v5 repo katalog, v6 oda görev kayıtları ve v7 kişisel notlar ve v8 oda referansları ayrıca tam domain/limit/FK doğrulamasından geçer.
- Staging hedef klasör içindeki benzersiz özel geçici klasörde hazırlanır,
  POSIX dosya erişimi 0600; file fsync sonrasında doğrulanmış dosya aynı
  dosya sisteminde atomic hard-link ile yayımlanır. Böylece mevcut hedef
  hiçbir zaman overwrite olmaz. Hard-link desteklemeyen depolamada hata
  verir; overwrite ile fallback yapmaz. Staging normal/hata yolunda temizlenmeye
  çalışılır. Temizlik hatası yayınlamadan sonra oluşursa genel CLI hata kodu
  hedefin yayımlanmış olabileceğini ayırt etmez. Bu durumda komutu körlemesine
  tekrarlama; yalnız açıkça seçtiğin hedef varsa offline `validate` ile
  doğrula. Silme veya mevcut hedefin üstüne yazma önerilmez.
- Güç kesintisi/crash sonrasında dizin metadata'sının kalıcılığı için özel
  garanti yok; ani kill staging klasörü bırakabilir. Yalnız güvenilir,
  kullanıcıya ait yerel klasörlerde kullanın. Eşzamanlı kötü niyetli
  aynı-OS hesabı süreçlerine veya şaibeli/symlink ile değişen parent
  dizinlere karşı sandbox değildir. Kaynak final symlink'i kabul edilmez.
- Sonuç yalnız schemaVersion, integrity, foreignKeys ve backup/restore
  için dosya boyutunu verir. Ham kayıt, credential veya SQLite hata içerikleri
  CLI çıktısına yazılmaz. Yedek, doğal olarak UAP veritabanındaki özel
  mesajları, kullanıcıya özel oda notlarını ve audit kayıtlarını **içerir**; şifrelenmez, harici konuma
  aktarmayın ve erişim izinlerini koruyun. Windows ACL'leri bu modül
  değiştirmez; hedef klasörün izinleri kullanıcı sorumluluğundadır.
- Yeni restore dosyası UAP tarafından daha sonra açıldığında normal
  runtime recovery aktif eski sesi/oturumu failed, eski running eylemi
  unverified yapar. Geri yüklenen dosyayı inceleyip canlı sunucu duruyorken
  açıkça yeni path seçmek kullanıcıya kalır.

## Testler ve kapsam

`src/tests/sqlite-snapshot.test.ts`: sentetik SQLitePlatformStore ile
committed canlı WAL, workspace/room/message/grant/action/audit ve restore
recovery/idempotency, kaynak byte'larının korunması, overwrite/alias/
dangling symlink/sidecar engeli, corrupt/canonical/eksik/ekstra schema,
foreign-key ihlali ve staging temizliği test edildi. Derlenmiş CLI
validate/backup/restore/overwrite smoke'u da sentetik dosyalarla geçti.

Mevcut Node:sqlite altyapısı kullanılır; yeni bağımlılık yoktur.
Linux Node 24.24.0 ve Node 22.13.0 temiz kaynak kopyalarında test edildi. Native Windows ayrıca çalışma testi görmedi; Node:sqlite ve hard-link desteği gerekli.
Yüksek write-rate, devasa DB, elektrik kesintisi ve dosya sistemi
hata enjeksiyonu kapsamda değildir.


**17.30 bütünleşik doğrulama:** Source/patch yeniden oluşturulmuş Linux kopyalarında Node 22.13.0 ve Node 24.24.0 üzerinde tüm 219 test ve 6/6 çevrimdışı smoke başarılı. Snapshot testleri bu iki koşuya dahildir. Native Windows ve güç kesintisi/üretim kurtarması doğrulanmadı.
