# Kayıtlı MCP sunucusundan oda öneri API'si

Bu Express kayıt yardımcısı, mevcut yerel MCP sunucusu ve mevcut oda üyeliği üzerinden araç kataloglarından hazır oda önerileri üretir. Kullanıcının kendi AI'sına bir karar desteği sağlar; otomatik yürütücü/plancı değildir.

## Sunucu bağlantısı

`src/platform/mcp-room-api.ts` içinde bağımsız `registerMcpRoomRecommendationApi` yardımcısı vardır. Mevcut `src/server.ts` dosyasında kimlik, güvenli loopback middleware, JSON gövde sınırı ve kayıtlı MCP yöneticisi kurulduktan sonra (genel hata işleyicisinden önce) aşağıdaki gibi kayıt yapılmıştır. Gerçek sunucu uç noktası ayrı HTTP entegrasyon testinde doğrulanmıştır:

```ts
import { registerMcpRoomRecommendationApi } from "./platform/mcp-room-api.js";

registerMcpRoomRecommendationApi(app, {
  actorFrom,
  requireRoomRole: (roomId, actor, allowed) =>
    store.requireRoomRole(roomId, actor, allowed),
  readCatalog: (roomId, serverId, actor) =>
    mcpManager.readCatalog(roomId, serverId, actor),
});
```

Üç bağımlılığın da sağlanması zorunludur. `requireRoomRole` gerçek, eşzamanlı kayıtlı rolü döndürmelidir; no-op veya async bir geri çağırım izin sayılmaz. Mevcut `mcpManager.readCatalog` kesin oda/sunucu kimliği ve üyelik doğrulaması yapar. Bu yetki denetimleri atlanmamalıdır.

## API

`POST /api/rooms/:roomId/mcp/servers/:serverId/room-template-recommendations`

- Gerçek kayıtlı bir MCP sunucusu ve odaya erişimi olan açık kimlik gerekir. Sahip, editör ve görüntüleyici rolü yalnız öneri okuyabilir.
- Anonim veya başka odadaki kullanıcı engellenir. Var olmayan veya başka odaya ait sunucu 404 döndürür.
- İsteğe bağlı gövde yalnızca açık `declarations`, `resources` ve isteğe bağlı `expectedCatalogRevision` alanlarını kabul eder. Sunucu, oda, kimlik, araç kataloğu, komut, izin veya eylem alanları gövdeden kabul edilmez.
- Katalog gerçek kayıtlı sunucunun mevcut `tools/list` yöntemi ile okunur. Bu okuma gerekirse katalog yenileme isteği gönderebilir; MCP araç yürütme işlemi değildir.
- Üyelik, katalog okuması sonrasında da yeniden denetlenir.
- Beyanlar mevcut, benzersiz araç adlarına karşı denetlenir; yapısal/boyut sınırlarını aşan istekler reddedilir.
- İlk değerlendirme için boş JSON nesnesi veya boş gövde kullanılabilir.

Örnek gövde (kayıtlı sunucunun gerçekten `custom-editor` adlı bir araç bildirdiği varsayımıyla):

```json
{
  "declarations": [
    {"toolName": "custom-editor", "capabilities": ["video.edit"]}
  ],
  "resources": ["editing-brief"]
}
```

Yanıt `source: "mcp-tools-list-metadata"`, `rulesetVersion: 1`, `verified: false`, yetenek adayları ve oda önerilerini içerir. Kanıt kimlikleri hash olup MCP çalıştırma kimlikleri değildir. Adayların kökeni (tam ad, sabit tam eşanlamlı, açık beyan) görünür. Yanıtta aynı kayıtlı katalog örneğindeki `catalogRevision` bulunur. Önceden incelenen revizyonla öneri oluşturmak için `expectedCatalogRevision` gönderin; revizyon farklıysa içerik üretmeden 409, güncel katalog yeniden incelenmelidir. Revizyon yalnız bu MCP sunucu örneğinin süreç içi sayacıdır; kalıcı kimlik değildir.

`permissionReview`, tanınmış/beyan edilmiş aday araç kimliği başına birleştirilmiş capability ipuçlarını ve `effectHint` döndürür: `possible_write_or_execution` (en az bir olası yazma/çalıştırma ipucu), `read_like_unverified` (yalnız bilinen okuma benzeri ipuçları), `unknown` (diğerleri). Bu **gerçek araç etkisi, güvenlik sınıfı, izin veya güven yüzdesi değildir**. Araçlar adlarına uymayabilir; tüm girdiler `requiresSeparateAuthorization:true`, `verified:false` ile işaretlenir. Sınıflandırılmayan araçlar ayrıca sayılır ve otomatik onaylanmaz. Her gerçek erişim için güncel oda/araç yetkisi ve gerekli insan onayı ayrı değerlendirilmelidir.

Ham araç adları, açıklamaları, şemaları, sunucu ek metadata alanları, kimlik bilgileri veya ham MCP hata mesajları dönülmez. Sınıflandırılmamış araçlar `unclassifiedToolCount` ile sayılır; tanınmayan açık yetenek etiketleri `unknownDeclaredCapabilities` alanında gösterilir. `toolsExecuted`, `permissionsGranted`, `roomsCreated`, `resourcesBound`, `agentSessionsCreated` daima `false` olur. Öneri puanı güven yüzdesi değildir.

Öneri sonucunda oda veya izin oluşturulmaz; mevcut ayrı oda yaratma/izin uç noktaları kullanılmalıdır. Gerçek eklenti yeteneklerinin doğrulanması, uzak HTTP MCP, üretim kimlik doğrulaması ve UI üzerinden bu yeni kayıtlı-sunucu uç noktasının otomatik kullanımı henüz gösterilmemiştir.

## Test kapsamı

Yardımcının gerçek yerel Express sunucusuna kaydı, fake MCP subprocess katalog okuması, anonim/oda dışı/yabancı sunucu engeli, yanlış gövde, kayıtlı katalogdan aday üretimi, üyeliğin katalog okuması sırasında iptali ve ham verilerin gizlenmesi test edildi. Araç çağrısı yapılırsa fixture testinde hata üretir. Bu testler gerçek eklenti hesabı veya gerçek sağlayıcı araçları test etmez.
