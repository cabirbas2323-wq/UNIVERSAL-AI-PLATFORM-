# Kişisel yerel oda notu

Her yerel kullanıcı, erişebildiği her oda için yalnızca kendisine ait tek bir not tutabilir. Bu içerik ortak oda mesajı, görev listesi, AI prompt'u veya P2P paylaşımı değildir. Oda sahibi başka kullanıcının notunu okuyamaz veya değiştiremez. Oda notu hiçbir sağlayıcıya, Cloudflare'a, başka cihaza ya da sunucu dışındaki bir hizmete aktarılmaz; yalnız yerel UAP veritabanında durur.

## Yerel API

Her iki yöntem mevcut yerel kimlik doğrulamasını kullanır. Kimlik doğrudan doğrulanmış aktörden alınır; gövde veya query ile başka kullanıcı seçilemez. İsteğe bağlı tek `x-uap-expected-actor` başlığı yalnız doğrulanmış aktörle birebir karşılaştırılır; aktör seçiminde kullanılmaz. Başlık geçersiz, tekrarlı veya farklıysa not deposuna erişmeden 403 döner. Eski ham istemciler başlıksız çağrı yapabilir; SDK ve Dashboard doğrulanmış aktörünü bu başlıkla sabitler.

- `GET /api/rooms/:roomId/note`: aktörün kendi notunu okur, bir kayıt yoksa `{"roomId":"...","text":"","revision":0,"updatedAt":null}` döndürür. Okuma hiçbir kayıt oluşturmaz.
- `PATCH /api/rooms/:roomId/note`: yalnızca `{"expectedRevision":0,"text":"Kişisel not"}` biçimindeki tam JSON kabul edilir. Kaydetme açık çağrı ile yapılır, otomatik yazma yoktur. 200 yanıtı doğrudan `{"roomId":"...","text":"Kişisel not","revision":1,"updatedAt":"2026-01-01T00:00:00.000Z"}` gibi bir kayıttır. `Cache-Control: no-store` kullanılır.

Metin en fazla 4000 UTF-16 kod birimi olabilir. Satır sonları CRLF'den LF'ye çevrilir, boşluk ve sekmeler korunur. LF/tab dışındaki kontrol karakterleri, geçersiz Unicode ve yanıltıcı yön karakterleri reddedilir. Boş metin mevcut notun içeriğini açık biçimde temizler, ancak kaydın revizyonunu korur/ilerletir; ayrı DELETE işlemi yoktur. Hiç kayıt yokken boş kaydetme de kayıt oluşturmaz. Aynı kanonik metin ve doğru revizyon değişiklik yapmaz; eski revizyon aynı metin dahi olsa 409 döndürür. 32 KiB sınırlı UTF-8 JSON gövdesinde çift/kaçış karakterli tekrar eden alan adları ve ek alanlar reddedilir.

## Yetki, gizlilik ve sınırlar

- Kullanıcı hem oda hem çalışma alanına üye olmalıdır. Viewer kendi geçmiş notunu yalnız okuyabilir. Owner/editor iki kapsamda da düzenleme yetkisine sahip olduğunda sadece kendi notunu yazabilir.
- Üyelik geri alındığında not silinmez, aktör artık erişemez. Aynı aktör tekrar yetkilendirilirse kendi eski notunu yeniden görebilir. Oda yöneticisi başka bir kullanıcının notuna erişim kazanmaz.
- En fazla 64 not/oda, 100 not/aktör, 1000 toplam yerel kayıt. Boşaltılan önceki notların revizyonu ve kota kaydı korunur; şu anda arşiv/silme veya otomatik temizlik yoktur. Kapasite dolunca yeni kayıt 429 döndürür, var olan kayıt güncellenebilir.
- Kaydetme hatası 503, eski revizyon 409; cevap kaybolursa kesinlikle otomatik PATCH tekrarlanmaz. Önce yeniden okuyup durumu değerlendirin.
- Not metni audit, hata çıktısı, ortak oda metadata'sı veya başka aktöre ait yanıt içine yazılmaz. Aktif kimliğin yerel Bearer anahtarı ve SHA-256 parmak izi istek/yanıtta reddedilir; bu genel gizli veri tarayıcısı değildir. Hesap parolası, token, hassas müşteri verisi veya özel konuşmayı notlara eklemeyin.
- SQLite v7, oda/aktör anahtarlı tablo ekler. Kaydetme öncesi önceki kayıt eşleşir; aynı SQL transaction içinde yeni kayıt doğrulanır. Hata ilgisiz yetkileri veya oda kayıtlarını değiştirmez. V6 ve daha eski kanonik veritabanları yerel runtime açılırken atomik yükseltilir; eski yedekler özgün sürümünde kalır.
- Yerel SQLite dosyası ve normal DB yedeği kişisel notları **şifrelenmemiş** olarak içerir. Aynı OS hesabındaki güvenilmeyen süreçlerden veya DB dosyasına erişen kişiden koruyan bir sandbox değildir. Yedeği sadece güvenilir özel yerel yerde tutun, başka kullanıcılara ve buluta göndermeyin. [SQLite yedekleme](SQLITE_SNAPSHOT_TR.md) doğrulaması ham not metnini dışa vermez.

## Dashboard

Odalar → alt oda yönetimi → **Notlar** → **Özel oda notunu aç**.
Form açıldıktan sonra yalnız doğrulanmış yerel kimliğinizin notu okunur. Düzenleme
ayrı bir kaydetme eylemidir. Kaydetmeden kapanan geçerli taslak bu sekmenin
belleğinde kalabilir; **Geçici taslağı getir** açıkça seçilmeden eski kayıt
üzerine geçirilmez. Kimlik değiştiğinde taslak temizlenir. Çakışma veya kayıp
yanıtta yeniden otomatik PATCH gönderilmez; **Güncel notu oku** yerel durumu
doğrular. Üyelik geri alındığı gözlenirse içerik temizlenir ve düzenleme kapanır.

Metni boş kaydetmek yalnız mantıksal kayıt değişikliğidir; eski SQLite WAL,
dosya boş alanı veya geçmiş yedeklerden adli veri silme garantisi vermez.
Aynı kimliğin yetkili yerel API istemcisi kendi notunu okuyabilir; AI'lara veya
diğer kullanıcılara otomatik paylaşım yoktur.

Gerçek dış hesap, uzak cihaz veya canlı Cloudflare kullanılmadı.

Aynı yerel aktörün açık yetkilendirmesiyle programatik kullanım için [oda notu SDK kılavuzu](ROOM_NOTES_SDK_TR.md).
