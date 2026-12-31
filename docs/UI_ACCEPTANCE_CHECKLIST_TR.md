# Arayüz kullanılabilirliği ve kabul kontrolü (TR)

Bu kontrol listesi, geliştiricinin uygulamayı gerçekten açıp gözlemlediği
durumları, yalnızca düğmenin görünür olmasından ayırır. Kullanıcı hesabı,
parola, yerel Bearer veya Cloudflare anahtarını rapora eklemeyin. Yerel
denemeler için boş, geçici bir profil kullanın.

## 30 Aralık 2026 başlangıç denetimi

Taban: `62fb2175bc0a256e7138d89815ae0e87d6a77c2d` (main).
Linux sanal bilgisayarı, gerçek Chromium, 1600×950, Node 24.24, kilitli
önizleme bağımlılıkları. 117 tıklama (tekrarlanan gezinme dahil) ve 54
farklı düğme/işlem adı gözlemlendi. Bu, tüm işlevlerin uçtan uca test
edildiği veya 54 bağımsız özellik olduğu anlamına gelmez.

| Alan | Gözlenen sonuç |
| --- | --- |
| Ana ekran / Odalar / Ayarlar | Sayfa geçişleri, yerel kimlik doğrulama, sekiz hazır oda şablonunun açılması ve boş çalışma odasının oluşturulup listede doğrulanması başarılı. |
| Oda yönetimi | AI yapılandırma kaydı eklenebildi; oda ayarı, yerel dosya önizleme, repo/fork ve MCP yönetim pencereleri açıldı. Pencerenin açılması dış hizmete bağlantı kanıtı değildir. |
| Üç nokta menüsü | Başlangıçta AI kaydı silme, diğer kaynak ekleme, oda türünü değiştirme ve odayı silme açıkça desteklenmiyor. |
| AI oturumları | Gerçek Codex başlatma denemesi yerel ACP komutu yokken HTTP 503; resmi köprü kurulduktan sonra ayrı, kimlik bilgisi içermeyen ortamda yine 503. Aktif AI sayısı 0 kaldı; modelden gerçek yanıt alınmadı. |
| Mesajlaşma | Yeni oda ve davet pencereleri, sinyal adresi ve tema geçişi açıldı. Özel DM, sesli/görüntülü arama, ekran paylaşımı, sohbet içinden dosya gönderme ve sesli mesaj desteklenmiyor. Ayrı deneysel dosya aktarımı aynı özellik değildir. |
| Koşullu düğmeler | Görev listesi ve istem gönderme için yetkili/uygun gerçek oturum; oda mesajı için bağlantı; gözlem için etkin adaptör ve doğru ortam kimliği gerekir. |

Bu denetim dış ağdaki iki fiziksel cihazı, Cloudflare canlı dağıtımını,
gerçek oturum hesabını, Windows yerel kurulumu veya OS sandbox'ını
doğrulamaz. Kullanıcının bağlı Cloudflare hizmetiyle değişiklik yapılmadı.

## Her yeni sürüm için kabul kapıları

1. **Boş yerel profil**: giriş yapılmadan özel işlemlere erişilemez;
   yerel Bearer doğrulanınca odalar yüklenir. Geçersiz tokenı işleyen
   arayüzde hesap/anahtar görüntülenmez. Yeni boş oda ve bir alt oda
   oluşturma, listede yeniden okuma ile doğrulanır. Oda adı arama ve
   temizleme doğru sonuç verir. Oda ayarı mevcut oda kapsamını korur.
2. **AI yapılandırması**: kayıt oluşturma, süreç başlatmadan doğrulanır.
   Çalışan sağlayıcı yoksa aktif sayaç artmaz. Başlatma hatası nedenini
   güvenli biçimde bildirir; kayıp cevapta otomatik tekrar başlatılmaz.
   Gerçek sağlayıcıya test istemi ancak kendi hesabı ile açık yetki ve
   gerekli kurulum olduğunda gönderilir. Mock yanıt, gerçek AI sonucu
   olarak raporlanmaz.
