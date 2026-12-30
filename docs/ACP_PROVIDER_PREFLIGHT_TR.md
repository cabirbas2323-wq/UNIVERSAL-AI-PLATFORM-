# ACP sağlayıcı kurulumu: host-only aday ön kontrolü

Kullanıcı bir ACP sağlayıcısını başlatmadan önce host, o sağlayıcı için
yerel bir komut adayının görülüp görülmediğini bildirebilir.
`createAcpProviderPreflight`, bu amaçla **açık, isteğe bağlı** bir yerel SDK
yeteneğidir. Sabit Codex, Claude, Gemini ve isteğe bağlı Antigravity (agy) profilleri haricinde sağlayıcı kabul etmez.
SDK'nin kendi filesystem tarayıcısı yoktur; hiçbir komut veya süreç
çalıştırmaz, PATH/iş dizini/environment/hesap/credential okumaz, eklenti
kurmaz, uzak bağlantı başlatmaz. Mevcut ACP launcher davranışı ve diğer sağlayıcı profilleri değişmez.

Bu aşama yüklemenin başarılı olduğunu veya sağlayıcının kullanılabildiğini
doğrulayan gerçek bir kurulum testi değildir. Güvenilen host'un geri
döndürdüğü sınırlı metadata'yı iletir. Gerçek başlatma ve gerçek hesap
doğrulaması ayrı, açık kullanıcı eylemleri olarak kalır.

## Host'un sağlaması gereken sınır

SDK fabrikasını yalnız güvenilen yerel host oluşturur:

```ts
import {
  createAcpProviderPreflight,
  type AcpPreflightCandidate,
  type AcpCandidateMetadata,
} from "universal-ai-platform/sdk";

// Bu iki işlev host'a aittir; aşağıdaki örnek sembolik bağımlılıkları gösterir.
// Gerçek kullanıcı/OS yetkisi, directory allowlist ve metadata sınırı host'ta
// kurulmadan bu yetenek sunulmaz.
declare function isCurrentLocalProcessOperator(): boolean;
declare function inspectAlreadyApprovedLocalMetadata(
  candidate: AcpPreflightCandidate,
): AcpCandidateMetadata;

const preflight = createAcpProviderPreflight({
  metadataBoundary: "host-attested-local-allowlist",
  platform: "windows", // host'un açıkça seçtiği platform: "windows" veya "posix"
  authorize: () => isCurrentLocalProcessOperator(),
  inspectCandidate: candidate => inspectAlreadyApprovedLocalMetadata(candidate),
});

// Başlatma işleminden bağımsız, açık kullanıcı seçimi:
const outcome = preflight.check({ providerId: "codex" });
console.log(outcome.candidateStatus, outcome.installGuidance);
// outcome.verified === false; launchChecked === false;
// authenticationChecked === false
```

`authorize` host'un mevcut yetkili yerel süreç operatörüne bağlanmalıdır.
Sadece kullanıcı tarafından gönderilen aktör adı, oda üyeliği veya viewer/editor
rolü bunun yerine geçmez. Callback her metadata kontrolü öncesi ve sonrasında
yalnız `true` döndürürse sonuç kullanılır. Reddedilirse 403 hatası ve sonuç
yoktur; callback hatalarının ham ayrıntıları aktarılmaz. Fabrika
oluşturmak, SDK import etmek veya sağlayıcı listelemek kontrol başlatmaz.

Host'un `inspectCandidate` sınırı:

- Sadece önceden açıkça seçilmiş, güvenilen **yerel** mutlak dizinler
  kullanılır (öneri: en fazla sekiz dizin). Kullanıcı girdisi, PATH,
  çalışma dizini, göreli yol, UNC/aygıt yolu, uzak veya ağ üzerinden
  bağlanmış diskler kullanılmaz. Dizin/konum seçimi bu SDK sözleşmesine
  hiçbir zaman aktarılmaz; istek yalnız `providerId` kabul eder.
