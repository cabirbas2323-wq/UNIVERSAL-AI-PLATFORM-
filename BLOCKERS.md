# Güncel açık engeller — Universal AI Platform

Bu dosya, 29–30 Aralık 2026 geliştirme sırasında doğrulanmış yerel prototipin **henüz tamamlanmamış** ürün alanlarını izler. Eski başlangıç engelleri ayrı [tarihsel kayıtta](docs/HISTORICAL_BLOCKERS_DEC29_EARLY_TR.md) korunmuştur; o kayıttaki eski araç eksiklikleri güncel durum değildir.

## 30 Aralık ek doğrulama kapsamı

- AI olmadan manuel oda görevleri, başlatılmamış kişisel AI etiketi ve kişisel yerel oda notu (SQLite v7) gerçek yerel arayüzde doğrulandı. Bunlar paylaşılan proje dosyası/sunucu depo alanı veya otomatik planlayıcı değildir. Notlar yerel veritabanında ve yedeklerde şifresizdir; erişim sınırı OS izolasyonu değildir.
- Yerel Chromium gerçek CSS viewport emülasyonu ve seçili checkbox/radio/switch AX durum gözlemi doğrulandı; fiziksel ekran veya başka kullanıcının uygulamasında canlı kontrol anlamına gelmez. Touchpoint çelişkili aktiflik/görünürlük sinyalini reddeder; gerçek kullanıcı Windows testi ayrı.
- Mevcut staging cihaz daveti, kullanıcı tarayıcısındaki private anahtarı ve operatör onayını kullanır; normal kullanıcının operatör anahtarını görmesi gerekmez. Anonim kullanıcı kaydı, canlı Worker değişikliği veya WAN doğrulaması yapılmadı.
- Temiz hesap ortamında gerçek Codex ACP ilk protokol bağlantısı doğrulandı; session/new için kimlik doğrulaması gerekti. Gerçek model hesabı, prompt sonucu ve ödeme doğrulanmadı. Yerel sahte sağlayıcı testleri bunların yerine geçmez.

## P0 — Gerçek kullanıcı kurulumu ve güvenlik

- Yerel kimlik, owner/room/agent izinleri, kısa ömürlü tek kullanımlık create grant, replay/revoke ve isteğe bağlı operatör onaylı P-256 cihaz kaydı gerçek yerel Workerd/SQLite ve sentetik tarayıcılarla denendi. Anonim create açık değildir. **Üretim kimlik doğrulaması, cihaz sahipliği ve iptal yaşam döngüsü, ayrı kullanıcı/OS süreç izolasyonu, bağımsız güvenlik incelemesi, gerçek hesaplarla kabul testi** henüz tamamlanmış değildir.
- Kullanıcının canlı Cloudflare pilotu ve gerçek secret değerleri bu geliştirme turunda kullanılmadı veya değiştirilmedi. Live Worker konfigürasyonu, deploy, WAN/NAT, iki fiziksel cihaz, dış TURN sağlayıcısı ve ölçülmüş gerçek ücretsiz kota davranışı ayrı yetkili test gerektirir. Yerel Workerd, Chromium ve TLS coturn başarısı üretim garantisi değildir.
- Cloudflare yalnız bağlantı/sinyalleşme için; mesaj ve açıkça seçilmiş dosya içeriği şifreli peer kanallarında. SDP/ICE metaverisi ve TURN trafiği gerçek ağda hizmete göre görünür olabilir; sunucuda mesaj/AI sonuçlarının tutulması hedef değildir. Oda sahibinin kapatması yerel fixture'da test edildi, ağ kopması/otomatik yeniden bağlantı ve genel mobil güvenilirlik tamamlanmış değildir.

## P0 — Gerçek AI oturumları ve işletim sistemi