3. **Oda yönetimi**: menünün desteklediği işlemler gerçek izin kapsamıyla
   açılır. Desteklenmeyen işlemler görünür, açıklayıcı ve kapalı kalır;
   yalnızca rengi değiştirilerek çalışıyor gibi gösterilmez. Silme ve
   taşıma için başka oda, aktif süreç, izin/hassas geçmiş ve eski
   revizyon senaryoları korunur. Tehlikeli işlemlerde açık kullanıcı
   onayı; bir sonraki okuma ile sonuç doğrulanır.
4. **P2P**: kullanıcıya geçici oda daveti ile yerel çalışma odasının ayrı
   kavramlar olduğu anlatılır. Güvenilen sinyal origin kontrol edilir;
   global operatör anahtarı kullanıcı arayüzüne veya davete yazılmaz.
   Yerel fixture ile davet, iki ayrı tarayıcı profili, bağlantı kaybı,
   sahip ayrılınca kapanma ve mesajın sinyal sunucusuna gönderilmemesi
   sınanır. İnternet/gerçek TURN testi ayrı kanıt gerektirir.
5. **Erişilebilirlik**: klavye, görünür odak, başlık/etiket, hata durumunun
   ekran okuyucuda duyurulması, açık/koyu kontrast ve farklı ekran
   genişliklerinde menülerin kullanılabilirliği kontrol edilir.
   Kapalı düğmenin sebebi yalnız soluk renge dayanmamalıdır.
6. **Rapor**: sürüm/commit, tarayıcı ve işletim sistemi, test profili,
   gerçek tıklama ve önce/sonra durumunu kaydedin. Sonuçları
   “başarılı / başarısız / koşula bağlı / henüz desteklenmiyor /
   doğrulanmadı” olarak ayırın. Üretime hazır olma yüzdesini tıklama
   sayısından veya otomatik test sayısından çıkarmayın.

Bu liste bir ürün vizyonu veya yetki sözleşmesi değil, mevcut geliştirme
önizlemesinin açık sınırlarını koruyan tekrarlanabilir QA başlangıcıdır.

## 30 Aralık öğleden sonra, odaklı yeniden denetim

Ayrı geliştirme sürümünde gerçek yerel Chromium ile eski gezinme testi
yeniden çalıştırıldı. Ana ekrandan klavye atlama bağlantısı görünür
dashboard içeriğini, Ayarlar ekranında ise o ekranın içeriğini hedefler.
320 piksel genişlikte taşma olmadı; doğal form etiketleri, örnek çalışma
alanı ve oda oluşturma, izin değişikliği sonrası kapalı kontrollere geçiş
ve çıkış başarılı. Gerçek kullanıcı hesabı veya sağlayıcı kurulumu yoktu.

Ayrıca oda ekranı erişilebilirliği 36 odaklı ölçümde geçti; ilk ana ve alt
oda oluşturma, manuel görev düzenleme, ana ekranda görev oranı, oda kaynak
bağlantıları ve sağlayıcı doktoru doğrulandı. Sağlayıcı kurulumu ve model
seçici denetimleri yalnız açıkça başlatılan sentetik ACP süreçleriyle
yapıldı; sağlayıcının bildirdiği seçenek gerçek çıkarım modeli kanıtı
değildir. Kapalı/koşullu özellikler ayrı kalır; bütün olası tıklamalar,
gerçek hesaplar veya fiziksel cihazlar test edilmiş sayılmaz.

## 30 Aralık sonrasında görünür kontrol envanteri

Gerçek Chromium 1440×960, sentetik yerel Bearer/bellek profilinde:
Ana Ekran 23 erişilebilir kontrol örneği (0 kapalı), Odalar 45 (0),
oda yönetimi 45 (7), üç nokta menüsü açıkken 58 (10), Ayarlar 68 (15),
bağlantısız Mesajlaşma 28 (9). Bunlar görünüm başına AX rol
örnekleridir; aynı kontrol farklı görünümde tekrar sayılabilir.
**Her etkin kontrol tek tek tıklanıp uçtan uca doğrulanmış değildir.**

