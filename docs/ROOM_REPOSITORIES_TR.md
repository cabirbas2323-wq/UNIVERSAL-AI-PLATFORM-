# Oda depo bağlantıları (yerel katalog)

Oda sahibi, oda üyelerine bir GitHub depo bağlantısını bilerek paylaşabilir.
Bu bir bağlantı metadatasıdır: GitHub hesabı, depo erişimi, dosyalar, git
işlemleri ve fork ilişkisi doğrulanmaz. GitHub'a ağ isteği gönderilmez; klon,
indirme, otomatik gezinme, kimlik bilgisi saklama veya izin verme yapılmaz.
Katalog, UAP'ın yerel SQLite veritabanında kalır; P2P'de ya da bir sunucuda
otomatik olarak eşitlenmez.

## Yetki ve biçim

- Güncel oda sahibi (çalışma alanında sahibi veya editörü) ekleyip silebilir.
  Odaya erişimi olan üyeler yalnızca o odanın bağlantılarını okuyabilir.
  Başka odanın bağlantısı ve varlık bilgisi açığa çıkmaz.
- Yalnızca `https://github.com/<sahip>/<depo>` biçimi kabul edilir.
  Sahip 1–39 ASCII harf/rakam/tire, başı/sonu harf/rakam olmalı ve çift
  tire içeremez. Depo 1–100 ASCII harf/rakam/nokta/alt çizgi/tire; `.`,
  `..` ve `.git` son eki kabul edilmez. Adlar küçük harfe çevrilir.
  Port, kullanıcı bilgisi, sorgu, parça, yüzde kodlama, fazladan yol,
  boşluk ve son eğik çizgi kabul edilmez.
- Oda başına 32 ve yerel veritabanı başına 256 bağlantı. Aynı oda/URL/tür
  tekrar eklenirse aynı kimlik döner; aynı URL'nin türü sessizce değişmez.
- `repo` ve `fork` kullanıcı beyanıdır. Her kayıtta `verified: false`.
- Silme oda ve bağlantı UUID'siyle sınırlıdır. Yeniden ekleme yeni UUID
  üretir; eski silme isteği yeni kayda etki etmez.

## Yerel API

Mevcut yerel kimlik doğrulama ve oda yetkileri uygulanır. Sorgu parametresi
kullanılmaz; yanıtlar önbelleğe alınmaz.

- GET `/api/rooms/:roomId/repositories`: 200, `{links:[...]}`.
- POST aynı yol, JSON `{"url":"https://github.com/example/project","kind":"repo"}`:
  yeni kayıtta 201, yinelenen kayıtta 200, `{link,created}`.
  Aynı URL farklı tür: 409; kapasite aşımı: 429.
- DELETE `/api/rooms/:roomId/repositories/:linkId`: boş gövde veya
  `{}`, 200 `{removed,linkId}`. Başka oda/eskimiş/olmayan UUID aynı
  `removed:false` sonucunu verir.

Bağlantı alanları: `linkId` (UUID v4), `roomId`, küçük harfe
kanoniklenmiş `url`, beyan edilen `kind`, UTC ISO `createdAt`,
`verified:false`. Başka hesap, gizli yol veya kullanıcı verisi bulunmaz.
Türler SDK giriş noktasından dışa aktarılır; otomatik bir repo istemcisi yoktur.

## Dayanıklılık

SQLite şeması v5, mevcut v1–v4 tablolarını değiştirmeden
`room_repository_links` tablosunu ekler. Ekleme/silme transaction içinde
kalıcılıkla ve tam okuma doğrulamasıyla yapılır; hata halinde 503 döner ve
başarılı görünmez. Açılışta katalog biçimi, sınırları ve oda ilişkileri
doğrulanır. Bozuk katalogda diğer kayıtların kurtarma değişiklikleri
başlatılmadan açılış durur. Snapshot içeriğinde de aynı katı katalog
doğrulaması uygulanmalıdır (`validateRoomRepositoryCatalog`).

## Normal oda arayüzü

Seçili oda içinde **Kaynaklar**, üç nokta menüsündeki **Fork / Repo Bağla**,
ayrı **Fork Bağla** ve **Repo Bağla** düğmeleri aynı yerel katalog diyalogunu
açar. Oda üyeleri yalnız açıkça odayla paylaşılan metadata'yı görür;
mevcut owner ve workspace yazma yetkisi, ekleme/kaldırma için gereklidir.
Form yalnız kanonik GitHub depo adresi ile beyan edilen repo/fork türünü
kabul eder. Kullanıcı tam kanonik adresi ayrıca onaylamadan yazma gönderilmez.
Kayıp cevap otomatik tekrarlanmaz, yeniden okuma ile mevcut durum doğrulanır.
Eski link ID'si yeniden eklenmiş yeni kaydı kaldıramaz. Gerçek GitHub
hesabı/remote erişimi, clone/fetch, yerel dosya veya repo içeriği burada yok.
Metadatanın kendisi doğrulanmış repo/fork değildir (`verified:false`).

Yerel gerçek Chromium sentetik fixture: adres doğrulama/kanonikleştirme,
iptal/tekrar engeli, açık onay ve readback, committed lost POST/DELETE,
stale link ID, viewer salt okuma, üyelik çekilince katalog temizlenmesi ve
390px dar görünüm doğrulandı. Gerçek kullanıcı veya GitHub erişimi yoktur.
`UAP_RTC_LOOPBACK=1 PLAYWRIGHT_MODULE=... CHROMIUM_EXECUTABLE_PATH=... node scripts/dashboard-room-repositories-smoke.mjs`

