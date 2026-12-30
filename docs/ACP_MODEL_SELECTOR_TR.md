# Yerel ACP model seçeneği (salt okunur)

Oda yönetimindeki **AI ile Canlı İletişim** panelinde, kendi hazır/çalışan
ACP oturumunuzu seçin. **Model seçeneğini oku** düğmesi özel bir pencere
açar; pencerenin içindeki aynı adlı düğmeye bastığınızda bir yerel GET yapılır.
Otomatik sağlayıcı komutu, hesap giriş/denetimi, model değişimi veya yeni
oturum işlemi yoktur. Diğer üyelerin model seçeneği oda listelerinde,
ana ekranda, ortak kartlarda veya mesajlarda gösterilmez.

Model seçeneği **sağlayıcının bildirdiği oturum seçicisinin değeri**dir.
`auto` veya `default` bir sağlayıcı seçeneği olabilir; gerçek çıkarım modelinin,
hesabın, API sürümünün, hız/kredi/kotanın veya sağlayıcının dürüstlüğünün
kanıtı değildir. Boş, belirsiz, geçersiz veya güvenli biçimde gösterilemeyen
değer bilinmiyor olarak kalır. Gösterilen değer tıklama anındaki yerel
okumadır, canlı akış değildir. Pencere kapanınca veya yerel kapsam
değişince görünüm temizlenir.

Protokol: mevcut ACP v1 `session/new`/`session/load` yanıtındaki
`configOptions` ve aynı upstream oturum kimliğine ait tam
`config_option_update` bildirimi. Tek bir `category: "model"`,
`type: "select"`, tek eşleşen `currentValue` gerekli. Bu değer küçük,
sınırlı güvenli bir ASCII kimlik olmalıdır; URL, dosya yolu, credential
biçimleri, belirsiz ve eski deneysel `models/currentModelId` kullanılmaz.
Eski alanlara, seçenek isimlerine, sağlayıcı adına, hız ve düşünme ayarına
bakarak model tahmin edilmez.
Kaynak: [ACP v1 Session Config Options](https://agentclientprotocol.com/protocol/v1/session-config-options).

Özel API: `GET /api/acp/sessions/:sessionId/model`. Sorgu/gövde yok,
güvenli yerel Bearer kimliği, tek `x-uap-expected-actor` eşleşmesi,
yerel platform sahibi, değiştirilemez çalışma alanı sahibi, kendi oturum
sahibi ve geçerli oda yazma rolü gerekir. SDK
`LocalRoomClient.getAcpModelSelector(sessionId, roomId, expectedActorId)`
kimliği önce/sonra kontrol eder; yanıt aynı oturum/oda ve kaynakla
eşleştirilir. Sonuç:
`{source:"provider-reported-session-selector",sessionId,roomId,modelId}`,
`modelId` string veya null. Yalnız mevcut yerel çalışma belleğinde,
yetki revizyonu/oturum faaliyetiyle bağlı, durdurma, çıkış, rol kaybı/
yeniden verme sonrası eski değer dirilmez. Ham yapılandırma,
seçenekler, açıklamalar, kimlik bilgileri, sunucu kayıtları veya
SQLite'a model seçeneği yazılmaz. Doğrulanmış gerçek sağlayıcı hesabı yok;
testler özel sahte ACP stdio işlemi, gerçek yerel HTTP ve Chromium ile
yapılmıştır.