- ACP provider profilleri, izin/iptal/stop, 50 eşzamanlı yerel **sahte** süreç ve cleanup denendi; gerçek Codex/Claude/Gemini hesaplarına bağlanma, gerçek 50 model çalıştırma, kullanıcıların özel hesapları ayrı güven sınırlarında tutan üretim entegrasyonu ve gerçek sağlayıcı limitleri doğrulanmadı.
- Yerel başlatıcı ve kalıcı SQLite testleri, Unicode taşınabilir kopyalar ve hosted Windows own-window UIA/process fixture'ları çalıştırıldı; sonuçları ilgili CI commit'inden kontrol edilmelidir. Kullanıcının fiziksel Windows bilgisayarında, gerçek masaüstü uygulamalarında ve macOS'ta tam uçtan uca kurulum ve native paket (.exe/installer) henüz doğrulanmadı. Geçmiş hosted Windows 22 portable testinde Express manifest eksikliği görüldü; commit 785609a üzerinde Windows 22 ve 24 hosted CI başarıyla geçti: gerçek kopyadaki Express manifest ve giriş dosyası, Unicode yol, process cleanup ve yerel HTTP; Windows 24 kendi WinForms UIA örneği de geçti. İki Windows işinde 698 testten 697 geçti, eski platforma özgü bir skip var; fiziksel kullanıcı Windows testi değildir.
- Yerel MVP, native uygulama paketi değildir. Önceden derlenmiş yerel önizleme hedef cihazda kilitli bağımlılık kurulumu gerektirir; kaynak derleme adımını kaldırır, üretim kurucusu değildir. MCP local stdio ve belirli araçlar doğrulandı; uzak Streamable HTTP/OAuth, yeni protokol yaşam döngüsü ve üretim eklenti izolasyonu eksik. Eklenti manifest önizlemesi yalnız beyanı ve izin önerisini okur; kurulum, otomatik araç çalıştırma veya yetki vermez.

## P1 — Evrensel ortam farkındalığı

- Gerçek yerel Chromium yapısal gözlemi, Godot 2D/3D ve Luanti fixture'ları, Windows hosted own-window UIA; diğer motor/uygulama adaptörleri yalnız mevcut test ve belgelerdeki ölçüde doğrulandı. Bedrock testleri gerçek UAP ayrıştırması ile sentetik engine publisher API kullanır; Roblox Studio ve Luau çalışma zamanı doğrulanmamıştır. Luau runtime erişim engeli nedeniyle timestamp düzeltmesi aday yama olarak ayrı saklandı; gerçek Roblox başarısı iddia edilmez.
- Kendi sentetik Chromium fixture'ında gerçek mouse click, ön/son CDP, izin ve idempotency doğrulandı. Eylem doğrulama host'a ait güvenilir eyleyici ve gözlem sözleşmesine bağlıdır; genel amaçlı üretim fare/klavye/oyun eyleyicisi, kullanıcı uygulamasında canlı etkileşim, fiziksel sembol/ekran algılama ve nedensellik kanıtı değildir. Kullanıcının bağlı AI'sı görsel algılamayı yapar; UAP bunlara yapısal ve olay bilgisi sunar.
- Çok sayıda desteklenen oyun, masaüstü, tarayıcı ve API için bağımsız adaptör ve izin testleri gerekli; "evrensel" bütün uygulamalarda çalışıyor anlamına gelmiyor.

## P1 — Kullanılabilirlik ve kapasite

- Türkçe ana ekran, oda/alt oda/ayarlar, mesajlaşma koyu/açık, erişilebilirlik ve seçili manifest akışları gerçek yerel tarayıcıyla test edildi. Referans ekranlarına tam kullanıcı onayı, kurulum kolaylığı, mobil ve ekran okuyucu testleri bütün ürün için tamamlanmadı.
- Yerel iki kişilik ayrı dosya eşi 1 MiB ile sınırlıdır; alıcı onayı, parça ACK ve doğrulanmış digest sonrası açık indirme. Ses/video paylaşımı, geniş dosya boyutları, kalıcı offline mesaj teslimi ve otomatik NAT fallback üretimde desteklenmiş sayılmamalıdır.
- Performans ölçümleri yerel sentetik workload ve eşdeğer sonuç hash'lerine bağlıdır; tüm platform, modeller veya kullanıcı donanımı için genel hız garantisi yoktur. Proje tamamlanma oranı test sayısı olarak hesaplanmaz.

## Sıradaki güvenli adım

Kullanıcı açıkça yetkilendirdiğinde ölçülebilir [gerçek kullanıcı kabul planı](docs/UAP_KULLANICI_KABUL_PLANI_TR.md) kullanılır. Aşağıdaki eksikler canlı yapılandırma değişikliği için izin değildir.

