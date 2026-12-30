# Universal AI Platform · yerel önizleme

Bu, kendi bilgisayarınızda çalışan **yerel tarayıcı uygulamasıdır**.
Kalıcı bir internet sitesi, yeni AI modeli veya Windows .exe kurucusu
değildir. Paket önceden derlenmiştir; kod derlemeniz gerekmez.

## İlk açılış (Windows)

1. ZIP'i yeni ve boş bir yerel klasöre çıkarın. Güvendiğiniz yayıncının
   paketi olduğundan emin olun. Node.js **22.13+** ve kilitle uyumlu
   kurulu Bun gerekir (ayrıntı: [kurulum rehberi](docs/LOCAL_SETUP_GUIDE_TR.md)).
2. `Start-UAP-Setup.cmd` dosyasını açın. Taze önizlemede **4** seçeneği
   kilitli bağımlılıkları hazırlamak içindir: ağ indirmesi ve yerel
   dosya yazımını ancak komutu görüp açıkça onayladığınızda başlatır.
   Kendiliğinden Bun kurmaz ve profil/AI hesabı oluşturmaz. DNS/ağ
   engelinde otomatik tekrar yapmaz; [sorun giderme](docs/LOCAL_SETUP_GUIDE_TR.md).
3. Hazırlık tamamlanınca sihirbazı yeniden açın. **1** geçici RAM
   demosu, **3** yeni kalıcı yerel profil, **2** mevcut profil içindir.
4. Terminalde gösterilen `http://127.0.0.1:...` adresini tarayıcıda
   açın. Yerel Bearer token'ınızı yalnız bu uygulamanın giriş alanına
   girin; paylaşmayın. Uygulama tarayıcıda açılır, terminal açık kalır.
5. İşiniz bitince terminalde Ctrl+C ile kapatın. Geçici demo
   kalıcı kayıt tutmaz; ayrı kalıcı profilde kayıtlar korunur.

Bağımlılıklar hazırsa `Start-UAP-Browser.cmd` geçici demoyu doğrudan
normal tarayıcıya devretmeyi deneyen isteğe bağlı başlatıcıdır.
Linux/macOS için ilgili `.sh` dosyaları vardır. Fiziksel Windows/macOS
kurulumu ve gerçek hesap kullanımı henüz tam kabul testinden geçmedi.

## Ne kullanabilirim?

- [Oda, görev, kişisel not](docs/ROOM_TASKS_TR.md), [kaynak bağlantıları](docs/ROOM_REFERENCES_TR.md), [yerel çalışma klasörü](docs/ROOM_REPOSITORIES_TR.md).
- [Codex / Claude / Gemini bağlantısı](docs/ACP_SETUP.md): ayrı kurulu
  sağlayıcı ve kendi hesabınız gerekir; bu ZIP giriş yapmaz.
- [MCP ile kendi AI'nıza oda bilgisi](docs/MCP_HOST_BRIDGE_TR.md).
- [Mesajlaşma ve güvenilir sinyal adresi](docs/CLOUDFLARE_SIGNALING_TR.md):
  mevcut Cloudflare kurulumu değiştirilmez; mesajlar şifreli eş
  kanallarında kalır. Gerçek WAN/TURN kabulü ayrıca gereklidir.
- [Paketi doğrulama ve sorun giderme](docs/PREBUILT_PREVIEW_TR.md).

Önizleme manifesti yalnız listelenmiş dosyaların hash ve boyutunu
doğrular; yayıncı imzası veya tüm bağımlılıkların güvenlik garantisi
değildir. Bu paket kişisel profil, token, AI hesabı, kullanıcı dosyası
veya veritabanı içermez.
