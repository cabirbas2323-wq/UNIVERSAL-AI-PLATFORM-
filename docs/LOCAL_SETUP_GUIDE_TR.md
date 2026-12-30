# Yerel kurulum sihirbazı

Windows'ta `Start-UAP-Setup.cmd` dosyasını açın. macOS/Linux'ta `sh Start-UAP-Setup.sh` çalıştırın. Node.js 22.13+ ve hedef işletim sisteminde güvenilir kilitli bağımlılıklar gerekir (önizleme paketinde bun install --frozen-lockfile; kaynak paketinde buna ek npm run build). Sihirbaz otomatik kurulum/derleme yapmaz. Sihirbaz yalnız etkileşimli terminalde çalışır; yönlendirilmiş/TTY olmayan çağrıda child başlatmaz.

Üç seçenek sunulur:

1. **Geçici demo:** önce salt okunur `--check`, sonra geçici RAM modunda tek çalıştırmalık yerel token gösterimi. Kalıcı profil veya hesap oluşturmaz.
2. **Mevcut ayrı profil:** dizin yolunu yazın. Başlatıcı önce `--check` yapar, ardından mevcut profili açar. Sihirbaz mevcut profil ayarlarını sıfırlamaz; normal runtime açılırsa kullanıcının kalıcı SQLite verileri olağan uygulama davranışıyla işlem görebilir.
3. **Yeni ayrı boş profil:** yeni mutlak yerel dizin yolu ve açık `evet` gerekir. İlk olarak `--check-new-profile` salt okunur paket/ayar ön kontrolü yapılır: Node, bağımlılık, derleme, arayüz dosyaları ve ayrı profil ile uyumlu çalışma ayarları kontrol edilir; profil ve token oluşturulmaz. Ardından mevcut `local-owner-profile.mjs --init` aracı atomik, yalnız yeni dizin oluşturur. Token yalnız etkileşimli terminalde bir kez gösterilir; güvenilir parola kasasına kaydedin. Sihirbaz sonrasında açmayı ayrıca sorar; `hayır` derseniz yalnız hazırlık yapılır.

Herhangi bir ön kontrolde hata olursa runtime açılmaz. Yeni profil ilk ön kontrolü başarısız olursa profil/token oluşturulmaz; terminalde belirtilen eksik bağımlılık/derleme veya ayar hatasını giderip tekrar deneyin. Sonraki, gerçek profil ön kontrolü başarısız olursa hazır profili ve tokenı koruyun; hatayı giderdikten sonra 2. seçeneği kullanın. Ön kontrol ağ/port erişilebilirliğini veya bütün dosyaların kriptografik bütünlüğünü kanıtlamaz. Yeni profil init hata verirse var olan dizin üzerine yazılmaz. Seçim sırasında Ctrl+C veya q iptal eder; runtime başlatıldıysa Ctrl+C normal sunucu kapanışını ister. Başarısız veya iptal edilen hazırlık yeni başlatma aşamasına geçmez; Windows sarmalayıcı başarısızlıkta mesajın okunması için bekler. Başarısız ön kontrol/hazırlık sıfırdan farklı çıkış kodu döndürür. Sihirbaz çocuk süreçleri yalnız sabit `process.execPath` ve argüman dizisiyle, `shell: false` kullanarak başlatır. Token argüman, URL veya sihirbaz loguna eklenmez; init aracı kendi tokenını yalnız terminale yazar.

Sarmalayıcı ve sihirbaz ağ kurmaz, paket kurmaz, tarayıcı açmaz ve Cloudflare/AI hesabı oluşturmaz. Mevcut `Start-UAP-Preview` geçici demo davranışı aynı kalır.

> Windows davranışı fiziksel Windows makinesinde sınanmadı. Güvenlik kontrolleri mevcut Windows uyumlu profil/launcher araçlarına devredilir; burada Linux PTY/CLI ve portable staging kontrolü çalıştırılmıştır.
