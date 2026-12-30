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
