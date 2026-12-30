# Universal AI Platform · yerel önizleme

## Windows'ta en kolay başlangıç

1. [Doğrulanmış Windows x64 portable build](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52799727392)
   sayfasındaki `UAP-Windows-x64-Portable.zip` artifact'ini indirin.
2. ZIP'i yeni, yerel bir klasöre çıkarın.
3. Klasör kökündeki **`Start-UAP-Portable.cmd`** dosyasına çift tıklayın.
   Pakette Node.js çalışma zamanı ve kilitli üretim bağımlılıkları bulunur;
   ayrıca Node.js, Bun veya PATH ayarı gerekmez.
4. Menüden geçici demo veya mevcut/yeni kalıcı yerel profil seçin. Tarayıcıyı
   açma seçeneği isteğe bağlıdır; terminali uygulama açıkken kapatmayın.

Workflow artifact'leri 30 gün tutulur. Eskiyse depodaki en yeni başarılı
**Windows portable build** çalıştırmasını açın. Başlatıcı admin istemez,
Windows ayarlarını değiştirmez ve profilin üzerine yazmaz. Bu paket imzalı
bir `.exe` kurucusu değildir. Fiziksel Windows ilk açılışı, gerçek AI hesabı,
WAN ve canlı Cloudflare davranışı doğrulanmış sayılmaz.

## Kaynaktan kurulum

Kaynak ZIP'i ile derlenmiş portable ZIP'i karıştırmayın. Kaynaktan geliştirme
için Node.js 22.13+ ve Bun gerekir; [hızlı başlangıç](docs/QUICKSTART_LOCAL_TR.md)
ve [kurulum sihirbazı](docs/LOCAL_SETUP_GUIDE_TR.md) adımlarını izleyin.
`Start-UAP-Setup.cmd` kaynak/staged-preview yoludur; Windows portable ZIP'te
normal kullanıcı başlangıç noktası `Start-UAP-Portable.cmd` olur.

## Uygulama ve güvenlik sınırları

Ana ekran, Odalar, Ayarlar ve Mesajlaşma uygulama içi bağlantıları aynı
sekmede açılır. Mesajlaşmada etkin oda, davet veya taslak varken ayrılma
onay ister; iptal geçici durumu korur. Dosya eşleştirme, grup oturumu ve
cihaz onayı gibi bağımsız akışlar açıkça ayrı sekmede açılabilir.
Gezinme test kapsamı kaynak depodaki `docs/UI_NAVIGATION_TR.md` dosyasında yer alır.

UAP, kendi cihazınız ve seçtiğiniz AI hesabınız için oda, araç ve izin
altyapısıdır; platforma ait bir model veya planner değildir. Mesajlar
deneysel eşler arasında cihazdan cihaza gider; signaling servisi mesaj
içeriğini saklamaz. Bu, canlı WAN/Cloudflare dağıtımının veya gerçek
hesapların doğrulandığı anlamına gelmez. Kimlik bilgilerini URL'ye,
başlatıcı argümanına veya log'a koymayın.

## Kanıt ve rehberler

- Ana CI: [run 52801087974](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52801087974), 4/4 Linux/Windows Node 22/24 işleri.
- Otomatik test matrisi: Node 22 ve 24'te toplam 905/905 test.
- Gerçek yerel Chromium gezinme fixture'ı: normal iç sayfa akışında istemsiz popup yok; oda/davet/taslak uyarısı ve açık ayrı sekme bağlantıları kontrol edildi. Gerçek P2P oturumu veya gerçek kullanıcı hesabı değildir.
- [Kaynak hızlı başlangıç](docs/QUICKSTART_LOCAL_TR.md), [önceden derlenmiş staged preview](docs/PREBUILT_PREVIEW_TR.md) ve [yerel sihirbaz](docs/LOCAL_SETUP_GUIDE_TR.md).
