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

SQLite çalışma zamanı, yalnız birebir doğrulanmış eski v1 veritabanını atomik
olarak v2'ye geçirir. Önce bağımsız yedek almanız önerilir. Snapshot/restore
işlemleri veritabanını yükseltmez; v1 yedeği v1, v2 yedeği v2 olarak korunur.
V2, oda şablonunun tekrar anahtarlarını ve oluşturulan oda kimliklerini 30
dakikalık, 1024 kayıt sınırı içinde aynı işlemde saklar.

## Doğrulama ve tutarlılık

- Kaynak veri yalnız SQLite read-only bağlantısı ile açılır;
  `VACUUM INTO ?` parametreli SQLite işlemi committed WAL verisi dahil
  tutarlı, tek dosyalık bir snapshot oluşturur. İşlem canlı, committed
  değişiklikleri alabilir; henüz commit edilmemiş veri, OS süreçleri veya
  MCP/ACP hesap oturumları yedeğe girmez. Read-only WAL açılışında SQLite
  yardımcı SHM/WAL dosyalarına ihtiyaç duyabilir; ana kaynak DB düzenlenmez.
- Kaynak ve staging snapshot için canonical UAP şema v1 veya v2 (karşılaştırma
  migration kodundan in-memory elde edilir), migration kaydı, SQLite
  integrity check ve foreign key check doğrulanır. Eksik, farklı, ekstra
  tablo/view/trigger/index içeren veya başka sürüm dosyaları reddedilir;
  uyumlu şema üstüne özel eklemeler varsa uyumlu görünse dahi kabul edilmez.
- Staging hedef klasör içindeki benzersiz özel geçici klasörde hazırlanır,
  POSIX dosya erişimi 0600; file fsync sonrasında doğrulanmış dosya aynı
  dosya sisteminde atomic hard-link ile yayımlanır. Böylece mevcut hedef
  hiçbir zaman overwrite olmaz. Hard-link desteklemeyen depolamada hata
  verir; overwrite ile fallback yapmaz. Staging normal/hata yolunda silinir.
- Güç kesintisi/crash sonrasında dizin metadata'sının kalıcılığı için özel
  garanti yok; ani kill staging klasörü bırakabilir. Yalnız güvenilir,
  kullanıcıya ait yerel klasörlerde kullanın. Eşzamanlı kötü niyetli
  aynı-OS hesabı süreçlerine veya şaibeli/symlink ile değişen parent
  dizinlere karşı sandbox değildir. Kaynak final symlink'i kabul edilmez.
- Sonuç yalnız schemaVersion, integrity, foreignKeys ve backup/restore
  için dosya boyutunu verir. Ham kayıt, credential veya SQLite hata içerikleri
  CLI çıktısına yazılmaz. Yedek, doğal olarak UAP veritabanındaki özel
  mesajları ve audit kayıtlarını **içerir**; şifrelenmez, harici konuma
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
dangling symlink/sidecar engeli, corrupt/schema v2/eksik/ekstra schema,
foreign-key ihlali ve staging temizliği test edildi. Derlenmiş CLI
validate/backup/restore/overwrite smoke'u da sentetik dosyalarla geçti.

Mevcut Node:sqlite altyapısı kullanılır; yeni bağımlılık yoktur.
Linux Node 24.24.0 ve Node 22.13.0 temiz kaynak kopyalarında test edildi. Native Windows ayrıca çalışma testi görmedi; Node:sqlite ve hard-link desteği gerekli.
Yüksek write-rate, devasa DB, elektrik kesintisi ve dosya sistemi
hata enjeksiyonu kapsamda değildir.


**17.30 bütünleşik doğrulama:** Source/patch yeniden oluşturulmuş Linux kopyalarında Node 22.13.0 ve Node 24.24.0 üzerinde tüm 219 test ve 6/6 çevrimdışı smoke başarılı. Snapshot testleri bu iki koşuya dahildir. Native Windows ve güç kesintisi/üretim kurtarması doğrulanmadı.
