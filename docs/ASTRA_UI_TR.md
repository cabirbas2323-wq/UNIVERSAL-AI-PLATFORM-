# Universal AI Platform arayüzü

Güncel v3 davranışı için [Oda düzenleme ve Oyun Geliştirme](ROOM_PROFILE_GAME_TR.md) belgesine bakın. Aşağıdaki bilgiler ilk iki teslimi anlatır.

Tarayıcıda yerel sunucunun kök adresini açın. Ayarlar üzerinden kimlik yöntemini seçin ve alanları yükleyin. Geliştirme başlığı yalnız izole test içindir. Tema seçimi sayfada kalır. Ana ekran ve oda yönetimi varsayılan olarak koyu, Odalar açık görünür.

- Ana oda API'deki çalışma alanıdır. Alt oda bu alandaki gerçek odadır. Ana ekrandaki sayılar seçili alanı ve son üç kayıt oluşturulma sırasını gösterir. Özet, oda başına en fazla on oturum içeren sayfalı API'yi kullanır. Eksik sayımlar alt sınırdır. Yenile kaynağı tekrar okur.
- Odalar ekranında şablonu seçip katalogda inceleyin. Onayla oluşturun. Alt oda kartı veya üç nokta yönetimi açar. Başlıktaki üç nokta işlem menüsünü açar. Escape menüyü kapatır. İşlem kısayolları yetkili alanlara götürür. AI eklerken yalnız yapılandırma kaydı mümkündür. Sağlayıcı başlatma ayrı ve açık bir işlemdir.
- Canlı iletişim alanı yalnız seçili, hazır ve kullanıcıya ait ACP oturumuna istem gönderir. İzin ve iptal için mevcut panel kullanılır. P2P sayfaları değişmedi. Oda sohbeti veya yeni mesaj iletimi eklenmedi. Notlar bellektedir ve kimlik değişiminde silinir.

## Sınırlar

Üç orijinal PNG incelendi. Uzay, karakter ve arka plan CSS ile yeniden çizildi. İkonlar, resimler, tipografi ve yoğunluk birebir değildir. Sekmelerin bir kısmı mevcut yönetim paneline kısayoldur. Sunucuda yedi şablon var. Oyun Geliştirme seçeneği kapalıdır. Model, ilerleme yüzdesi, CPU/GPU/RAM/disk, dosya akışı, kod editörü ve canlı oyun görüntüsü için veri yoktur. Önizleme son elle istenen yapısal gözlemdir. Olay listesi denetim anlık görüntüsüdür. Oda düzenleme, tür değiştirme, kopyalama, silme, AI kaydını silme, doğrudan eklenti kurma, kaynak ve Git bağlantısı desteklenmez. Silme kapalı olduğundan onay akışı çalışmaz. MCP kataloğu ve oturum durdurma ayrı işlemlerdir.

## Doğrulama

Bun 1.5.0 ile bun install --frozen-lockfile, npm run check, npm test ve npm run build çalıştırıldı. 488 test geçti. Chromium 158 ve Python Playwright kullanıldı. Geçici boş SQLite ve ayrı çalışma kökü olan 127.0.0.1 geliştirme sunucusunda derlenmiş dist/server.js ile çalıştırın.

    python docs/astra-ui-test.py 42839 /tam/yol/chromium

Test gerçek kayıt oluşturur. Yalnız geçici geliştirme veritabanında çalıştırın. Üç yapılandırma sağlayıcı süreci başlatmadan arayüzden eklendi. 1600 ve 390 pikselde gezinme, şablon, menü ve klavye kontrol edildi. Diğer dört genişlikte taşma denetlendi. Fiziksel mobil cihaz, ekran okuyucu, canlı AI, gerçek hesap, sağlayıcı yanıtı ve dış ağ doğrulanmadı. İlk denemelerde atlama bağlantısı testi ve mobil menü tıklaması başarısız oldu. Düzeltmelerden sonraki sonuçlar pakettedir.

## İkinci arayüz turu

İlk teslimin üç ana ekranını orijinal PNG'lerle yan yana karşılaştırdım. Bu sürümdeki simge yollarını, ana ekran karakterini ve dağ manzarasını doğrudan SVG olarak çizdim. Harici simge paketi yoktur. Sağlayıcı simgeleri görsel ayraçtır. Oyun kartı sunucu kataloğunda bulunmadığı için kapalıdır. Kayıtlı alan, oda ve oturum adları aynen gösterilir.

### Kullanım

