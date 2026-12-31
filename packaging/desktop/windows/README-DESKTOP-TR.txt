UAP Windows masaüstü kabuğu — x64

UAP.DesktopHost.exe mevcut dashboard'u WebView2 penceresinde gösterir. Node.js 24.24.0 runtime paketin runtime klasöründedir. Microsoft Edge WebView2 Evergreen Runtime cihazda kurulu olmalıdır; masaüstü host ayrıca browser engine indirmez. Uygulama yeni profil yaratmaz ve mevcut yerel profili kullanır. İlk açılışta owner-auth.json içeren daha önce kurulmuş bir profil klasörünü seçin. Seçim yalnız bu Windows kullanıcısının LocalAppData altına kaydedilir.

Build (Windows x64, .NET 10 SDK, Node.js 24.24.0 ve mevcut repo bağımlılıkları):
  npm ci
  npm run build
  npm test
  node --test packaging/desktop/windows-host.test.mjs packaging/desktop/window.test.mjs
  ./packaging/desktop/windows/build-portable.ps1 -OutputDirectory "$env:TEMP/UAP-Windows-x64-Desktop"

Betik resmi NuGet.org kaynağından sabit sürümlü Microsoft.Web.WebView2 paketini restore eder, self-contained win-x64 host üretir, Node+UAP portable dosyalarını dahil eder, manifest/hash yazar ve ZIP'i temiz klasöre çıkarıp kontrol eder. Çıktı: UAP-Windows-x64-Desktop.zip. PORTABLE-MANIFEST.json yerel bütünlük listesi; yayıncı imzası değildir. Kurum politikasında bağımlılık restore engelliyse kaynak indirme/kurulum bypass edilmemelidir.

Pencere yalnız 127.0.0.1 UAP dinleyicisinin gerçek hazır satırı geldikten sonra açılır. Dış origin gezinmesi ve yeni pencereler kapalıdır; web izinleri varsayılan reddedilir, DevTools kapalıdır. Pencere kapatılırken sabit tek satırlı stdin kontrolü UAP'ın mevcut SIGTERM drain yolunu çağırır. WebView2 verisi LocalAppData\UAP\Desktop\WebView2 içinde kalır; sunucu verisi seçilen UAP profilinde kalır. Bu kabuk uzaktan erişim veya yeni otomasyon yüzeyi sağlamaz.

Linux geliştirme ortamında UAP yerel sunucusu, loopback auth sınırı, profil ve masaüstü kapanış kontrolü sentetik fixture ile sınanabilir. Bu, gerçek WebView2 penceresi veya Windows x64 paket testinin yerine geçmez. WebView2 Evergreen Runtime ve fiziksel Windows pencere/izin/kapama testi ayrıca yapılmalıdır.
