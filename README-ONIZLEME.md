# Universal AI Platform · yerel önizleme

## Windows'ta en kolay başlangıç

1. [Windows portable run 52799727392](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52799727392)
   sayfasından Actions artifact ZIP'ini indirin. Bu dış ZIP'in içinde
   uygulamanın asıl `UAP-Windows-x64-Portable.zip` dosyası bulunur.
2. Dış ZIP'i çıkarın; içindeki UAP ZIP'ini yeni bir yerel klasöre çıkarın.
3. Klasör kökündeki **`Start-UAP-Portable.cmd`** dosyasına çift tıklayın.
   Pakette Node.js çalışma zamanı ve kilitli üretim bağımlılıkları bulunur;
   ayrıca Node.js, Bun veya PATH ayarı gerekmez.
4. Menüden geçici demo veya mevcut/yeni kalıcı yerel profil seçin. Tarayıcıyı
   açma seçeneği isteğe bağlıdır. Terminalde gösterilen yerel `127.0.0.1`
   adresini açın; Ayarlar > Bağlantı'da **Yerel Bearer** seçip tokenı yalnız
   yerel parola alanına girin. Tokenı URL'ye/argümana/loga koymayın. Terminali
   kapatmayın; UAP'yi durdurmak için orada Ctrl+C'ye basın.

Bu paket uygulamayı bu bilgisayarda loopback üzerinde çalıştırır; herkese açık
veya sürekli çalışan bir web sitesi yayımlamaz. Ayarlar'da bölüm listesinden
bir kategori açabilir, aramayla tüm bölümlerde eşleşme bulabilir veya
**Tüm bölümleri göster** ile tam listeye dönebilirsiniz.

Bu artifact run `39b7e5a554a60b4338d97aeb124cbac8f976dff7` commit'inden
üretildi; güncel main değildir. Actions dış ZIP SHA-256:
`b6f25575b97e27bba856aff503904258a564eccff66e8163da33386c59731edc`.
İç UAP ZIP SHA-256: `b28c4f46e2ff67d5efa6f61ded330131f3a692e81b9da33b7f7d6b463b9b8b05`.
Artifact ID `18261306919`, sona erme zamanı `2027-01-29 17:13:22 UTC`.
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
normal kullanıcı başlangıç noktası `Start-UAP-Portable.cmd` olur. Güncel
Windows portable ayrıntıları için [kurulum rehberini](docs/WINDOWS_PORTABLE_SETUP_TR.md)
okuyun.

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

- Son kaydedilen main CI checkpoint'i: [run 52827107165](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52827107165), 4/4 Linux/Windows Node 22/24 işleri. Run 52801087974 daha eski checkpoint kaydıdır; bu sonuçlar yeni branch için CI iddiası değildir.
- Otomatik test matrisi: Node 22 ve 24'te toplam 905/905 test.
- Gerçek yerel Chromium gezinme fixture'ı: normal iç sayfa akışında istemsiz popup yok; oda/davet/taslak uyarısı ve açık ayrı sekme bağlantıları kontrol edildi. Gerçek P2P oturumu veya gerçek kullanıcı hesabı değildir.
- [Kaynak hızlı başlangıç](docs/QUICKSTART_LOCAL_TR.md), [önceden derlenmiş staged preview](docs/PREBUILT_PREVIEW_TR.md) ve [yerel sihirbaz](docs/LOCAL_SETUP_GUIDE_TR.md).

### Otomatik çalışma kaydı talimatı

İsteğe bağlı olarak Ayarlar → İstemler ve izinler bölümünde açılır. Yerel ACP görevlerine kısa kayıt talimatı ekler; kayıt dosyasını UAP değil, kullanıcının kendi AI'sı yönetir. Sağlayıcının iç alt ajanlarının talimatı uygulaması garanti edilmez. Ayrıntılar: [Çalışma kaydı talimatı](docs/WORK_RECORD_INSTRUCTION_TR.md).