- Host, dizin/kök güvenini ve fiziksel yerelliği platformuna göre bağımsız
  sağlamalı; belirsiz veya ağ üzerinden bağlanmış konumu incelememelidir.
  Node mutlak yol sözdizimi ile dosyanın fiziksel olarak yerel olduğunu
  ispatlayamaz: Windows mapped drive ve POSIX NFS gibi durumlar mümkündür.
  Güvenilen host doğrulayamıyorsa `indeterminate` dönmelidir.
- Verilen sabit aday basename için yalnız izinli dosya metadata'sı
  incelenir. Dizin listesi, dosya içeriği, sembolik link/junction takibi,
  başka isimler, komut çalıştırma veya ağ bağlantısı yoktur. Okuma izni,
  link ve dosya tipi belirsizliğinde `indeterminate` kullanın.
- Uygun aday metadata'sı görülürse `present`, tüm açık güvenli konumlarda
  aday yoksa `not_found`, belirsizse `indeterminate` dönün. Boş/kurulmamış
  allowlist veya güvenilemeyen sınır kesin yokluk kanıtı değildir.
  Callback senkron olmalıdır; asenkron değerler sonuç olarak kabul edilmez.
- SDK bu callback'in gerçek filesystem davranışını bağımsız doğrulamaz
  veya kötü niyetli aynı-süreç kodunu sandbox etmez. Ön koşulları
  sağlayamayan host'a hazır varsayılan tarayıcı sunulmaz. HTTP endpoint,
  uzaktan erişim veya dashboard'dan otomatik tarama yoktur.

## Sonuçların anlamı

Sadece sabit aday adları sınırlandırılmış sırada iletilir: POSIX'te
`codex-acp`, `claude-agent-acp` veya `gemini`; Windows için bunların
`.com`, `.exe`, `.bat`, `.cmd` uzantılı dört geleneksel adayı.
Bu liste Windows cmd/PATHEXT veya POSIX PATH komut çözümlemesinin taklidi
değildir. İlk `present` sonucunda diğer adaylar incelenmeden durulur.

- `candidate_present`: host, izinli metadata sınırında sabit aday gördüğünü
  beyan etti. Kullanılabilir/çalıştırılabilir, doğru sürümde, kurulumu tam
  veya kimlik doğrulaması başarılı olduğu anlamına gelmez.
- `not_found`: bütün sabit aday kontrolleri host tarafından açıkça
  bulunamadı olarak bildirildi. Başka bir konumda sağlayıcı kurulu olabilir.
- `indeterminate`: belirsizlik veya hata var; kesin bulunamadı değildir.

Dönen veri sağlayıcı ID'si, kaba aday durumu, sabit kurulum rehberi ve
`verified: false`, `launchChecked: false`,
`authenticationChecked: false` alanlarıdır. Yol, PATH değeri, ham hata,
dosya içeriği, credential veya adaylara ait özel metadata dönmez. Rehberdeki
komutlar yalnız metindir; SDK kurulum işlemi yapmaz.

Testler gerçek kendi geçici fixture dizininde metadata
(`lstat`/`access`) kullanır; dosya çalıştırmaz ve gerçek AI hesabı yoktur.
Bu, callback sözleşmesinin testi; kullanıcının gerçek kurulumuna ilişkin kanıt
değildir. Gelecekte platforma özgü, güvenilir yerelliği doğrulayabilen host
tarayıcısı veya UI kabul testi ayrı adım olarak değerlendirilebilir.


## Kullanıcı için yerel PATH doktoru

SDK'nin host-attested, seçili allowlist kontrolünü değiştirmeden ayrı bir
isteğe bağlı terminal aracı sunulur. Windows, Linux veya macOS'ta repo kökünde:

```powershell
node scripts/acp-provider-doctor.mjs --trusted-local-path
```

Paylaşılabilir, sadece kaba durumları gösteren JSON için:

```powershell
node scripts/acp-provider-doctor.mjs --trusted-local-path --json
```