Temsili gerçek işlemler: dört sağlayıcı filtresi, oda arama/filtre ve
oda seçimi, üç nokta klavye/Escape, Kaynaklar/Kod-Dosyalar/AI Ekle
pencerelerini yalnız açma/kapama; bir sentetik manuel görev oluşturma/
tamamlama ve gerçek geri okuma; Ayarlar tema/arama; Mesajlaşma davet
formu açma/kapama/odak. Bu denetimde gerçek AI/hesap, dış ağ, dosya
değişikliği veya sağlayıcı çalıştırma yok; iki sentetik görev yazması
dışında başka yazma gönderilmedi.

Ana Ekran'da dört sağlayıcı kartı başlangıçta aynı erişilebilir ada
sahipti. Görünen yazısı ve işlemi korunarak sağlayıcıya özgü erişilebilir
ad/title eklendi; gerçek klavye ile dört ayrı filtre penceresi
doğrulandı. Temsili tıklamalarda başka gerçek no-op gözlenmedi.

Kasıtlı desteklenmeyenler: oda menüsünde AI kaydını sil, oda türünü
değiştir ve odayı sil; mesajlaşmada ayrı DM, sesli/görüntülü arama,
ekran paylaşımı, sohbet içi dosya gönderme ve sesli mesaj. Başlat,
gönder, iptal ve gözlem gibi diğer eylemler mevcut yerel kimlik, oda,
yetki, sağlayıcı oturumu ya da bağlantı gerektirir. Kapalı oldukları
bozuk oldukları anlamına gelmez. Ayrı deneysel dosya aktarımı ve grup
özellikleri kendi kabul sınırlarına tabidir.

Denetimin açık, yalnız yerel fixture çalıştırıcısı:

~~~sh
UAP_ACCEPTANCE_OUTPUT=/mutlak/test-cikti PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium UAP_RTC_LOOPBACK=1 node scripts/dashboard-clickability-acceptance-smoke.mjs
~~~

Gerçek kullanıcı verisi, cihaz, AI hesabı veya dış ağ bu fixture için
kullanılmaz. Geliştirme derlemesi ve güvenilir yerel araçlar önkoşuldur.

## 31 Aralık: sentetik odalar ve dar ekran doğrulaması

`dot/dec31-1800-web` dalında gerçek Chromium 156 ile mevcut
`dashboard-clickability-acceptance-smoke.mjs` akışı, kendi test süreci
içinde rastgele bir yerel Bearer ve geçici bellek deposu kullanılarak
çalıştırıldı. Kimlik ortamı yalnız test sürecinde kuruldu; kalıcı profil,
gerçek kullanıcı/AI hesabı veya Worker kullanılmadı. Ekranlar 320, 390 ve
1280 CSS piksel genişlikte ölçüldü; belge/gövde genişliği hiçbirinde
görüntü alanını aşmadı. Oda listesi 44, oda yönetimi 42 erişilebilir
kontrol içerdi; ikisinde de etiketsiz kontrol gözlenmedi. Oda menüsü
klavyeyle açılıp Escape ile kapandı, odak özet düğmesine döndü ve
desteklenmeyen üç işlem açıklamalı/kapalı kaldı. Görev penceresinin boş
hali ve sentetik HTTP 503 oda listesi hatası görüldü; yenileme sonrası
liste geri geldi.

Bulgu: 320 px’te oda aktivite durumu `#astra` genel karakter kırma
kuralları ve yan yana flex yerleşimi nedeniyle bir harf sütununa daralıyordu.
380 px ve altında durum satırı başlığın altına alındı. Gerçek Chromium
sonrası ölçümde 320 px aktivite satırı 267 px genişlikte; mesaj okunur
biçimde gösteriliyor. 390 px ve 1280 px yerleşimleri de yeniden ekran
görüntüsü alınarak kontrol edildi.

