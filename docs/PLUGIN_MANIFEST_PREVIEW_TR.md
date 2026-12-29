# Seçili oda için salt okunur eklenti manifesti önizlemesi

UAP yerel API ve Node SDK, kullanıcının veya bağladığı yetkili AI'nın açıkça sağladığı metadata manifestini inceler. Bu, eklentiyi yüklemek, çalıştırmak, bağlantı hesabına erişmek, oda/ajan oluşturmak, kaynak bağlamak veya izin vermek değildir. Oda önerileri mevcut deklaratif katalogdan gelir; karar ve planlama kullanıcının bağlı AI'sına aittir.

- `POST /api/rooms/:roomId/plugin-manifest-preview` gövdesi yalnız `{pluginId, manifestBase64url}`. `pluginId` seçilen manifestteki opak kimlik ile birebir aynı olmalıdır. UTF-8 manifestin kanonik base64url biçimi en çok 192 KiB − 128 bayt, genel istek sınırı korunur. Kullanıcı tarafından seçilen dosya yolu/URI sunucuya iletilmez; API dosya okumaz. Bilinmeyen/duplicate JSON alanı, geçersiz UTF-8, gizli veya yürütülebilir alan ve aşırı boyut reddedilir.
- Güncel oda OWNER/EDITOR **ve** workspace OWNER/EDITOR birlikte gerekir; oda viewer veya workspace viewer reddedilir. Yanıt sadece seçili oda kimliği, verilen manifestin normalleştirilmiş deklaratif metadata, SHA-256, boyut ve kendisine bağlı sınırlı öneriler; cache yok, kalıcı kayıt yok.
- `LocalRoomClient.previewPluginManifest(roomId, pluginId, bytes)` sadece açıkça verilen gerçek, izole Uint8Array/Buffer baytlarını kopyalar; proxy/shared/subclass/getter yolunu kabul etmez. Gönderilen baytları yerelde tekrar ayrıştırır, geçici deklaratif registry ile öneriyi hesaplar ve gelen **tam yapısal sonucu** eşleştirir. Aynı SHA gösterilip farklı araç/öneri gönderilen sahte yanıt reddedilir. Yanıtın bütün etkileri `false`, sağlayıcı doğrulaması da `false` olmalıdır.
- Bu bir güvenilir yerel önizlemedir; bir başka makine veya gerçek eklentinin kullanılabilirliği/ispatı değildir. Dosyanın içerdiği türler ve yetenekler sahibinin beyanıdır. Gerçek kurulum/izin/araç kullanımına ayrı açık yetki gerekir. Hesap bilgisi, sır veya ham kullanıcı verisi bu manifestte yer almamalıdır.

```ts
const reviewed = await client.previewPluginManifest(roomId, 'video-editor', manifestBytes);
// reviewed.manifest.verified === false; reviewed.recommendations.permissionsGranted === false
```

Doğrulama: gerçek yerel HTTP ve Node SDK testleri, rol kesişimi, malformed/tam hash, aynı hash sahte descriptor, foreign evidence, hostile bytes/no request ve kalıcı durum değişikliği olmadığını denetler. Bu API için live eklenti/model hesabı kullanılmaz.