**Bu bir kurulum veya giriş testi değildir.** `--trusted-local-path` seçeneği,
kullanıcının mevcut PATH dizinlerinin ve link hedeflerinin güvenilir/yerel
olduğunu bildirdiği açık opt-in'dir. Node mutlak yol sözdiziminden mapped
drive, bind mount, NFS veya fiziksel disk yerelliğini doğrulayamaz. Bunlar
belirsizse çalıştırmayın. UNC/aygıt, göreli, boş ve nokta traversalli konumlar kontrol edilmez;
PATH ve dizin sayısı sınırlandırılır. Windows'ta PATHEXT içindeki `.COM`,
`.EXE`, `.BAT`, `.CMD` uzantıları yapılandırılmış PATHEXT sırasına göre kontrol edilir; diğer uzantılar
çalıştırılmaz veya incelenmez. POSIX'te normal dosya ve X_OK metadata izni,
Windows'ta normal okunabilir uygun uzantılı dosya aranır. Yerel npm tarzı
sembolik linkler yalnız sınırlandırılmış metadata takibiyle değerlendirilir.
Dosya içeriği, credential, hesap, API, eklenti, remote network veya provider
process kontrolü yok. Bu bir shell command resolver değildir; Windows current
directory aramasını, PowerShell alias/işlevlerini veya başka uzantıları taklit
etmez. Provider sürümü, authenticity, login ve ACP readiness doğrulanmaz.

Durumlar:
- `candidate_present`: tek uygun metadata adayı görüldü. Başlatılabilirliği veya kimliği doğrulanmış değil.
- `ambiguous`: birden fazla uygun aday veya uygun aday yanında uygunsuz aday; gerçek seçilecek komut doğrulanmadı.
- `invalid_candidate`: uygun olmayan dosya/dizin veya metadata erişim izni görüldü.
- `not_found`: incelenen güvenli sözdizimli PATH ve uygun uzantılardaki sabit adaylar bulunamadı; başka yerde kurulu olabilir.
- `indeterminate`: eksik/çelişkili PATH, sınır, güvenli olmayan yol sözdizimi veya metadata hatası; kesin yokluk değil.

JSON çıktısı sabit provider ID/basename, kaba durum, `candidates` (none/one/multiple),
`invalidCandidateSeen`, `searchLimited` ve `verified`, `launchChecked`,
`authenticationChecked`, `acpReadinessChecked` alanlarının `false` değerlerinden
oluşur. Yol, PATH, ham hata veya gizli bilgi içermez. CLI exit 0 raporun
üretildiğini, exit 2 yanlış/eksik opt-in argümanını bildirir; hazır olma onayı
değildir. Aracın otomatik çalıştırılması, HTTP/dashboard bağlantısı veya SDK
host scanner olarak kullanılması amaçlanmaz.

Testler geçici boşluklu PATH dizinlerinde gerçek metadata, fake executable,
POSIX link, Windows PATHEXT simülasyonu ve no-execution/secret-leak kontrolleri
kullanır. Bunlar kullanıcının gerçek provider hesabına veya native Windows
başlatmasına ilişkin kanıt değildir.

### Dashboard'da yerel raporu inceleme

Ayarlar → **AI oturumları** → **AI kurulum kontrolü · yerel terminal**.
UAP klasöründe gösterilen komutu kendi güvenilen terminalinizde çalıştırın:

```sh
node scripts/acp-provider-doctor.mjs --trusted-local-path --json
```

Yalnız komutun tek satırlık JSON çıktısını ilgili alana yapıştırıp **Raporu
yerelde incele** düğmesine basın. Tarayıcı yalnız sabit rapor biçimini ve
tutarlılığını kontrol eder. PATH, dosya veya hesabı kendiliğinden taramaz,
yeni HTTP isteği göndermez ve sonucu saklamaz; alan incelemeden sonra
temizlenir. Geçersiz, tekrar eden JSON alanı, doğrulama iddiası veya
beklenmeyen metin reddedilir. Ekran çıktısı yalnız kullanıcı tarafından
sunulan komut adayı metadata'sıdır; sağlayıcının gerçek başlatılması,
kimlik doğrulaması, sürümü veya ACP uyumluluğu anlamına gelmez. 
