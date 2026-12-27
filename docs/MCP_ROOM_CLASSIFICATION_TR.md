# MCP araç kataloğundan hazır oda önerisine köprü

`src/platform/mcp-room-classification.ts` mevcut MCP `tools/list` sonuçlarını, oda öneri motorunun kabul ettiği yapılandırılmış yetenek adaylarına çevirir. Ayrı, salt-okunur bir SDK işlemi olarak kullanılabilir. Sunucu yönetimi, araç çalıştırma veya izin verme işlevi değildir; yeni HTTP rotası ya da panel düğmesi eklenmemiştir.

## Örnek

Mevcut `McpPlatformManager.listTools(roomId, serverId, actorUserId)` metodu çağıranın oda erişimini kontrol eder ve kayıtlı sunucunun araç kataloğunu döndürür. Bu adım mevcut MCP bağlantısına katalog isteği gönderebilir; sınıflandırıcı ise yalnız geri dönen veriyi işler:

```ts
import { classifyMcpToolCatalog } from "./platform/mcp-room-classification.js";
import { recommendRoomTemplates } from "./platform/room-recommendations.js";

// manager, actorUserId, roomId ve serverId uygulamanın mevcut bağlamından gelir.
const tools = await manager.listTools(roomId, serverId, actorUserId);
const classified = classifyMcpToolCatalog({
  serverId,
  tools,
  // İsteğe bağlı: kullanıcı/bağlı AI tarafından beyan edilen aday eşleşmeler.
  // toolName katalogda gerçekten yer almalı; aşağıdaki örnekte "custom-editor"
  // adının katalogda bulunduğu varsayılmıştır.
  declarations: [{ toolName: "custom-editor", capabilities: ["video.edit"] }],
  resources: ["editing-brief"],
});
const recommendations = recommendRoomTemplates(classified.recommendationInput);
```

Aday ve öneri sonuçları her zaman `verified: false` durumundadır. Öneri girdileri mevcut yerel oda önerisi API'sine de gönderilebilir. Aday kayıtları, hangi MCP sunucusunun hangi beyan edilen araç adıyla hangi yetenek ipucunu ilişkilendirdiğini belirtir. Öneri kanıtlarındaki `toolId` bu kayıt ile ilişkilendirilebilir; yalnız öneri için kullanılan, sunucu ve araç adına dayanan kararlı bir hash kimliğidir. **MCP çağrı veya izin kaynak kimliği değildir.**

## Sürüm 1 kuralları

1. Tam katalog yetenek etiketi ile aynı araç adı: ör. `video.edit` → `video.edit` (`exact-canonical-name`).
2. Küçük sabit bir eşanlamlı araç adı listesi: ör. `render_video` → `video.render`, `search_web` → `web.search`, `run_tests` → `test.run` (`exact-known-alias`). Eşleşme yalnız tam ve büyük/küçük harfe duyarlıdır.
3. Kullanıcının veya bağlı AI'nın açık yapılandırılmış beyanı: katalogdaki benzersiz araç adı + noktalı yetenek etiketi (`caller-declaration`). Birden fazla kaynak aynı ipucunu önerirse kökenleri ayrı kayıt olarak korunur; oda önerisinde aynı ipucu tek sayılır.

Doğal dil açıklaması, şema içeriği, serbest metin ve araç açıklamalarına gömülü izin veya yetenek iddiaları **yorumlanmaz**. MCP ek metadata alanları otomatik beyan olarak kabul edilmez. Örnek olarak `render_video_now`, `Video.Edit` ve `edit_video_backup` tahminle eşleştirilmez.

- Katalogda 200 aracın üstü, yinelenen veya geçersiz araç adları reddedilir.
- Oda önerisi için en fazla 128 eşleşen araç, araç başına 32 benzersiz yetenek ve en fazla 64 kaynak beyanı kabul edilir. Daha geniş bir eşleşme kümesi sessizce kırpılmaz; çağıran daha küçük katalog alt kümesi seçebilir.
- Eşleşmesi olmayan araç adları `unclassifiedToolNames` içinde; açık beyan edilmiş fakat oda kataloğunda tanınmayan yetenekler `unknownDeclaredCapabilities` içinde gösterilir.
- Aday sırası ve kimlikleri kararlıdır; aynı araç farklı MCP sunucusuna aitse farklı kimlik elde eder.

## Güvenlik ve sınırlamalar

Bir sunucunun araç adı veya beyan edilen yeteneği gerçek yetenek, güvenilirlik veya erişim izni kanıtı değildir. Bu nedenle örtük veya otomatik kayıt kabul edilmez; öneri aracın komutunu çağırmaz, yeni sunucu bağlamaz, yeni oda/ajan oluşturmaz, kaynaklara erişmez ve izin vermez. Öneri sonucu sonradan açık seçim ile kullanılmalı; mevcut oda üyeliği ve araç başına izin kontrolleri ayrıca geçerlidir.

Doğal dilden gerçek ve güvenilir yetenek çıkarımı, gerçek eklenti hesapları, uzak MCP bağlantısı, canlı kullanıcı eklentileri, üretim kimlik doğrulaması ve UI üzerinden otomatik katalog köprüsü uygulanmamıştır. Testler gerçek yerel fixture MCP `tools/list` akışını ve doğrudan sentetik metadata sınıflandırmasını kapsar; fixture araçları sınıflandırma testinde çalıştırılmaz.
