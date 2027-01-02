# Mesajlaşma

Ana menüdeki **Mesajlaşma** normal uygulama sayfasını aynı sekmede açar. İlk ekranda iki yol vardır: oda sahibi **Oda aç**, davet alan kişi **Davete katıl** seçer. Sayfa açılınca oda veya ağ bağlantısı kurulmaz; işlem yalnız formu geçerli bilgilerle gönderdiğinizde başlar.

## Oda aç

1. Güvenilir kaynaktan aldığınız HTTPS sinyal adresini girip doğrulayın. Sinyal hizmeti cihazları tanıştırır; sohbet metnini taşımaz. Adresi bu cihazda güvenilir olarak kaydetmek isteğe bağlı bir yerel tercihtir.
2. Operatörden ayrı ve güvenli kanalla aldığınız **kısa süreli, tek kullanımlık oda oluşturma kodunu** girin. Bu kod global operatör sırrı değildir; global sır bu forma yazılmaz. Daha önce operatörce onaylanmış cihaz özelliği etkinse, yalnızca o cihazdaki yerel onayı kullanıp kısa kod istemek de isteğe bağlıdır. Bu seçenek yeni cihaz onayı oluşturmaz.
3. Oda açılınca uygulamanın verdiği özel davet kodunu yalnız katılacak kişiyle güvenli bir kanaldan paylaşın. Davet kodu oda oluşturma kodundan ayrıdır.

## Davete katıl

Misafir hesabı, oda adı veya operatör anahtarı kullanmaz. Oda sahibinden gelen özel davet kodunu girer. Bu cihazda daha önce güvenilir adres kaydedilmemişse, sahibin verdiği HTTPS sinyal adresini ayrıca doğrulayıp forma girin; daha önce doğrulanıp kaydedilmiş adres otomatik kullanılır. Yanlış adresle bağlantı reddedilir. Davet kodu veya mesajlar tarayıcı depolamasına kaydedilmez.

Şifreli bağlantı hazır olduğunda Enter gönderir, Shift+Enter yeni satır ekler. Sınır 4000 karakterdir. Her odada bir kurucu ve bir konuk bulunur. Sekmede en çok sekiz bağımsız oda açılabilir. Çok konuklu mevcut akış /peer-group adresindedir. Roller bağlantı durumunu gösterir, kimlik doğrulaması sağlamaz. Saatler yerel cihazdan gelir. Oda adları, taslaklar, sabitleme ve geçmiş yereldir. Oturumu kapatınca geçmiş kaybolur.

Yerel masaüstü web uygulamasında açık oda varken Ana Ekran, Odalar veya Ayarlar'a geçmek artık bağlantıyı kapatmaz. Mesajlaşma sekmesi bellekte açık kalır; yönetim ekranındayken gelen yeni mesaj sayısı menüde görünür. Geri dönünce taslak ve geçmiş korunur. Sekmeyi kapatmak, gerçek yenileme veya odadan ayrılmak bağlantıyı sonlandırır. Bu davranış mobil mesajlaşma-only APK için geçerli değildir.

WebRTC ve WebCrypto mevcut protokolü kullanır. Sinyalleşme hizmetine sohbet metni gönderilmez. Mesaj geçmişi, oda adı ve taslaklar bu sekmede tutulur; sekme kapanınca kaybolur. Tema tercihi ayrı, aynı kökene ait görünüm kaydıdır ve kimlik, oda, davet veya mesaj saklamaz. JPEG ve PNG için 5 MB'a kadar, metin, Markdown ve JSON için ilk 4 KB yerel önizleme sağlanır. Dosya aktarımı, DM, ses, görüntülü arama ve ekran paylaşımı kapalıdır.

## Doğrulama

Bun 1.5.0 ile frozen lockfile kurulumu, Node 24.24 ile npm run check, npm test ve npm run build geçti. HTTP testleri güvenlik başlıklarını, ilk gönderim durumunu ve erişim kısıtlarını içerir. Önceki üç ekranın Chromium regresyon kaydı regression/chromium.log dosyasındadır. Karşılaştırma görsellerinde solda özgün referans, sağda geçici test verileriyle uygulama vardır.

Normal form, boş durum ve klavye akışları için `node scripts/messages-empty-accessibility-smoke.mjs` yerel Chromium ile çalışır. Tam sentetik WebRTC/Worker denemesi istenirse `node scripts/messages-live-smoke.mjs` kullanılır; `PLAYWRIGHT_MODULE`, `MINIFLARE_MODULE`, `CHROMIUM_EXECUTABLE_PATH` ve `UAP_MESSAGES_OUTPUT` fixture ortamını gösterir. Yerel testlerde `UAP_RTC_LOOPBACK=1` gerekir. `UAP_ISOLATED_CHROMIUM=1` yalnızca yalıtılmış test ortamında tarayıcı sandbox korumasını devre dışı bırakır.

Eski Chromium/Miniflare/workerd sonuçları tarihsel sentetik fixture kayıtlarıdır. Güncel ilk kullanım doğrulamasında yalnız yerel sayfa/loopback akışı test edilir; Miniflare olmadan gerçek P2P sonucu iddia edilmez. Gerçek hesap, WAN, TURN veya canlı Cloudflare dağıtımı bu testlerin parçası değildir.

Chromium 158 ve yerel Miniflare/workerd ile üç tarayıcı bağlamında iki bağımsız bağlantı kuruldu. HTTPS istekleri yerel test hizmetine yönlendirildi. Paketli başsız tarayıcıda sentetik mikrofon izni olmadan ilk davet 15 saniyede oluşmadı. Yerel ağ adaylarını toplamak için sahte cihaz ve test bağlamı izni kullanıldı. Gerçek mikrofon kullanılmadı. Uygulamanın kamera ve mikrofon kısıtları korunur. Gerçek WAN, TURN, Cloudflare dağıtımı, fiziksel telefon ve ekran okuyucu denenmedi.

## Çok kişili oda

Normal **Mesajlaşma** sayfasındaki çok kişili oda bağlantısı `/messages-group` ekranını bilerek ayrı sekmede açar. Bu ayrı akışta kurucu her konuk için ayrı davet oluşturur. İlk davette sinyal adresi sabitlenir. Her davet için de operatörün ayrı verdiği kısa ömürlü oluşturma kodu kullanılır; global operatör sırrı davet formuna yazılmaz. Konuk normal Mesajlaşma ekranındaki **Davete katıl** yolunu kullanır.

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
