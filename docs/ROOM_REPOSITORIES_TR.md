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
