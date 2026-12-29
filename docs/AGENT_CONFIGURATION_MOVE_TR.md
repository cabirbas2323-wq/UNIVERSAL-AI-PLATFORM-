# Başlatılmamış ajan yapılandırmasını taşıma

`POST /api/sessions/:sessionId/move`

İstek gövdesi yalnızca `{"destinationRoomId":"room_target"}` alanını alır. İsteği yapan kullanıcı kaynak oturumun sahibi ve çalışma alanının üyesi olmalıdır. Kaynak ve hedef odada sahip ya da editör rolü gerekir. Hedef, aynı çalışma alanında farklı bir oda olmalıdır.

Başarılı yanıt 201 ve `{ sourceSession, session }` döndürür. Kaynak oturum kendi odasında ve kimliğinde STOPPED olur. Hedefte yeni kimlikle bir CREATED oturumu oluşur. Yalnızca sağlayıcı ve etiket kopyalanır. Mesajlaşma kapalı başlar. Mevcut geçmiş ve izin bağları eski kimliğinde kalır. Çağrı sağlayıcı süreci başlatmaz.

Yalnızca CREATED kaynak oturumları uygundur. Diğer durumlar 409 verir. Aynı kaynakla yeniden deneme de 409 döndürür. Yetki eksikliği 403, geçersiz hedef veya istek 400 döndürür. SQLite iki değişikliği tek işlemde kaydeder. Kalıcı kayıt tamamlandıktan sonra yerel durum yayımlanır.

### AI kaydını silme ile kalıcı durdurma ayrımı

Mevcut açık onaylı oda bazlı kalıcı durdurma, oturum kimliğini ve geçmişi
koruyarak yapılandırmayı STOPPED durumuna getirir; canlı süreç varsa
durdurma sonucu ayrıca doğrulanır. Literal kayıt silme desteklenmez:
geçmiş mesaj/görev referansları, izin kayıtları, denetim izi ve eski
kimliklerin yeniden kullanılmaması korunmalıdır. Durdur işlemi kayıt silme
veya yalnız CREATED yapılandırmaya özel işlem değildir.
