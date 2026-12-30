# Odalar ekranında doğrudan oluşturma

Yerel kimlik bağlantısı kurulduktan sonra normal kullanıcı teknik Ayarlar paneline geçmeden oda oluşturabilir:

1. Ana menüden **Odalar**'ı açıp **Oda oluştur**'a basın. Yeni çalışma odası adını yazın, onaylayın. Başarılı cevap sonrasında alan gerçek API listesinden tekrar okunur.
2. Çalışma odasında **Alt Oda Ekle**'ye basın, adını yazın. Oda oluşturulup listeden doğrulandığında yönetim ekranı açılır. Görüntüleyici rolünde alt oda oluşturma kapalıdır.
3. **Hazır odalar** şeridindeki bir şablona tıklayın. Gerçek katalogdaki sürüm, gereken kaynaklar ve oluşturulabilecek alt odalar görüntülenir. İstediğiniz odaları seçip açıkça onaylayın. Önceden tanımlı Oyun Geliştirme şablonu tek sabit paket ve mevcut idempotent receipt davranışını korur; paket zaten varsa ikinci kez oluşturulmaz.

Bu adımlar yalnız yerel çalışma alanını ve oda kayıtlarını oluşturur. AI süreçleri başlatılmaz, eklenti/yetki veya dosya bağlantısı otomatik verilmez, insanlar arası P2P mesajlaşması açılmaz. Oda üyeleri/izinleri ve gerçek eklenti/AI erişimi ayrı işlemlerdir.

Klavye ile giriş alanına odaklanılabilir, Enter ile açık onay, Escape ile henüz gönderilmemiş işlemden vazgeçme mümkündür. Bir POST beklerken tekrar gönderme ve kapatma engellenir. Oluşturma ve listeyi geri okuma için 15 saniyelik sınırlı bekleme vardır; ACP istemleri bu sınıra tabi değildir. Ağ yanıtı kaybolursa işlemin gerçekleşmediği varsayılmaz; aynı oluşturma isteği otomatik tekrar gönderilmez, listeyi yenilemeniz istenir. Başka çalışma alanına ait eski diyalog geçersizdir. Sunucu tarafındaki izin denetimi hâlâ yetkilidir; görünür UI kontrolleri tek güvenlik sınırı değildir.

## Gerçek yerel tarayıcı testi

Derlemeden sonra bağımsız yerel Chromium ve Playwright ile:

```sh
PLAYWRIGHT_MODULE=/absolute/path/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/path/chromium \
UAP_RTC_LOOPBACK=1 \
node scripts/dashboard-room-create-smoke.mjs
```

Test gerçek yerel HTTP, sentetik kimlikler ve geçici bellek depolaması kullanır. Odalar ekranı üzerinden ana oda/alt oda, şablon alt kümesi ve sürümü, oyun paketi tekrar koruması, boş ad ve ESC, duplicate submit, kaybedilen POST cevabı ve görüntüleyici kontrolü, dar ekran kontrolü doğrulanır. Gerçek sağlayıcı, dış ağ veya üretim kimliği doğrulaması yoktur.


### Oda içinden ayarlar

Alt oda yönetim ekranındaki **Oda Ayarları** artık genel oda seçicisine
gitmek yerine üç nokta menüsündeki **Odayı düzenle** işlemiyle aynı gerçek
oda profili penceresini açar. Sadece yetkili oda sahibi adı ve açıklamayı
düzenleyebilir. Açıklamayı oda üyeleri okuyabilir; özel bilgi yazmayın.
Kaydetmeden önce güncel kayıt sürümü kontrol edilir; sonuç bağımsız
okumayla doğrulanır. Sonucu belirsiz kalan işlem otomatik tekrarlanmaz.
Escape ile kapatmak taslağı atar, klavye oda ayarları düğmesine döner.
Odayı silme ve tür değiştirme bu sürümde desteklenmez.