1. Hosted CI'yi commit bazında incele; eski platforma özgü skip ve aktif hataları sakla.
2. Gerçek kullanıcı makinesi/iki bağımsız cihaz ve ayrı izinli Cloudflare/TURN pilotu için güvenlik ön koşullarını ve ölçülebilir kabul senaryolarını belirle.
3. Gerçek sağlayıcıların bağımsız oturum/izin, hata ve iptal davranışlarını kullanıcı açıkça yetkilendirdiğinde sınayarak üretim hazırlığını artır.
4. Eksik platform ve oyunlar için yalnız izinli açık runtime fixture; desteklenmeyenleri fail-closed bırak.

### 29 Aralık ek doğrulamaları
- Yerel grup bağlantısında ICE seçimi hazır duruma geçerken istatistik okumasının erken dönmesi nedeniyle yol etiketi bilinmiyor kalabiliyordu; sınırlı tekrar okuması eklenmiştir. Bağımsız gerçek Chromium koşusunda grup/trio geçti; farklı bir hatalı davet POST sayısı aralıklı farkının nedeni ayrı olarak belirlenmedi. WAN veya üretim doğrulaması değildir.
- Boş oda kopyalama yalnız yetkili oda sahibine açılır, yalnız bilinen oda türü korunur; özel içerik taşınmaz; kayıp yanıt otomatik yeniden POST edilmez.
- İsteğe bağlı yerel signaling SQLite denetimi yalnız taze izole dizinle çalışır; bilinen sentetik mesaj/dosya içeriğinin mevcut kayıt ve signaling trafiğinde bulunmaması adli silme veya canlı Cloudflare garantisi değildir.

- Üçlü ortak sohbet yenileme: birleşik tarayıcı koşusundaki tek 18 saniyelik kabul timeout'u, üç bağımsız gerçek koşuda tekrar üretilemedi (her biri 18/18 aşama, toplam 9 kohort); nedeni doğrulanamadı, çözülmüş sayılmaz. Normal süreler ve kabul koşulları gevşetilmedi.

- Hatalı davet testindeki aralıklı global POST sayısı farkı, izole gerçek koşuda hedef misafir değil, farklı ve önceden yetkili oda sahibinin /v1/signaling/poll isteği olarak kaydedildi. Test artık yalnız bu ayrı sahibin POST poll trafiğini kabul eder, hedef misafirin tüm yöntemlerini, diğer bağlam/yol ve dış hedefleri reddeder; gerçek ürün yetkisi değiştirilmedi. Üçlü kohort timeout nedeni bundan ayrı ve doğrulanmadı.

- Son gerçek Chromium testinde hatalı davet için bağlama özgü negatif kontroller geçti; üç ardışık koşunun ikisi tüm 19 aşamayı geçti. Üçüncü koşuda ayrı yenilenen üçlü oturumun misafir kabulü 18 saniyede hazır olmadı; önceki üç bağımsız geçişe rağmen aralıklı trio kusuru çözülmüş değildir. Yeni tanı sürüyor.
- Yerel kurulum sihirbazı mevcut güvenli araçlara devreder. Gerçek Linux PTY'de geçici demo, yeni profil yalnız hash, mevcut profil aç/kapat, iptal ve mevcut dizini koruma doğrulandı; hedefte bağımlılıkları kullanıcı kurar. Fiziksel Windows/macOS kurulum veya .exe değildir.
- Yenilenen üçlü RTC erken kapanışının doğrulanmış bir nedeni: Chromium'da şifreli datachannel açılırken peer aggregate connecting, ICE connected olabiliyor; eski endpoint bunu established outage olarak yorumluyordu. Başlangıçtaki aynı deadline içinde peer+ICE+channel doğrulaması bekleniyor; trio accept/confirm yalnız doğrulanmış endpoint ile. Bağımsız red/green ve iki tam gerçek yerel Chromium/Worker koşusu geçti; diğer olası still-invited/connecting timeout'un nedeni ayrı, evrensel ağ güvencesi değildir. Pair crypto-ready ile aggregate endpoint mevcut ayrımını korur.

