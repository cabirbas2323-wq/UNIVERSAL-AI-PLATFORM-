# Astra v3 • Oda düzenleme ve Oyun Geliştirme

Bu sürümde Odalar ekranında sekizinci şablon kullanılabilir. Alt oda sahibi, çalışma alanında da yazabiliyorsa oda adını ve açıklamasını değiştirebilir. Eski ekranlar ve teslim paketleri korunmuştur.

## Kullanım

1. Yerel kimlikle bağlanın ve bir ana oda seçin. Hazır odalardan Oyun Geliştirme kartına tıklayın.
2. Katalogda game-development@1 sürümünün amaçlarını ve rol önerilerini inceleyin. Açık oluşturma düğmesi Yazılım Odası, Tasarım Odası, Test Odası ve Hata Düzeltme Odası adlı dört boş alt oda oluşturur. Öneriler süreç başlatmaz, kaynak bağlamaz, görev veya izin vermez.
3. Alt odanın üç noktasından yönetime girin. Başlıkta üç noktayı açıp Odayı düzenle seçeneğini kullanın. Ad en fazla 120, açıklama en fazla 1000 karakter olabilir. Açıklama tüm oda üyelerine görünür. Boş açıklama önceki metni temizler. Kayıt için onay gerekir. Escape veya Kapat ile vazgeçebilirsiniz.
4. Eski sürüm reddedilirse metninizi koruyun, pencereyi kapatıp güncel kaydı açın. 403 yetki değişimini, 409 eşzamanlı değişikliği gösterebilir. Oturumlar, roller ve izinler bu işlemden etkilenmez.

## API ve veri saklama

- GET /api/rooms/:roomId/profile yetkili oda üyelerine roomId, name, description ve revision döndürür. Klasik oda yanıtları ve SDK alan listeleri korunur.
- PATCH aynı uç noktada yalnız name, description, expectedRevision kabul eder. Rol ve sahiplik yazma sırasında tekrar kontrol edilir. Oda kimliği, tür, sahip, üyelik, ajan ve izin değiştirilemez. Yeni oda sürümü 0, ilk değişiklik 1 olur. Eski sürüme yazma 409 verir. Değişmeyen içerik sürümü artırmaz.
- Şablon, mevcut sürümlü instantiate rotasını kullanır. Arayüzün dashboard.game-development.v1 anahtarı aktör ve çalışma alanıyla sınırlıdır. Sunucu aynı anahtarın tekrarını 30 dakika boyunca korur. Orijinal oda adı değişirse aynı isteği yeniden oluşturmak yerine 409 verir. Arayüzde aynı kişiye ait bu sürümden en az dört oda göründüğünde oluşturma kapatılır. Diğer API istemcilerinin yeni anahtarla ayrı grup oluşturması engellenmez. Oda adları benzersiz kimlik değildir.
- Bu birleşik kaynakta SQLite v3 handoff ledger'ını, v4 ise room_profiles tablosunu ekler. Önceki oda adları rooms tablosunda kalır; mevcut odaların profili boş açıklama ve revision 0 olarak okunur. Profil değişikliği adı, açıklamayı ve revision'ı tek işlemde yazar. Doğrulanan v1/v2/v3 birleşik şemaları sırayla yükseltilir. Ayrı Astra v3 teslimindeki room_profiles-only şeması, bu birleşik sürümün v3 handoff şemasından farklıdır; o teslimin ayrı veritabanı doğrudan bu migration'a verilmemelidir. Eski birleştirilmiş uygulamaya dönmek için yükseltmeden önce doğrulanmış yedek alın. v3 handoff veritabanı v4'e yükseltilirken ledger korunur; v4'ü eski kodla açmayın.

## Entegrasyon ve doğrulama

Önce Astra v2 ağacına Incremental.patch uygulanır. Source.zip tam Astra v3 kaynak ağacıdır. Bu birleşimde mesajlaşma ve handoff rotaları korunarak oda profili rotaları eklendi. Profil migration'ı, handoff ledger migration'ından sonra v4 olarak çalışır; v1→v2 template receipt, v2→v3 handoff ledger, v3→v4 room profile sırası aynı transaction içindedir.

Bun 1.5.0 kilitli kurulum, npm run check, npm test, npm run build ve docs/astra-ui-test.py ile yerel Chromium çalışması kullanıldı. Tarayıcı testi yalnız geçici SQLite ve geliştirme kimlikleriyle çalıştırılır. 409 ve 403 negatif senaryolarda beklenir. migration.log önceki teslim koduyla oluşturulmuş v2 dosyasının v3'e geçişini, tekrar açılmasını ve eski yedeğin v2 ile okunmasını kaydeder.

Oda silme, tür değiştirme ve kopyalama kapalıdır. Doğrulanmış silme ve etkin süreç koruması ya da güvenilir kopyalama ve tür geçişi sözleşmesi yoktur. Fiziksel mobil cihaz, gerçek kullanıcı hesabı, dış sağlayıcı ve dağıtım denenmedi.