Kanıtlar `test-logs/room-ui-viewport-dec31/` altında: `rooms-320-before.png`
ile `rooms-320-after.png` önce/sonra görüntüleri, üç genişlikte oda/oda
yönetimi görüntüleri, sentetik hata ekranı ve erişilebilir kontrol envanteri.
Denetim `UAP_ISOLATED_CHROMIUM=1`, `UAP_RTC_LOOPBACK=1`, Playwright ve
`/usr/bin/chromium` ile yerel olarak çalıştırıldı; hata/fixture isteği
dışında hiçbir dış origin isteği yapılmadı.

## 31 Aralık: Ayarlar ve Ana Ekran

Aynı gerçek Chromium 156 sentetik kabul profiliyle bağlantısız başlangıç
durumları, yerel Bearer bağlantılı Ayarlar/Ana Ekran, 320/390/1280 px
yerleşimi, tema kaydetme ve yenileme sonrası geri yükleme, ayar araması,
Enter/Escape ve odak dönüşü gözlendi. Bağlantısız Ana Ekran 14, bağlantısız
Ayarlar 31 erişilebilir kontrol içerdi; ikisinde de adsız kontrol yoktu.
Bağlantılı Ayarlar 68, Ana Ekran 23 kontrol gösterdi; arama, tema seçimi,
bağlantı düğmesi ve ana gezinme kontrolleri görünür ve görüntü alanı
sınırları içindeydi. Tema tercihi geçici Chromium profilindeki IndexedDB
üzerinden korundu ve reload sonrası tekrar okundu. Ayarların mevcut sade
görsel düzeninde veya Ana Ekran’da yeni, önemli bir kullanılabilirlik hatası
kanıtlanmadı; ürün kodu değişmedi. Bu turdaki ek değişiklikler test ve
kanıt kapsamıdır. Oda listesinde sentetik gecikmeli yanıtla bekleme durumu,
yenileme düğmesinin devre dışı kalması, sentetik HTTP 503 hata durumu ve yerel
yenilemeyle toparlanma da gözlendi. Oda ayrıntısı menüsü klavyeyle açılıp
kapatıldı; boş görev durumu ve manuel görev tamamlanması yerel HTTP üzerinden
doğrulandı. Son Node 24 `npm test` koşusu 905/905 geçti; `npm run check`,
hedefli kimlik regresyon testi ve kabul betiği sözdizim kontrolü geçti.
Node 22 yerel ortamda kurulu değildi ve denenmedi.

## Hazır oda kataloğu: Türkçe seçim özeti

Gerçek Chromium 156 sentetik profilde 8 hazır oda kategorisinin kısa Türkçe
özetleri görünür; düğme erişilebilir adı kategori adı olarak kalır ve özet
`aria-describedby` ile açıklanır. Araştırma ve Oyun Geliştirme şablonlarında
katalog açıklaması, Türkçe oda amaçları, önerilen rol ve yetenekler açıkça
öneri olarak gösterilir. Gerekli kaynak türleri insana dönük Türkçe adla ve
ham katalog anahtarıyla görünür; bunların bu seçimle bağlanmadığı ve
mevcudiyetlerinin kontrol edilmediği belirtilir. Kaynak gereksinimi olmayan
şablon da kaynak varmış gibi sunulmaz. Var olan metadata, katalog sürümleri,
izinler ve API değişmedi.

320/390/1280 px kategori ve 320/390/1280 px modal yerleşimleri Chromium'da
doğrulandı; yatay taşma yok ve dar ekranda modal kendi içinde kayabiliyor.
`npm run check`, build, `src/tests/catalog-dashboard.test.ts` 6/6,
`dashboard-first-template-smoke.mjs` ve `dashboard-room-create-smoke.mjs`
geçti. `dashboard-room-a11y-smoke.mjs` klavye, oda oluşturma ve modal dahil
45/45 kontrolle geçti. Ekran kanıtları `UAP-Ready-Room-Catalog-Evidence`
Library arşivinde.

Yeni ekranlar ve önceki oda ekranları Library teslim paketinde birlikte
toplandı; kaynak kanıtları `test-logs/dec31-settings-home-final/` ve
`test-logs/room-ui-viewport-dec31/` altında yer alır. Gerçek kullanıcı,
AI hesabı, sağlayıcı çalıştırma veya dış ağ kullanılmadı.
