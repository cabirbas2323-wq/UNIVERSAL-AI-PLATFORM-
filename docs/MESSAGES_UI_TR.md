# Mesajlaşma

Ana menüden Mesajlaşma bağlantısını açın. /messages ayrı sekmede çalışır. Yeni Oda için güvenilir HTTPS sinyalleşme adresi ve operatörün sağladığı oluşturma anahtarı gerekir. Anahtarı yalnızca doğruladığınız hizmetle kullanın. Daveti güvenli bir kanaldan paylaşın. Katılan kişi hizmet adresini bağımsız olarak doğrulayıp Davet koduyla katıl seçeneğini kullanır. Adres uyuşmazsa bağlantı reddedilir.

Şifreli bağlantı hazır olduğunda Enter gönderir, Shift+Enter yeni satır ekler. Sınır 4000 karakterdir. Her odada bir kurucu ve bir konuk bulunur. Sekmede en çok sekiz bağımsız oda açılabilir. Çok konuklu mevcut akış /peer-group adresindedir. Roller bağlantı durumunu gösterir, kimlik doğrulaması sağlamaz. Saatler yerel cihazdan gelir. Oda adları, taslaklar, sabitleme ve geçmiş yereldir. Oturumu kapatınca geçmiş kaybolur.

WebRTC ve WebCrypto mevcut protokolü kullanır. Sinyalleşme hizmetine sohbet metni gönderilmez. JPEG ve PNG için 5 MB'a kadar, metin, Markdown ve JSON için ilk 4 KB yerel önizleme sağlanır. Dosya aktarımı, DM, ses, görüntülü arama ve ekran paylaşımı kapalıdır.

## Doğrulama

Bun 1.5.0 ile frozen lockfile kurulumu, Node 24.24 ile npm run check, npm test ve npm run build geçti. HTTP testleri güvenlik başlıklarını, ilk gönderim durumunu ve erişim kısıtlarını içerir. Önceki üç ekranın Chromium regresyon kaydı regression/chromium.log dosyasındadır. Karşılaştırma görsellerinde solda özgün referans, sağda geçici test verileriyle uygulama vardır.

Derleme sonrası node scripts/messages-live-smoke.mjs çalıştırılır. PLAYWRIGHT_MODULE ve MINIFLARE_MODULE ilgili modüllerin giriş dosyalarına, CHROMIUM_EXECUTABLE_PATH tarayıcıya, UAP_MESSAGES_OUTPUT ayrılmış çıktı dizinine işaret eder. Yerel testte UAP_RTC_LOOPBACK=1 ve yalnızca yalıtılmış test ortamında UAP_ISOLATED_CHROMIUM=1 kullanıldı. İkinci seçenek tarayıcı sandbox korumasını devre dışı bırakır.

Chromium 158 ve yerel Miniflare/workerd ile üç tarayıcı bağlamında iki bağımsız bağlantı kuruldu. HTTPS istekleri yerel test hizmetine yönlendirildi. Paketli başsız tarayıcıda sentetik mikrofon izni olmadan ilk davet 15 saniyede oluşmadı. Yerel ağ adaylarını toplamak için sahte cihaz ve test bağlamı izni kullanıldı. Gerçek mikrofon kullanılmadı. Uygulamanın kamera ve mikrofon kısıtları korunur. Gerçek WAN, TURN, Cloudflare dağıtımı, fiziksel telefon ve ekran okuyucu denenmedi.
