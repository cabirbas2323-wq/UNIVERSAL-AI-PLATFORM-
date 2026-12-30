# Windows x64 taşınabilir paket değerlendirmesi

## Seçim

İlk kurulumda en az kullanıcı adımı için doğru hedef **tek, taşınabilir ZIP**:
resmi Node.js x64 `node.exe`, uygulama dosyaları ve yalnız kilitli üretim
bağımlılıkları paketin içinde. Kullanıcı Node, Bun, PATH veya yönetici
kurmaz. ZIP'i indirip çıkarır, kökteki `Start-UAP-Portable.cmd` dosyasına
çift tıklar; menüden geçici demo veya açıkça seçtiği profil yolunu kullanır.
Tarayıcıyı açmak ayrıca sorulur. Kalıcı profil ve mevcut loopback kimlik
kontrolü korunur.

| Yol | İlk kullanım adımları | Boyut ve güven | Bakım |
| --- | --- | --- | --- |
| Taşınabilir ZIP (hedef) | Tek ZIP indir, çıkar, başlatıcıya çift tıkla, menüde modu seç | Node resmi indirme arşivi 37,858,374 bayt; yalnız `node.exe` yeniden ZIP'lendiğinde 34 MiB. Production bağımlılık ağacı açılmış halde 6.9 MiB. Tam ZIP yaklaşık 35–38 MiB beklenir. Node resmi imzalı checksum ile sabit SHA üzerinden doğrulanır. UAP ZIP'in kendi imzası manifestten ayrıdır. | Orta: Node yaması, Windows bağımlılık kurulumu, hash ve CI |
| Mevcut CMD sihirbazı | UAP ZIP indir/çıkar, Node.js 22.13+ kur, terminal yenile, başlatıcıyı aç; temiz preview'de ayrıca Bun kur/onayla | Küçük UAP ZIP'i; runtime ayrı kurulur. Mevcut güvenlik kontrolleri olgun. | En düşük |
| Kullanıcı seviyeli `.exe` kurucusu | İndir, çalıştır | Node/uygulama boyutu benzer; imzalı kurucu ve SmartScreen güveni için kod imzalama gerekir. Bu repoda imzalı kurulum veya gerçek Windows testi yok. | Yüksek: installer, uninstall/update, imza, test |
| Tarayıcı/PWA | Sayfayı aç; yine de yerel backend/runtime kurup çalıştır | Tarayıcı yerel SQLite ve sahip tokenı için backend ihtiyacını kaldırmaz. | Yüksek: web packaging ve bridge |

Portable ZIP seçildi; tek `.exe` ek imza, kurulum ve bakım maliyeti getirir.
35–38 MiB beklenen ZIP, mevcut ~1 MB preview'dan belirgin biçimde büyük olur,
ancak normal kullanıcıdan Node/Bun kurulumu ve PATH ayarı istemez.
Tam ZIP boyutu sadece Windows CI oluşturduğunda ölçülür.

## Runtime doğrulaması

`node-v24.24.0-win-x64.zip` resmi Node indirme hostundan alındı. Arşiv SHA-256
`97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc`
(37,858,374 bayt). Resmi `SHASUMS256.txt.asc` imzası, Node Release Keys
deposunun `aa9c60e03ede6da1e133786ee621a6083b3a5e71` commit'indeki
`gpg-only-active-keys/pubring.kbx` ile doğrulandı; imzalayan parmak izi
`5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`. Arşiv hash'i imzalı checksum
satırıyla eşleşti. Doğrulama Linux ortamında yapıldı; Windows `node.exe`
bu ortamda çalıştırılmadı.