- Odalar sayfasında soldan ana odayı seçin. Ana oda üyelerini alan sahibi yönetir. Alt oda üyeliği ayrıca verilir. Alt oda yönetimine kartın üç noktasından girin.
- Alt oda sahibi Üyeler ile mevcut yerel kimliğin rolünü değiştirebilir veya üyeyi çıkarabilir. Değişiklik sonrasında üyelik tekrar okunur. Görüntüleyiciye düşürme veya çıkarma oturumları durdurabilir. Sunucu temizliği tamamlanmazsa hata gösterilir. Ana oda üyeliğini kaldırma rotası yoktur.
- İzinler ve erişim bölümünde sahibi olduğunuz alt odanın geçerli kurallarını görebilirsiniz. Tek bir oturum için kaynak türü, kimliği ve işlem belirtilerek onaylı 15 dakikalık izin veya engel eklenebilir. Joker karakterli yeni kurallar bu arayüzden verilmez. Mevcut kuralı geri alırken özellikle engellerin kaldırılmasının sonucunu kontrol edin. İşlem hiçbir aracı çalıştırmaz.
- Yönetim başlığındaki üç noktadan kendi başlatılmamış yapılandırmanızı aynı alanda yazabildiğiniz bir alt odaya taşıyabilirsiniz. Kaynak durdurulur, hedefte yeni kimlik oluşturulur. İzinler ve paylaşım onayı taşınmaz. Çalışan süreç taşınmaz.
- Kayıtlar, toplam oturum ve etkin oturum ayrı gösterilir. Kaynak ölçümü, model adı veya ilerleme yüzdesi üretilmez. Özel oda isimlerinden görev sonucu çıkarılmaz.

### Test ve kanıt

Geçici SQLite ve izole geliştirme sunucusunda Chromium 158 ile 1600×900 ve 390×844 pencereler kullanıldı. Mobil ekranların PNG'leri kaydırılan alanın tamamını içerir. Altı genişlik, menü, odak, tema, API durumu, katalogdan oluşturma, üç sağlayıcının süreç başlatmadan kaydı, üye rolleri, görüntüleyici kısıtları, iptal, kural oluşturma ve geri alma, üye çıkarma ve taşıma denetlendi. Mobil başlık sıkışması için başlık genişliği kontrolü eklendi. Üye değişikliği ardından oda ekranının kaybolması düzeltildi. Genel otomatik erişilebilirlik sertifikası veya fiziksel cihaz doğrulaması yapılmadı.

Pakette before ilk sürüm, after yeni sürümdür. desktop-disconnected bağlantısız, desktop-empty ise doğrulanmış boş ana odadır. Kalan görüntüler sentetik test kayıtlarıyla alınmıştır. Karşılaştırma panellerinde solda kullanıcının referansı, ortada ilk teslim, sağda güncel sürüm vardır. Incremental.patch birinci arayüz teslimi üzerine uygulanır. Source.zip son tam kaynak ağacıdır.

Oda yönetimi shell'inde doğrudan ve şablon önizlemeli oluşturma akışı için [Oda Oluşturma Kullanıcı Akışı](ROOM_CREATION_UI_TR.md) rehberine bakın.

### Kabul edilen görevi açıkça AI ile çalıştırma

Oda yönetimindeki **Görevler** listesinde yalnız seçili kendi alıcı AI
oturumu, kabul edilmiş ve henüz yürütülmemiş görev için **AI ile çalıştır**
seçeneğini görür. Onay penceresi gönderilecek görev metnini aynen gösterir.
Vazgeçmek hiçbir provider çağrısı oluşturmaz. Onay, yalnız bir UUID'li
explicit execute isteği gönderir; otomatik planlama, yeni görev veya izin
yoktur. Sağlayıcı turunun sona ermesi görevin başarıyla yapıldığını tek başına
kanıtlamaz.

Çalışırken **Bekleyen izinler** mevcut izin paneline götürür; kullanıcı yalnız
tek seferlik kararları ayrıca seçer. **Seçili odaya dön** ile Görevler'e
dönülebilir. **Görev iptalini iste**, exact task/run ve etkin provider istemi
tekrar doğrulanırsa explicit cancel-execution gönderir. İptal istendiği,
sağlayıcının iptali doğruladığı anlamına gelmez. İstek yanıtı belirsizse
tekrarlanmaz; **AI durumunu sorgula** salt okunur güncel görev/receipt
bilgisine bakar. Bir yanıtın kaybolması yeni execute/cancel gönderme izni değil.
Tarayıcı yalnız açık sayfadaki bounded opaque attempt guard'ını saklar;
kimlik değişiminde temizlenir. Yerel backend durable at-most-once receipt
kuralları restart/reconnect için ayrı güvencedir. Kimlik, oda veya alıcı
kapsamı değişince eski async sonuç ve iptal kontrolleri kullanılamaz.

Synthetic browser smoke: `node scripts/dashboard-handoff-execution-smoke.mjs`
(derleme, güvenilir mutlak Playwright/Chromium yolları ve izolasyon için
UAP_RTC_LOOPBACK=1 gerektirir). Gerçek local fake ACP süreçleri ve SQLite
durable receipt ile test eder; gerçek sağlayıcı hesabı/harici servis yok.