Hazır TypeScript istemci yöntemleri ve doğrulanmış/belirsiz değişiklik sonuçları için [repo SDK kılavuzu](ROOM_REPOSITORY_SDK_TR.md).

### Kod ve yerel dosya önizlemesi (30 Aralık)

**Odalar → Dosya önizle** veya alt oda yönetiminde **Kod / Dosyalar**
ile yalnız bu sekmede açıkça seçilen bir metin/kod dosyası okunabilir.
Dosyayı seçmek içeriğini okumaz; ayrıca **Önizle** düğmesine basmak
gerekir. Uzantı izin listesi, 128 KiB sınırı ve geçerli UTF-8 doğrulaması
uygulanır. İkili/kontrol karakterli dosya reddedilir, Unicode yönlendirme
biçim karakterleri görünür kaçış olarak gösterilir. HTML/JS dahil kod
yalnız düz metin, hiçbir içerik çalıştırılmaz. Dosya adı ve boyutu yerel
görünür; dosya yolu alınmaz. Pencere kapanınca, yeni dosya seçilince veya
oda/kimlik değişince eski içerik temizlenir; gecikmiş okuma sonucu yazılmaz.

Bu bir paylaşılan oda kaynağı, sunucu yüklemesi veya AI erişim izni
değildir. Her kullanıcı yalnız kendi cihazında seçtiği dosyayı görür.
Repo/fork bağlantı kataloğu ayrı çalışır; desteklenmeyen diğer kaynak
bağlama, otomatik disk taraması, dosya yürütme, AI'ya/p2p'ye otomatik
gönderim ve kalıcı depolama yoktur. Gerçek yerel Chromium testinde
sentetik dosyalar kullanılır: `scripts/dashboard-local-file-preview-smoke.mjs`
(`UAP_RTC_LOOPBACK=1`, mutlak Playwright ve Chromium yolları).

### Yerel çalışma klasörü: repo kodunu kendi cihazınızda hazırlama

Oda yönetiminde **Kaynaklar → Yerel çalışma klasörü** yalnız doğrulanmış yerel
Bearer operatörüne, seçilen odanın gerçek sahibiyse ve çalışma alanında yazma
yetkisi varsa açıktır. Önce **Klasörü kontrol et** düğmesini kullanın. Yol
doğrulanabilirse kendi cihazınızda kopyalayıp dosya yöneticinizde açabilirsiniz.
Klasör henüz yoksa kontrol onu oluşturmaz. İsterseniz doğrulanmış yolu kendiniz
oluşturup izinli repo dosyalarını elle yerleştirin. Repo/Fork kaydı bunu otomatik
yapmaz; link ekleme klonlama, GitHub erişimi, kimlik doğrulaması veya kod
çalıştırma değildir.

Yeni ve varsayılan ACP oturumu için beklenen klasör,
yapılandırılmış `UAP_WORKSPACE_ROOT` altındaki
`room-` + oda kimliği SHA-256 özetinin ilk 24 onaltılık karakteridir. Yerel
kalıcı profilde kök, seçtiğiniz profilin `workspaces` klasörüdür. O kök henüz
mevcut değilse/güvenli kanonik yol doğrulanamıyorsa mutlak yol gösterilmez.
Var olan farklı ve özel çalışma dizinleri, devam ettirilen oturumlar veya
eski symlink davranışı hakkında bilgi verilmez. Bu kontrol **mevcut çalışan
AI sürecinin cwd'si, izin eylemi, Git checkout'u veya oda/OS izolasyonu
kanıtı değildir**.

Yerel API: `GET /api/rooms/:roomId/local-work-folder` (sorgu/body yok,
tam yerel Bearer ve tek `x-uap-expected-actor` başlığı). Salt okunur
metadata yanıtı `{roomId,relativeDirectory,status,absolutePath}`. Durum
`directory_present`, `directory_missing` veya `unverified`. Mutlak yol
yalnız doğrulanmış kanonik kök altındaki normal hedef ya da henüz mevcut olmayan
hedef için döner; diğer durumlarda null. İzinler dosya sistemi kontrolünden
önce ve sonra kontrol edilir. Sembolik bağlantılar/junction, UNC/device ve
belirsiz yol reddedilir. Kök ve tek hedef üzerinde lstat/realpath dışında
dosya taraması yapılmaz; Git metadata, dizin içeriği, dosya veya hesap
bilgileri okunmaz. Sonuç özel sekmede kalır, log/oda kaydı/MCP/P2P'ye aktarılmaz,
`no-store`; kullanıcı açıkça kopyalamadan pano değiştirilmez. Kopyalama
öncesi güncel bilgi tekrar okunur. Oda/kimlik/oturum değişiminde gösterim
temizlenir; yetki reddinde kopyalanmaz. Arka plan izleme yoktur.

Yol denetimi kısa süreli metadata kanıtıdır, dosya sisteminin daha sonra
değişmesini veya tüm Windows filesystem türlerini garanti etmez.
Linux'ta geçici sentetik klasör ve gerçek yerel HTTP/Chromium ile, yeni
varsayılan sahte ACP sürecinin cwd'si dahil test edilmiştir. Gerçek Windows
bilgisayarı, kullanıcı reposu veya GitHub hesabı test edilmemiştir.
