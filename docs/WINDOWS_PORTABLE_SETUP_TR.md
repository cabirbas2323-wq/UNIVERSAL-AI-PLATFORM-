# Windows x64 taşınabilir paket

## Seçim

İlk kurulumda en az kullanıcı adımı için doğrulanan yol **tek, taşınabilir ZIP**:
resmi Node.js x64 `node.exe`, uygulama dosyaları ve yalnız kilitli üretim
bağımlılıkları paketin içinde. Kullanıcı Node, Bun, PATH veya yönetici
kurmaz. ZIP'i indirip çıkarır, kökteki `Start-UAP-Portable.cmd` dosyasına
çift tıklar; menüden geçici demo veya açıkça seçtiği profil yolunu kullanır.
Tarayıcıyı açmak ayrıca sorulur. Kalıcı profil ve mevcut loopback kimlik
kontrolü korunur.

| Yol | İlk kullanım adımları | Boyut ve güven | Bakım |
| --- | --- | --- | --- |
| Taşınabilir ZIP | Tek ZIP indir, çıkar, başlatıcıya çift tıkla, menüde modu seç | Windows x64 ZIP yaklaşık 38 MB; Node resmi imzalı checksum ile doğrulanır. UAP ZIP'in kendi imzası manifestten ayrıdır. | Orta: Node yaması, Windows bağımlılık kurulumu, hash ve CI |
| Mevcut CMD sihirbazı | UAP ZIP indir/çıkar, Node.js 22.13+ kur, terminal yenile, başlatıcıyı aç; temiz preview'de ayrıca Bun kur/onayla | Küçük UAP ZIP'i; runtime ayrı kurulur. Mevcut güvenlik kontrolleri olgun. | En düşük |
| Kullanıcı seviyeli `.exe` kurucusu | İndir, çalıştır | Node/uygulama boyutu benzer; imzalı kurucu ve SmartScreen güveni için kod imzalama gerekir. Bu repoda imzalı kurulum veya gerçek Windows testi yok. | Yüksek: installer, uninstall/update, imza, test |
| Tarayıcı/PWA | Sayfayı aç; yine de yerel backend/runtime kurup çalıştır | Tarayıcı yerel SQLite ve sahip tokenı için backend ihtiyacını kaldırmaz. | Yüksek: web packaging ve bridge |

Portable ZIP seçildi; tek `.exe` ek imza, kurulum ve bakım maliyeti getirir.
38 MB civarındaki ZIP, küçük staged preview'dan büyüktür; normal kullanıcıdan
Node/Bun kurulumu veya PATH ayarı istemez. CI artifact'i 30 gün saklanır.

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

CI'nin kullanıcıya verdiği Actions artifact'i dış bir ZIP'tir. Dış ZIP,
`UAP-Windows-x64-Portable.zip` adındaki gerçek uygulama ZIP'ini içerir.
Kullanıcı akışı:

1. Actions run sayfasından artifact ZIP'ini indir.
2. Dış ZIP'i çıkar; içindeki `UAP-Windows-x64-Portable.zip` dosyasını yeni,
   normal kullanıcı klasörüne çıkar.
3. Klasör kökündeki `Start-UAP-Portable.cmd` dosyasına çift tıkla.
4. Geçici demo veya profil menüsünü seç; yeni kalıcı profil için ayrı
   onayları ver.
5. İstersen açılış öncesi tarayıcı seçimine `evet` de.

Başlatıcı terminalde yerel `127.0.0.1` adresini gösterir. Dashboard'da
Ayarlar > Bağlantı bölümünden **Yerel Bearer** modunu seçin ve tokenı yalnız
UAP'ın yerel parola alanına girin. Tokenı URL, launcher argümanı veya loga
koymayın. Geçici demo tokenı yalnız o çalıştırmada yaşar; yeni kalıcı profil
tokenı terminalde bir kez gösterilir, güvenli parola kasasına kaydedin.
Terminali UAP çalışırken açık tutun; kapatmak için orada Ctrl+C kullanın.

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
- [Windows portable build run 52799727392](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52799727392)
  tarihsel doğrulama noktasıdır: artifact `18261306919`, üretim commit'i
  `39b7e5a554a60b4338d97aeb124cbac8f976dff7`, sona erme
  `2027-01-29 17:13:22 UTC`. Actions dış ZIP SHA-256
  `b6f25575b97e27bba856aff503904258a564eccff66e8163da33386c59731edc`;
  onun içindeki uygulama ZIP'i SHA-256
  `b28c4f46e2ff67d5efa6f61ded330131f3a692e81b9da33b7f7d6b463b9b8b05`.
  Hosted Windows runner'da portable assembler, `cmd.exe` fixture'ı ve
  Chromium yerel gezinme fixture'ı geçti; bu güncel main build'i değildir.
- Güncel main CI [run 52827107165](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52827107165)
  Node 22/24 Linux/Windows matrisinde 4/4 geçti. Run 52801087974 önceki
  tarihsel checkpoint'tir. Ana test paketi Node 22 ve 24 üzerinde 905/905
  sonuç verdi. Otomatik mock ve sentetik fixture'lar gerçek
  hesap, WAN veya canlı Cloudflare kabulü değildir.
- Gerçek yerel Chromium'da Ana ekran → Mesajlaşma → Odalar → Ayarlar → Ana
  ekran akışında istemsiz popup sayısı 0 oldu. Etkin oda/davet/taslak için
  iptal-devam uyarısı ve bilerek ayrı sekmede açılan bağımsız akışlar test
  edildi. Test gerçek P2P oturumu değildir.
- Fiziksel kullanıcı Windows cihazında Defender/SmartScreen, P2P, profile
  lifecycle veya gerçek internette ilk açılış doğrulanmadı; canlı Cloudflare,
  gerçek hesap ve native imzalı `.exe` de doğrulanmadı. UAP ZIP'i imzalı değil.
