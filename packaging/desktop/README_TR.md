# Yerel masaüstü kararı

Kaynak commit `690568cdf5e785a145a871c8eaf649265e0b2651`, tree `eb1a74f8d5a86f10ac542ef397127d50b34e11b1`. Yalnız packaging/desktop altında window.mjs, window.test.mjs ve bu rapor eklendi. Ayrı detached klonda mevcut node_modules kopyalandı. Frozen kurulumun tekrarlanabilirliği ölçülmedi.

**İlk adım** güvenilen geliştirme makinesinde isteğe bağlı kurulu Chromium uygulama penceresi. Node sunucusu ön planda kalır. Yerel köprü, ek paket ve ikinci sunucu yok. Bağımsız kurulum ve güvenilir pencere ömrü gerekirse Windows'ta WebView2, üç işletim sisteminde Tauri ile aynı Node sürecini ayrı çalıştırma yönünde ilerleyin.

## Sınırlar ve kullanım

Yalnız güvenilen, derlenmiş kaynakta ve mevcut deneme profiliyle kullanın. Kurulu tarayıcının gerçek çalıştırılabilir dosyasını ve imzasını kendiniz doğrulayın. Ortamdan gelen yürütülebilir yol güven sınırıdır. Kod imza kontrolü yapmaz. Temiz terminal kullanın. NODE_OPTIONS, ön yüklemeler, vekil ayarları, hesap bilgileri veya UAP ayarları taşımayın. Windows PowerShell örneğinde yolları yerel kurulumla eşleştirin.

```powershell
$env:UAP_DESKTOP_BROWSER = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
node --import ./packaging/desktop/window.mjs scripts/launch-local.mjs --profile 'C:\Users\Example\AppData\Local\UAP\Trial' --port 0
```

Linux ve macOS'ta aynı Node komutuna mutlak profil yolu verin, değişkeni export ile ayarlayın. macOS'ta .app içindeki gerçek ikili gerekir. Node tabanı 22.13+. Deney yalnız Linux sentetik süreçlerle sınandı. Platform kendi bağlanan HTTP sunucusunun süreç içi hazır olma olayını yayınlar; genel Node dinleyici olayı, diğer dinleyiciler veya log ayrıştırması kullanılmaz. Olay yoksa pencere açılmaz. Port önceden ayrılmaz ve başka süreçten hazır mesajı kabul edilmez. Aynı süreç kodu güvenilmelidir.

Başlatıcı development modunda kalır. Yalnız --profile ve --port 0 kabul edilir. Geçici sahip TTY kuralı ve --dev yolu kullanılmaz. Sunucu 127.0.0.1 üzerinde gerçek portu seçer. src/server.ts Host ve portu, varsa Origin eşleşmesini denetler. Bearer mevcut arayüzden elle girilir. Tarayıcıya URL, dosya veya ortam üzerinden kimlik aktarılmaz. owner-auth.json yalnız özeti saklar. Profilde workspace.sqlite ve workspaces kalır. Windows'ta kullanıcıya özel ACL doğrulayın, POSIX'te profil 0700 ve kimlik 0600 olsun. Profil, geçici tarayıcı verisi ve sürüm dizinlerini ayrı tutun. Önerilen kalıcı kökler LocalAppData, XDG_DATA_HOME ve ~/Library/Application Support altında UAP.

[Her açılışta yeni tarayıcı dizini](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/user_data_dir.md) işletim sisteminin güvenilir kullanıcı geçici alanında uap-window- önekiyle oluşturulur. Politika dizin seçimini geçersiz kılabiliyorsa kullanmayın. Tarayıcı ağ trafiği oluşturabilir, ilk kurulum ekranı gösterebilir, dış bağlantı açabilir ve veri bırakabilir. App-mode gezinmeyi sınırlamaz. Adres çubuğu görünmediğinden ve sunucu kapanınca port yeniden kullanılabileceğinden gerçek sırlarla kullanmayın. Aynı OS hesabındaki kötü amaçlı sürece karşı koruma yok.

