# Hazır oda kataloğu ve yetenek önerileri (yerel prototip)

Bu modül platforma görev planlayan yeni bir AI eklemez. Kullanıcının bağladığı AI, hazır oda kataloğunu arayabilir, yapılandırılmış araç/yetenek beyanlarını inceleyebilir ve uygun oda şablonlarının listesini isteyebilir. Kullanıcı veya yetkilendirdiği AI seçimi yapar; öneri **hiçbir işlem yetkisi sağlamaz**.

## Şablonlar

`GET /api/room-templates` sürümlü şablon kataloğunu verir. Yazılım geliştirme v1 korunmuştur; katalogda ayrıca yedi iş akışı vardır:

| Şablon kimliği | Örnek odalar | Beyan edilmesi gereken kaynaklar |
|---|---|---|
| software-development@1 | Development, Test and Review, Bug Fix | repository |
| troubleshooting@1 | Diagnosis, Remediation | problem-report, diagnostic-evidence |
| research@1 | Source Research, Evidence Review | research-question |
| video-editing@1 | Media Assets, Video Editing, Export Review | media-files, editing-brief |
| design@1 | Design Studio, Design Review | design-brief |
| testing@1 | Test Planning, Test Execution | test-target, acceptance-criteria |
| administration@1 | Planning, Status Review | work-brief |
| game-development@1 | Yazılım Odası, Tasarım Odası, Test Odası, Hata Düzeltme Odası | yok |

Katalogdaki yetenek ipuçları (`capabilityHints`) bir araç izni değil açıklayıcı etiketlerdir. Bir şablonu örneğin `POST /api/workspaces/ws_default/room-templates/video-editing@1/instantiate` yoluyla açıkça seçmek mümkündür. Geriye uyumlu olarak sürüm eki olmadan en güncel şablon sürümü seçilir. Bilinmeyen sürüm 404 döndürür. Oda oluşturma için çalışma alanı sahibi veya editörü olmak gerekir. Kaynaklar bağlanmaz, ajanlar başlatılmaz ve yetki verilmez.

## Beyan edilen eklenti/araç yeteneklerinden öneri

`POST /api/workspaces/:workspaceId/room-template-recommendations`

Çağıran kullanıcı çalışma alanının sahibi, editörü veya görüntüleyicisi olmalıdır. Yerel geliştirme kimlik kipinin ve loopback güvenlik kısıtlarının aynısı geçerlidir. Üretim kimlik doğrulaması hâlâ uygulanmamıştır.

Örnek istek (yalnızca yalıtılmış yerel geliştirme sunucusu):

```sh
curl -X POST http://127.0.0.1:3000/api/workspaces/ws_default/room-template-recommendations \
  -H 'Content-Type: application/json' \
  -H 'x-actor-user-id: user_owner' \
  -d '{"tools":[{"toolId":"my-editor:render","capabilities":["video.edit","video.render"]},{"toolId":"my-editor:inspect","capabilities":["media.inspect","media.read"]}],"resources":["editing-brief"]}'
```

Öneri girişinin yapısı:

- `tools`: en fazla 128 benzersiz araç kimliği; her birinin en fazla 32 noktalı yetenek etiketi vardır.
- `toolId`: 128 karakteri aşmayan ve doğal dil içermeyen, opak bir kimlik.
- `resources`: isteğe bağlı, en fazla 64 beyan edilen kısa kaynak etiketi.
- Yetenekler, büyük/küçük harf normalizasyonu veya anahtar kelime tahmini olmadan **tam eşleşme** ile değerlendirilir.
- Yinelenen yetenek ipuçları yalnızca bir kere sayılır. Araç kimlikleri eşleşen ipuçları için kanıt olarak gösterilir.
- Boş/ilgisiz metadata için öneri dönmez.
- Sıralama: eşleşen benzersiz ipuçlarının tüm ipuçlarına oranı, ardından eşleşme sayısı, ardından sabit kimlik sırası. Bu bir ölçülebilir kapsama oranıdır; güven yüzdesi değildir.
- Bilinmeyen yetenekler `unmatchedDeclaredCapabilities` içinde döner. Eksik yetenek ipuçları şablon ve oda düzeyinde, eksik kaynak beyanları şablon düzeyinde görünür.
- Her oda kaydı `roomKey` ile birlikte katalogdaki `name`, `purpose` ve `recommendedAgentRole` alanlarını döndürür. Bağlı AI bu bilgileri aynı yanıtta yetenek eşleşmeleriyle birlikte değerlendirebilir. Önerilen ajan rolü, oda veya çalışma alanı üyelik yetkilerinden bağımsız bir katalog etiketidir.
- Yanıtta `source: "caller-declared-metadata"` ve `verified: false` bulunur. `permissionsGranted`, `resourcesBound`, `agentSessionsCreated`, `roomsCreated` ve `toolsExecuted` her zaman `false` değerindedir.

## Güvenlik ve uygulanmamış noktalar

Bu işlev eklentinin doğal dil açıklamasını veya kodunu yorumlamaz. Araçların gerçekten mevcut olduğunu, bildirilen yetenekleri sağladığını veya kaynakların gerçekten erişilebilir olduğunu kanıtlamaz. Bir eklenti metadata beyanında bulunabilir; kullanıcı/AI bu beyanı inceleyip kabul etmelidir. Bu çağrı MCP aracını yürütmez veya sunucu kaydetmez. Bir şablonu örneklemek de hiçbir yetkiye veya dosya erişimine yol açmaz; mevcut oda ve araç izin kuralları ayrıca uygulanır.

Yerel yönetim arayüzünde sürümlü hazır oda seçicisi, açık oda oluşturma düğmesi, kullanıcı beyanından öneri ve seçili odanın bağlı MCP sunucularından metadata önerisi vardır. Bunlar eklenti kurmaz, kaynak bağlamaz ve araç çalıştırmaz. MCP listesinde yalnız seçili odada kayıtlı ve şu anda bağlı sunucular görünür; kurulu fakat bağlı olmayan sunucular listelenmez. Bir sunucunun bağlı olması, her aracının kurulu, güvenilir veya doğrulanmış olduğunu kanıtlamaz. Araç adları/yetenek eşleşmeleri öneridir; izin vermek için mevcut yetki akışı ayrıca gerekir.

Katalog okunurken, boş döndüğünde veya okuma başarısız olduğunda arayüz ayrı durum gösterir. Başarılı şablon listesi oluşturulmuş oda değildir; seçilen sürümün odaları ancak kullanıcı ayrıca oluştur düğmesine bastığında oluşturulur. Öneriler otomatik oda ya da izin oluşturmaz. Gerçek dış eklenti kataloglarıyla güvenilir yetenek çıkarımı ve gerçek sağlayıcı/eklenti çalışabilirliğinin doğrulanması bu prototipin kapsamı dışındadır.
