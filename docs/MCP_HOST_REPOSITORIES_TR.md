# İsteğe bağlı MCP oda bağlantıları (yerel, salt okunur)

Mevcut yerel MCP host köprüsünde depo bağlantıları varsayılan olarak
kapalıdır. Operatör, güvenilen MCP istemcisine özel yerel yapılandırmada
`UAP_MCP_HOST_REPOSITORIES=1` verirse
`uap_room_repository_links` aracı listelenir. Kapalı tutmak için değişkeni
tanımlamayın. Başka değer geçersiz yapılandırmadır.
Mevcut MCP 2025-11-25 stdio yaşam döngüsü, sabit loopback HTTP ve yerel
Bearer kimliği aynen kullanılır. Yeni araç argüman almaz; oda seçemez.

Sadece ayarlanmış odaya üye olan güncel yerel kimlik, oda sahibinin açıkça
paylaştığı canonical HTTPS GitHub bağlantılarını okuyabilir. Araç
`source`, `scope`, `total`, `returned`, `truncated`, `links` ve
`repositoryAccess:"not_verified"` alanlarını döndürür.
Her bağlantı sadece `url`, `kind` ve `verified:false` içerir.
Bağlantı/oda kimliği, oluşturma zamanı, kullanıcı adı, hesap, dosya,
kimlik bilgisi, izin veya depo içeriği dönmez. Büyük listeler 8192 baytlık
mevcut tel sınırını korumak için bütünüyle doğrulanır, yalnızca sığan
tam kayıtlar döner ve `truncated:true` açıkça belirtilir.

Her çağrıda kimlik, oda üyeliği ve tüm katalog kayıtları tekrar okunur;
sonuç yayınlanmadan önce kimlik/rol ve katalog değişimi denetlenir.
Yetki veya bağlantı metadatası değişmişse eski sonuç yayınlanmaz.
Ayrı HTTP çağrıları transaction olmadığından kontroller arası mutlak
atomiklik garantisi verilmez; sonuç anlık yerel metadata projeksiyonudur.
GitHub erişimi/kimlik doğrulaması/fork ilişkisi veya repo varlığı kanıtı
değildir; ağda gezinti, klonlama, dosya erişimi, AI başlatma, araç izni,
otomatik görev veya uzak sunucu işlemi yapılmaz.