Önce pencereyi kapatın, ardından terminalde bir kez Ctrl+C verin ve çıkışı bekleyin. SIGINT/SIGTERM ile sunucu istek kabulünü durdurur, MCP ve ACP oturumlarını sonlandırır, SQLite'ı kapatır. Pencere çıkışı güvenilir bir kapanış sinyali değildir. Sunucu kapanırken yalnız gerçekten başlatılmış ve takip edilen doğrudan tarayıcı sürecine durma sinyali gönderilir; üç saniye sonra gerekirse aynı süreç zorla kapatılmaya çalışılır. Ayrılan pencere/alt süreçlerin tamamen kapanması garanti değildir. Tarayıcı çalıştırılamazsa terminali kontrol edin. Geri dönüş için --import ve onu izleyen modül yolunu çıkarın, ortam değişkenini kaldırın. Tarayıcı tamamen durunca yalnız bu denemenin geçici dizinini temizleyin. Profil silinmez.

## Alternatifler

| Seçenek | Disk, bellek ve lisans | Başlatma, güncelleme ve WebRTC |
|---|---|---|
| Kurulu Chromium / Edge | Ek motor paketi yok. Ayrı profille çok süreçli tarayıcı ve önbellek maliyeti var. Kurulu ürünün lisansı geçerli, yeniden dağıtım yok. | Motoru tarayıcı günceller. Bayraklar ürün ve politikaya bağlı. Mevcut Chromium WebRTC yoluna en yakın deney. Pencere ve izin kontrolü sınırlı. |
| [Electron](https://github.com/electron/electron) | MIT ve üçüncü taraf bildirimleri. Chromium ve Node paketlenir. Ayrı Node tutulursa ek disk ve süreç maliyeti var. | Tutarlı Chromium sürümü. [Sandbox, contextIsolation, nodeIntegration kapalı, gezinme ve izin kısıtları](https://www.electronjs.org/docs/latest/tutorial/security) gerekli. [Motor yamaları uygulama sürümüyle](https://www.electronjs.org/docs/latest/tutorial/updates) gelir. Linux için dağıtım kanalı planlayın. |
| [Tauri 2](https://github.com/tauri-apps/tauri) | MIT veya Apache-2.0. Küçük Rust kabuğuna Node ve WebView süreçleri eklenir. Rust derleme zinciri gerekir. | Windows WebView2, macOS WKWebView, Linux WebKitGTK. WebRTC ve izin davranışı her motorda ayrı sınanmalı. Uzak kökene komut yetkisi vermeyin. [İmzalı güncelleme](https://v2.tauri.app/plugin/updater/) desteklenir. |
| Doğrudan sistem WebView | Platform başına yerel kod. [WebView2 Evergreen](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) paylaşılır, Fixed Version ek disk ve yama sorumluluğu getirir. Microsoft dağıtım koşulları ve diğer platform SDK lisanslarını ayrıca inceleyin. | Önceden kurulu runtime yoksa durun. Gezinme, yeni pencere ve medya izinleri host tarafından sınırlandırılabilir. Kapanışı yerel host yönetir. |

[Microsoft](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-supported-operating-systems) Windows 10 22H2 için Edge ve WebView2 desteğini en az Ekim 2028'e kadar belirtiyor. OS güvenlik güncellemelerini ayrıca doğrulayın. RAM sıralaması ölçülmedi. Aynı cihazda soğuk başlangıç, boşta ve iki eşli DataChannel aktarımı sırasında süreç ağacı özel belleği, profil büyümesi ve kapanış sonrası kalan süreçleri karşılaştırın. SDP/ICE, kanal kopması ve yeniden bağlantıyı yerel test eşleriyle sınayın. Kamera/mikrofon varsayılan kapalı kalsın.

## Dağıtım öncesi

- Node'un yerleşik node:sqlite desteğini koruyun. Bun kilidindeki esbuild gibi platform ikililerini başka OS'ten taşımayın. Electron içindeki Node/SQLite eşdeğerliğini varsaymayın. Hedef OS ve mimaride doğrulanmış Node, üretim bağımlılıkları ve lisans bildirimleriyle ayrı imzalı paket üretin.
- Mevcut staging dar izin listesi bu deneyi dışarıda bırakır. Manifest kurulu bağımlılıkları doğrulamaz. Güvenilir dış doğrulayıcı ile imzalı sürüm, platform, paket özeti ve manifest özetini başlatmadan doğrulayın. Eski sürüme saldırıyı engelleyin. Yeni dizine kurun, profil yedeği ve şema uyumu kontrolünden sonra atomik geçin. Hata halinde son güvenilen uyumlu sürümü ve gerekirse yedeği geri yükleyin.
- Ürün kabuğu tek örnek kilidi alsın. Node ile özel IPC üzerinden dinleme adresini ve kapanış onayını doğrulasın. Yalnız o kökende gezinmeye izin versin. Sunucu ölürse görünümü kapatsın. Windows'ta zorla kill yerine önce IPC ile drain, süre aşımında yalnız sahip olunan süreç ağacı için Job Object, Unix'te ayrı süreç grubu kullanın. ACP komutları açık onaylı, shell kapalı ve ortam sınırlı olsun. Bunlar prototipte yok.

## Linux ham sonuçları

```text
$ npm run build
> universal-ai-platform@0.2.0 build
> tsc
$ node --test packaging/desktop/window.test.mjs
✔ rejects dev, fixed port and PATH lookup (446.10658ms)
✔ actual launcher, fake window, isolated SQLite, signal shutdown (568.39657ms)
ℹ tests 2
ℹ suites 0
ℹ pass 2
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1255.339142
$ node scripts/stage-local-preview.mjs --output /tmp/uap-desktop-stage
UAP local preview staged and verified: 241 allowlisted files. Locked dependencies must be installed on target OS; no install/build on target performed.
PREVIEW_MANIFEST_SHA256=76289608d405be83fe97a969d3ac3a724b0f6b0dc52bb32080d0e65214a343d6
$ node scripts/stage-local-preview.mjs --verify /tmp/uap-desktop-stage
UAP preview verified: 241 listed files; installed dependencies and other user data not checked.
PREVIEW_MANIFEST_SHA256=76289608d405be83fe97a969d3ac3a724b0f6b0dc52bb32080d0e65214a343d6
```

Sahte tarayıcı ve sentetik özet kullanıldı. Gerçek sunucu GET / 200, kimliksiz /api/workspaces 401, yabancı Origin 403 ve SIGTERM sonrası çıkış 0 doğrulandı. Windows entegrasyon testi atlanır. EXE, fiziksel cihaz, gerçek pencere, macOS, WebRTC, canlı sağlayıcı ve güncelleme denenmedi.

## Bağımsız entegrasyon kontrolü (30 Aralık)

Yama ayrıca güncel aday dal üzerinde Node 22.13.0 ve 24.24.0 ile
ayrı ayrı 2/2 başarılı test verdi. Yalnız sahte tarayıcı çalıştırıcısı ve
sentetik SQLite profil kullanıldı. Mevcut sürümde Chromium uygulama
penceresi bir dağıtım özelliği değildir: normal başlatıcı ve önizleme ZIP'i
değişmedi; bu klasör önizleme paketinin dışında kalır. Yalnızca ayrı,
tek kullanımlık deneme profiliyle ve gerçek kişisel veriler, AI hesapları
veya kalıcı anahtarlar olmadan inceleyin. Güvenli kapalı yerel gezinme,
host-pencere ömrü yönetimi ve imzalı platform paketi doğrulanana kadar
genel kullanıma sunmayın. Gerçek Windows/macOS pencere testi yok.

## 30 Aralık sonraki yaşam döngüsü kontrolü

Kaynak prototip artık genel ilk HTTP dinleyicisini kullanmaz; UAP'ın
kendi gerçek dinleyicisi hazır olduğunda süreç içi sinyal alır. Ayrı
test dinleyicisi açık tutulduğunda bile doğru UAP portunu seçer.
Linux'ta grafik oturumu ipucu yoksa çalıştırma önceden reddedilir.
Metadata ve mevcut deneme profili için aynı komutun sonuna
`--check` eklenebilir; hiçbir tarayıcı, sunucu veya DB başlatılmaz.
Bu kontrol kurulum, imza ve gerçek pencere doğrulaması değildir.
Tarayıcıya arka plan ağı, uzantılar ve otomatik bileşen güncellemesini
azaltmayı amaçlayan bayraklar verilir; ağ izolasyonu garantisi değildir.

Node 22.13 ve 24.24 Linux testinde dört deney testi geçmiştir:
hatalı seçenek, doğru portlu yerel SQLite/sahte tarayıcı, başka
dinleyiciyi yok sayma ve doğrudan takip edilen sahte tarayıcıyı sunucu
kapanınca durdurma, ayrıca salt ön kontrol ve grafik oturumsuz durumda
başlatmayı reddetme. Bu çalışma bilgisayarında tam Chromium yürütülebilir
dosyası ve X11/Wayland oturumu yoktu; **gerçek yerel masaüstü penceresi
doğrulanmadı**. Mevcut headless Chromium UI testleri ayrı kanıttır.
Önizleme ZIP'i hâlâ yerel tarayıcı arayüzüdür, masaüstü EXE değildir.