- Yerel kimlik yapılandırması çalışma sırasında değiştirilmemelidir. Güvenilir sunucu/kimlik profili eşlemesi değişirse açık istemcileri kapatıp yeniden kimlik doğrulayın; bütün eski SDK mutasyonları için aynı aktör sürekliliği henüz uçtan uca garanti edilmemektedir. Yeni referans kataloğu zorunlu, özel not kendi karşılaştırma-bağlama kontrolünü kullanır.

- 30 Aralık taze staged önizleme için gerçek Bun 1.5.0 seçeneği, açık sentetik PTY onayıyla başlatıldı; izole Linux ağındaki DNSResolveFailed nedeniyle bağımlılıklar tamamlanmadı. Güvenli durma ve profil/DB yokluğu doğrulandı. Fake Bun gerçek PTY seçenek/iptal/başarı ve gerçek read-only ön kontrol testleri ayrıca geçti. Fiziksel Windows/gerçek ağ kurulum garantisi yoktur.

### 30 Aralık öğleden sonra

- Resmi Gemini CLI ile yalnız çevrimdışı ACP v1 initialize gerçek
  çalıştırması yapıldı. Eski bireysel ücretsiz/Pro/Ultra hesap geçişi
  sağlayıcıya aittir. İsteğe bağlı Antigravity profili yalnız sentetik
  `agy acp` ile, hosted Windows dahil, doğrulanmıştır. Gerçek kullanıcının
  hesabı, model yanıtı veya kullanım limiti ölçülmemiştir.
- Windows hosted CI üzerinde üç yerel .cmd başlatıcısı boşluk ve Türkçe
  karakterli geçici dizinde doğru giriş/argümanlarla yalnız fixture
  çalıştırmıştır. Fiziksel Windows kurulumu, çift tıklama veya gerçek
  tarayıcı/AI açılışının doğrulandığı anlamına gelmez.
- ACP v1 plan bildiriminde istem kimliği yoktur. Özel yerel SDK/etkin istem arayüzündeki
  sağlayıcı-bildirilen kontrol listesi sayıları mevcut istem veya proje
  tamamlanmasının kanıtı değildir; geçmiş veya gerçek model ilerlemesi
  tutulmaz. Otomatik yüzde üretimi bu sürümün özelliği değildir.
- Mevcut izole Linux geliştirme ortamında AF_UNIX soketi işletim
  ortamı tarafından EPERM ile reddedildi; yeni özel D-Bus ve Xorg
  fixture oturumları bu nedenle açılamadı. Native Linux AT-SPI gözlemi
  burada doğrulanmadı. Gerçek bir kullanıcı masaüstü veya başka pencere
  taranmadı; bu kısıt atlatılmadı.

- Geliştirme dalında yalnız GitHub-hosted Ubuntu Node 24 için izole
  GTK/AT-SPI fixture denetimi eklendi. İlk hosted CI tanısı bağımlılıkları ve wheel özetini doğruladı, fakat
  özel Xvfb/D-Bus çıktısını doğrulayamadı (nativeVerified=false). Yerel
  soket kısıtı değiştirilmedi ve main üzerinde otomatik çalışmaz.
  Sınırlı çıktı çerçevesi düzeltmesi sonrası hosted CI 52755164589,
  Ubuntu Node 24 iş 163281754602 gerçek özel GTK/AT-SPI fixture + Node
  adaptör dönüşümünde nativeVerified=true döndürdü. Sonraki hosted CI
  52757692742 aynı kendi GTK penceresinde gerçek varsayılan Node/Python
  subprocess taşımasını da doğruladı (defaultTransportVerified=true).
  Bu kullanıcının masaüstü, fiziksel ekran veya genel Linux uygulama
  uyumluluğu değildir. Yerel AF_UNIX engeli sürüyor.

- Hosted run 52759688669 aynı özel GTK örnek uygulamasındaki sentetik
  düğmenin içeriden +12 Y yer değiştirmesini ikinci açık default
  subprocess gözlemi ve seçili bounds delta ile doğruladı. Native
  desktop sürekli olay aboneliği, fiziksel ekran ve genel kullanıcı
  uygulamaları henüz ayrı doğrulama gerektirir.