Kaynaklar: [Node.js v24.24.0 LTS](https://nodejs.org/en/blog/release/v24.24.0),
[Node v24.24.0 dağıtımı](https://nodejs.org/dist/v24.24.0/),
[Node.js release keys](https://github.com/nodejs/node#release-keys),
[sabit Node release-keys commit'i](https://github.com/nodejs/release-keys/tree/aa9c60e03ede6da1e133786ee621a6083b3a5e71).

## Bağımlılık ve lisans kapsamı

`express` uygulamanın tek runtime dependency'si. `@types/express`, `tsx` ve
`typescript` build/test için `devDependencies`'e taşındı ve Bun lock'unda
kilitli kaldı. Portable Windows kurulumu için npm lockfile eklendi. Windows
CI `npm ci --omit=dev --ignore-scripts` çalıştırır: yalnız Express ve kilitli
transitif runtime paketleri kurulur; paket kurulum betikleri çalıştırılmaz.

İzole klasörde Bun 1.5.0 ile `bun install --production --frozen-lockfile`
denendi: `express@5.3.0` ve 64 transitif paket kuruldu, `typescript`, `tsx`
ve `@types` kurulmadı. 65 paketin hepsinde lisans beyanı ve LICENSE metni
bulundu: çoğunluk MIT; dört paket ISC, `qs` BSD-3-Clause. Windows CI her
paketin lisans dosyasını korur ve paket sürümü/lisansını
`app/THIRD-PARTY-LICENSES.txt` içinde listeler. Bu Linux çıktısı Windows'a
özgü dosyaların doğrulandığı anlamına gelmez.

## Windows CI yolu

`.github/workflows/windows-portable.yml` yalnız bu dala push'ta veya elle
Windows x64 runner'da çalışır. Akış `bun install --frozen-lockfile` ve
`bun run build` yapar; PowerShell assembler Node 24.24.0 arşivinin sabit
SHA-256 değerini denetler, taze preview stage eder, `node.exe` ile kilitli
production dependencies kurar ve loopback launcher preflight çalıştırır.
`PORTABLE-MANIFEST.json` her pakete dahil dosyanın byte sayısı ve SHA-256'sını
listeler; workflow ayrıca ZIP SHA-256'sını job loguna yazar. `cmd.exe` fixture
`Start-UAP-Portable.cmd`'nin bundled Node, uygulama CWD'si ve Unicode/boşluklu
yolu doğru kullandığını sınar.
Navigation-fix dalındaki workflow ayrıca Playwright Chromium'u kurup yerel
loopback browser fixture'ını çalıştırır; fixture dış hostlara istekleri engeller.

CI çıktısı `UAP-Windows-x64-Portable.zip`. Kullanıcı akışı:

1. ZIP artifact'ini indirip normal kullanıcı klasörüne çıkar.
2. `Start-UAP-Portable.cmd` dosyasına çift tıkla.
3. Geçici demo veya profil menüsünü seç; yeni kalıcı profil için ayrı
   onayları ver.
4. İsterse açılış öncesi tarayıcı seçimine `evet` de.

Başlatıcı PATH'i sadece kendi child process'i için runtime klasörüne ekler.
Windows ayarı yazmaz, admin istemez, kurulum yapmaz. Mevcut profil yolu
üzerine yazılmaz. Defender/SmartScreen davranışı garanti edilmez. UAP ZIP'inin
imzası yok; manifest publisher signature değildir. Node arşivi ayrı olarak
Node Release Team imzasıyla doğrulanmıştır.

## Doğrulananlar ve engeller

- Node.js 24.24.0 resmi x64 ZIP'i ve signed SHASUMS gerçek dosya üzerinde
  doğrulandı.
- Frozen lock'tan Express-only üretim kurulumu, 65 paket ve lisans dosyaları
  Linux sandbox'ında kontrol edildi.
- Windows PowerShell assembler, native `cmd.exe` wrapper fixture'ı ve portable
  build workflow'u önceki taşınabilir commit üzerinde Windows hosted runner'da
  geçti. Navigation-fix dalı Playwright Chromium browser testini ekleyip yeni
  ZIP'i yeniden üretecek.
- Fiziksel kullanıcı Windows cihazında Defender/SmartScreen, P2P, profile
  lifecycle veya gerçek internette ilk açılış doğrulanmadı; UAP arşivi de
  imzalı değil.
