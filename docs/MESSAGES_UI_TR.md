# Mesajlaşma

Ana menüden Mesajlaşma bağlantısını açın. /messages ayrı sekmede çalışır. Yeni Oda için güvenilir HTTPS sinyalleşme adresi ve operatörün sağladığı oluşturma anahtarı gerekir. Anahtarı yalnızca doğruladığınız hizmetle kullanın. Daveti güvenli bir kanaldan paylaşın. Katılan kişi hizmet adresini bağımsız olarak doğrulayıp Davet koduyla katıl seçeneğini kullanır. Adres uyuşmazsa bağlantı reddedilir.

Şifreli bağlantı hazır olduğunda Enter gönderir, Shift+Enter yeni satır ekler. Sınır 4000 karakterdir. Her odada bir kurucu ve bir konuk bulunur. Sekmede en çok sekiz bağımsız oda açılabilir. Çok konuklu mevcut akış /peer-group adresindedir. Roller bağlantı durumunu gösterir, kimlik doğrulaması sağlamaz. Saatler yerel cihazdan gelir. Oda adları, taslaklar, sabitleme ve geçmiş yereldir. Oturumu kapatınca geçmiş kaybolur.

WebRTC ve WebCrypto mevcut protokolü kullanır. Sinyalleşme hizmetine sohbet metni gönderilmez. JPEG ve PNG için 5 MB'a kadar, metin, Markdown ve JSON için ilk 4 KB yerel önizleme sağlanır. Dosya aktarımı, DM, ses, görüntülü arama ve ekran paylaşımı kapalıdır.

## Doğrulama

Bun 1.5.0 ile frozen lockfile kurulumu, Node 24.24 ile npm run check, npm test ve npm run build geçti. HTTP testleri güvenlik başlıklarını, ilk gönderim durumunu ve erişim kısıtlarını içerir. Önceki üç ekranın Chromium regresyon kaydı regression/chromium.log dosyasındadır. Karşılaştırma görsellerinde solda özgün referans, sağda geçici test verileriyle uygulama vardır.

Derleme sonrası node scripts/messages-live-smoke.mjs çalıştırılır. PLAYWRIGHT_MODULE ve MINIFLARE_MODULE ilgili modüllerin giriş dosyalarına, CHROMIUM_EXECUTABLE_PATH tarayıcıya, UAP_MESSAGES_OUTPUT ayrılmış çıktı dizinine işaret eder. Yerel testte UAP_RTC_LOOPBACK=1 ve yalnızca yalıtılmış test ortamında UAP_ISOLATED_CHROMIUM=1 kullanıldı. İkinci seçenek tarayıcı sandbox korumasını devre dışı bırakır.

Chromium 158 ve yerel Miniflare/workerd ile üç tarayıcı bağlamında iki bağımsız bağlantı kuruldu. HTTPS istekleri yerel test hizmetine yönlendirildi. Paketli başsız tarayıcıda sentetik mikrofon izni olmadan ilk davet 15 saniyede oluşmadı. Yerel ağ adaylarını toplamak için sahte cihaz ve test bağlamı izni kullanıldı. Gerçek mikrofon kullanılmadı. Uygulamanın kamera ve mikrofon kısıtları korunur. Gerçek WAN, TURN, Cloudflare dağıtımı, fiziksel telefon ve ekran okuyucu denenmedi.

## Çok kişili oda

Mesajlaşma içindeki Çok kişili oda aç bağlantısı /messages-group ekranını ayrı sekmede açar. Kurucu her konuk için ayrı davet oluşturur. İlk davette sinyal adresi sabitlenir. Her davette operatör anahtarı yeniden girilir. Konuk kendi Mesajlaşma ekranındaki Davet koduyla katıl düğmesini kullanır.

Mevcut PeerGroupController ile bir sahip ve en çok sekiz bağımsız konuk bağlantısı yönetilir. Konuk yalnızca sahibi görür ve ona yazar. Sahip her gönderimde hazır alıcıları açıkça seçer. Kullanıcı numaraları yalnızca bağlantıları ayırt eder. Gönderim denemesinden sonra taslak ve seçim temizlenir. Yerel taşıma kabulü okundu veya teslim edildi anlamına gelmez. Kaldır işlemi ilgili bağlantı ve geçmişi, grubu kapat işlemi tüm yerel grubu temizler. Karşı tarafın önceden kaydettiği kopyalar geri alınamaz.

scripts/messages-live-smoke.mjs grup akışını da çalıştırır. Üç Chromium bağlamında iki şifreli bağlantı, klavyeyle açma, tek ve çift alıcı, taslak koruması, konuklar arasında otomatik iletim olmaması, kaldırma ve kapatma denendi. Grup görselleri 1600×900 ve 360 piksel genişlikte alındı. Gerçek hesap, WAN, TURN veya canlı hizmet kullanılmadı. Klasik /peer-group erişimi korunur.

### Geçici taşıma kesintisi (tekil oda)

Şifreli oturum doğrulandıktan sonra tarayıcının yerel bağlantı kullanılabilirliği
`false` olayı, tekil oda görünümünü geçici "toparlanma bekleniyor" durumuna
geçirir: aktif oda kaydı ve yerel taslak/geçmiş korunur, gönderim durur,
önceki seçili ICE yolu artık doğrulanmış gibi gösterilmez. Aynı bağlantı
tekrar kullanılabilir olursa yeni ICE istatistiği gözlenir; önceki gecikmiş
istatistik sonucu yeni bağlantı görünümüne yazılmaz. Kullanılmış davet
yeniden görünmez; kesin kapanış yerel geçmiş/davet/taslağı temizler ve
sonradan gelen eski olaylar odayı tekrar açmaz. Bu, otomatik yeni WebRTC
bağlantısı veya fiziksel WAN yeniden bağlanma garantisi değildir.

`scripts/messages-live-smoke.mjs` için isteğe bağlı
`UAP_PAIR_OUTAGE_REGRESSION=1`, gerçek yerel Chromium/WebRTC ve Workerd
oda bağlantısına **sentetik** tarayıcı connection-state olayı verir.
Gönderim düğmesi ve ICE etiketinin kesintide doğru davranması, yerel taslağın
korunması ve aynı bağlantıda toparlanınca yeni istatistik/etkin gönderim
durumu doğrulanır. Yalnız tekil oda yaşam döngüsü ve bu regresyon için
ek olarak `UAP_PAIR_OUTAGE_ONLY=1` kullanılabilir; varsayılan tam smoke
grup ve trio testlerini yürütmeye devam eder. Gerçek TCP/UDP ağ kesintisi
simüle edilmez.

## İlk kullanım klavye ve boş grup bilgisi

Güvenilir sinyal adresi daha önce kaydedildiyse davetle katılma
penceresi doğrudan davet koduna klavye odağı verir. Escape açan düğmeye
döner. Çok kişili oda ekranı sahibin her misafire ayrı davet oluşturduğu
akışı ve konukların normal Mesajlaşma ekranından katılacağını açıklar;
boş alıcı listesi hazır bir alıcı varmış gibi gösterilmez. Bu değişiklikler
yalnız görsel/klavye yönlendirmesidir; yeni ağ bağlantısı, protokol veya
mesaj paylaşma yeteneği eklemez.
