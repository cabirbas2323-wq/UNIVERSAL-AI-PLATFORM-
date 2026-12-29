# Üç kişilik ortak sohbet · Deneysel

Ana Ekran → Mesajlaşma → Üç kişilik ortak sohbet bağlantısı ayrı sekmede /messages-trio açar. Eski özel görüşmeler ve seçili alıcılı grup ayrı kalır. Ortak konuşma yalnızca bir sahip ve iki misafirle çalışır. Oturum davetlerin oluşturulmaya başlamasından itibaren dört dakika sürer. Gerçek kişi kimliği veya üyelik dizini yoktur.

## Kullanım

1. Sahip, doğrulanmış HTTPS hizmet adresini ve operatör anahtarını girer. Açık onay iki tanıştırma isteği oluşturur. İki özel kodu güvenli bir kanaldan ayrı kişilere iletir. Kodlar erişim yetkisidir. Kimseyle herkese açık şekilde paylaşılmamalıdır.
2. Misafirler hizmet adresini davetten bağımsız doğrular. Her biri kendi koduyla bağlantı kurar. Ekrandaki oda ve sürüm bilgisini sahibiyle karşılaştırıp katılımı kabul eder. İki misafir de kabul edince sahip son onayı verir.
3. Odaya gönder her mesaj için ayrı onay ister. Sahip cihazı iki şifreli bağlantının uç noktasıdır. Ortak metni görür ve diğer misafire kendi cihazından iletir. Misafirler arasında doğrudan uçtan uca ağ yoktur. Sahip metni kopyalayabilir, değiştirebilir veya iletmeyebilir. Gönderim göstergesi yerel taşıma kabulünü bildirir. Okundu veya uzaktan teslim edildi garantisi vermez.
4. Katılım iptal edilince veya bir uç kapanınca grubun tamamı kapanır. Aynı odaya sonradan kişi eklenemez. Yeni oturum yeni kimlikler, yeni davetler ve yeni onaylar gerektirir. Ağ kopmasında karşı uç kapanışı ancak bağlantı kaybını algıladığında veya süre dolduğunda görür. Önceden teslim edilmiş kopyalar geri alınamaz.

## Güvenlik kapsamı

- Tarayıcı SDK v2 deneyinden gelen ayrı kanal sınırı korunur. Üç kişilik sözleşme iç paket sürümü 3, mevcut Web Crypto dış çerçevesi sürüm 1. Ürün özel kanalında tür yükseltme veya otomatik geri dönüş yoktur.
- Davet, bağımsız HTTPS origin, rastgele grup UUID'si, oturum başlangıç zamanı (epoch), son tarih, sabit misafir yuvası, bağlantı kimliği, tek kullanımlık katılım bileti ve özel eş davetini taşır. Tek başına dış JSON gerçek kişi kanıtı değildir. Uyuşmayan üyelik bilgileri şifreli teklif aşamasında reddedilir. Her yetkilendirme iki uçta bağımsız kurulmuş kapsamı doğrular.
- Katılım aynı sayfada yalnız bir kez başlar. Sahipteki bağlantı nesnesi kaynak yuvayı belirler. Misafir yalnızca request gönderebilir. Sahip yalnızca doğrulanmış, doğru sıradaki v3 isteği diğer sabit yuvaya other-post olarak iletir. Sahibin kendi mesajı owner-post türündedir. Kullanıcı metni komut olarak ayrıştırılmaz. V1 metin, v2 teklif, yanlış oda ve tekrar yetki vermez.
- Her mesaj en çok 2048 UTF-8 baytı. Kaynak başına 10 saniyede 5 gönderim, sabit grupta en çok 20 giden sahip kopyası. Uygulama içi bekleyen iş sayısı en çok 12, geçmiş en çok 80 satırdır. Geçersiz veri, taşıma kaybı veya aşım kapatmaya yol açabilir. Tek bir katılımcı oturumu sonlandırabilir. Yeniden bağlanma ve kayıt yoktur.
- İptalde AbortSignal anahtarları ve bekleyen işlemleri geçersiz kılar. Zamanlayıcı, işlem öncesi ve sonrası kontroller birlikte kullanılır. Tarayıcı saatleri yakın olmalıdır. Misafir saati başlangıçtan 30 saniyeden fazla gerideyse davet kabul edilmez.
- Cloudflare yalnız tanıştırmayı üstlenir. Deneysel ekran cihazda kalıcı depoya yazmaz. Uygulama sunucusuna mesaj, sonuç, hesap veya dosya göndermez. AI paylaşımı ve dosya aktarımı yoktur.

## Doğrulama ve sınırlar

Bun 1.5.0 frozen lockfile, Node 24.24.0, npm run check, npm run build ve npm test kullanıldı. scripts/messages-live-smoke.mjs mevcut Mesajlaşma testlerinden sonra scripts/trio-smoke.mjs dosyasını çağırır. Eski ve yeni akışlar ayrı, yerel, standart kotalı Miniflare/Workerd örnekleri kullanır. İlk birleşik denemede davetler tek örneğin dakikada sekiz oluşturma sınırına takıldı. Ürün kotası değiştirilmedi.

Playwright Core 1.66.1, Miniflare 5.20261217.1, Chromium 158.0.8127.0 kullanıldı. Ortam değişkenleri MESSAGES_UI_TR.md dosyasında anlatılır. Yerel izolasyon için sahte medya aygıtı, sentetik mikrofon izni ve sandbox kapalı başsız Chromium kullanıldı. Uygulama kamera ve mikrofon izni vermiyor. Gerçek hesap, ücretli hizmet, fiziksel cihaz, geniş ağ, canlı Cloudflare ve uzak TURN denenmedi. Bağımsız güvenlik denetimi yapılmadı. Deneysel sürüm olarak kalmalıdır.
