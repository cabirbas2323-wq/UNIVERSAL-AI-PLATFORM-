# Universal AI Platform · gerçek kullanıcı kabul planı

Bu plan üretim güvenliği veya tamamlanmış özellik iddiası değildir. Yerel
önizleme geliştirmeleri ve sahte sağlayıcı testlerinden sonra, kullanıcı
açıkça isterse uygulanacak fiziksel cihaz ve gerçek hesap kabul ölçütleridir.
Canlı Worker, DNS, dağıtım, secret, hesap veya GitHub ana dalı kendi kendine
değiştirilmez. Kullanıcı hesabı, API anahtarı, özel dosya veya konuşma
test raporuna eklenmez.

## 1. Yerel kurulum ve giriş

- Güvenilir kaynak ya da önceden derlenmiş yerel önizleme ZIP'ini yeni bir
  klasöre çıkarın. [Kurulum](QUICKSTART_LOCAL_TR.md) ve
  [önizleme](PREBUILT_PREVIEW_TR.md) kılavuzunu takip edin.
- Windows/Linux/macOS hedefi ayrı test edin. Yerel app yalnız loopback'te
  çalışmalı; kişisel profil, SQLite veritabanı ve kullanıcı kimliği ayrı
  tutulmalı. Windows gerçek kullanıcı kurulumunu hosted CI ile karıştırmayın.
- Uygulamayı açıp Ana ekran, Odalar, Ayarlar ve Mesajlaşma arasında
  gezinmenin çalıştığını; doğru etiketler, klavye erişimi ve karanlık/açık
  temayı kontrol edin. Kullanılamayan eylem gerekçesi görünür olmalı.
- Yedekleme/geri yüklemeyi yalnız atılabilir yerel bir profilde deneyin.
  SQLite yedekleri şifresiz özel veri içerebilir.

## 2. Oda ve kendi AI hesabı

- Bir hazır oda, alt oda ve kendi yerel AI yapılandırmanızı oluşturun.
  Bunlar otomatik olarak bir sağlayıcı başlatmamalı; manuel oda görevlerini
  AI olmadan oluşturup tamamlayın.
- [ACP sağlayıcı kurulum kontrolü](ACP_PROVIDER_PREFLIGHT_TR.md) aday
  metadata'sını gösterir, gerçek giriş veya protokol doğrulaması değildir.
  Gerçek hesap bağlantısı kullanıcıya ait hesapla, kullanıcı açıkça
  yetkilendirdikten sonra ayrı yapılır; ekstra kredi satın alınmaz.
- Aynı AI modelini iki bağımsız oturumda çalıştırın. Sağlayıcının ayrı
  oturum kimliği, doğru oda, özel geçmiş, başlat/durdur/iptal durumunu ve
  kapanıştan sonra süreç kalmadığını doğrulayın. Görevi alan AI'nın kendi
  planını yapması beklenir; UAP otomatik planlayıcı değildir.
- İkinci yerel aktörün izinlerini düşürün; ait olmadığı not, repo, istem
  veya özel kayıt erişimi reddedilmeli. Küçük kullanıcı testinden çıkmadan
  50 gerçek model oturumu veya üretim performansı iddia etmeyin.

## 3. İki fiziksel cihaz ve P2P

- Birbirinden bağımsız cihazlar ve kendi hesapları kullanılır. Her cihazda
  güvenilir sinyal origin'ini ayrı ve açık biçimde onaylayın.
- Mevcut staging Worker zaten varsa yeniden oluşturmayın. Cihaz özelliği
  ve operatör onayı mevcut ise [tek kullanımlık cihaz daveti](DEVICE_ENROLLMENT_INVITES_TR.md)
  ile aynı tarayıcı anahtarı doğrulanır; normal kullanıcı operatör anahtarını
  görmeden kısa oda kodu isteyebilir. Bu pilot anonim kayıt değildir.
- Oda sahibi kısa create grant'i aldıktan sonra ayrı oda/davet eylemi yapar.
  Misafir yalnız bağımsız davet koduyla katılır. Normal grup için her
  misafire ayrı grant ve ayrı şifreli eş bağlantısı gerekir. Oda mesajı
  signaling servisine ya da başka misafire otomatik gitmemelidir.
- Yerel ağı, iki farklı fiziksel internet bağlantısını ve yalnız ayrı
  izinli TURN yapılandırmasını ayrı ayrı test edin. Bağlantı yolunu
  doğrudan/relay/bilinmiyor olarak doğrulayın; sağlayıcının gerçek ücretsiz
  kota ve ağ davranışını ancak o test koşulları için raporlayın.
- Geçici bağlantı kaybında gönderilemeyen hedefi seçme kapanmalı, eski ICE
  gösterimi temizlenmeli ve gönderim otomatik tekrarlanmamalı. Grup
  taslağı kalan hedeflere kendiliğinden yönlendirilmemeli. Sahibin terminal
  olarak kapanması ayrı doğrulanmalı; diğer kullanıcıların cihazlarına
  veya hesaplarına erişim olmamalıdır.

## 4. Ortam farkındalığı

- Önce izinli, ayrı Chromium profilinde yapısal hedef listesi, DOM/AX
  öğeleri, boyut, seçili checkbox/radio/switch durumları ve olay örneği
  denenir. Görsel algılama kullanıcının AI'sına aittir; gerekirse açık
  izinle ekran görüntüsü ayrı alınabilir.
- Fiziksel Windows Touchpoint ve diğer masaüstü adaptörleri ayrı
  destek/kurulum testleridir. Yerel headless Chromium veya sentetik
  Windows yardımcı süreç bilgisi fiziksel ekran testi değildir.
- Godot veya mevcut desteklenen oyun motorunun güvenilir yerel exporter
  API'sinden oyun durumu, dünya kimliği, birim, örnek tick ve konum
  doğrulanır. Oyunun fiziksel piksel/ekran koordinatı diye yorumlanmaz.
  Uygulama kontrolü, eylemi göndermekten değil ön/son kanıt eşleşmesinden
  başarı alır. Sonuç belirsizse unverified olarak kaydedilir.

## 5. Kaydedilecek kanıt ve karar

Her senaryo için uygulama commit/ZIP SHA, işletim sistemi ve sürümü,
açık test kapsamı, başarılı/başarısız/doğrulanamadı sonucu, yalnız gerekli
ve gizli veri içermeyen log veya ekran görüntüsü kaydedilir. Sahte model,
yerel loopback, gerçek fiziksel cihaz, gerçek hesap ve WAN testleri ayrı
etiketlenir.

Üretim öncesi bağımsız güvenlik incelemesi, key/session izolasyonu,
gerçek hesap ve fiziksel internet testleri, izin denetimi, performans ve
fiziksel Windows/macOS kurulum kabulü açık kalabilir. Test sayısı tek başına
projenin tamamlanma yüzdesi değildir; [güncel engeller](../BLOCKERS.md)
ve [proje hedefi](PROJECT_VISION_TR.md) ayrı değerlendirilir.
