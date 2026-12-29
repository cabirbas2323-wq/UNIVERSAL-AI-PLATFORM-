# MCP dışındaki eklentiler: yerel bildirim kataloğu

Universal AI Platform yeni bir planlayıcı veya AI modeli oluşturmaz. Güvenilen
yerel host, MCP kullanmayan araçların **açık beyan edilen** yeteneklerini ve
kaynak kategorilerini bu küçük SDK kataloğuna ekleyebilir. Kullanıcının kendi
AI'sı, katalogdan mevcut hazır oda önerilerini inceler ve hangi odayı/ajanı
seçeceğine kendisi karar verir.

Bu ilk katman eklenti kurmaz, çalıştırmaz, indirip incelemez, taramaz, otomatik
API keşfi veya ağ bağlantısı yapmaz. Gerçek eklentinin hangi işlevleri yerine
getirdiği henüz doğrulanmış sayılmaz. İzin vermez, oda oluşturmaz, ajan
başlatmaz, dosya/hesap bağlamaz. Ayrı bir host entegrasyonu gerçek araç
bağlantısı, sahiplik, kullanıcı onayı ve en az yetki kontrolünden sorumludur.

## Örnek: video düzenleyici ve araştırma aracı

Aşağıdaki adlar ve yetenekler **sentetik örnektir**. Belirli bir video
editörünün veya araştırma servisinin gerçek API'si ile bağlantı kurulmaz.

```ts
import {
  createPluginDescriptorRegistry,
  type PluginDescriptorReader,
} from "universal-ai-platform/sdk";

// Yalnız güvenilir host bu örneğin değişiklik yetkisini elinde tutar.
const host = createPluginDescriptorRegistry();

const rev1 = host.register({
  pluginId: "video-editor",
  tools: [
    { toolId: "asset-reader", capabilities: ["media.read", "media.inspect"] },
    { toolId: "timeline-edit", capabilities: ["video.edit"] },
    { toolId: "render", capabilities: ["video.render", "video.preview"] },
  ],
  resources: ["media-files", "editing-brief"],
}, 0);

const rev2 = host.register({
  pluginId: "research-tool",
  tools: [
    { toolId: "source-search", capabilities: ["web.search"] },
    { toolId: "read-source", capabilities: ["document.read", "citation.verify"] },
  ],
  resources: ["research-question"],
}, rev1);

// Uygun izinli yerel tüketiciye yalnız reader nesnesini verin;
// host nesnesini veya değiştirme metotlarını aktarmayın.
const reader: PluginDescriptorReader = host.reader;
const catalog = reader.catalog();
const video = reader.recommend({
  pluginIds: ["video-editor"],
  expectedCatalogRevision: rev2,
});
const research = reader.recommend({
  pluginIds: ["research-tool"],
  expectedCatalogRevision: catalog.catalogRevision,
});

console.log(video.recommendations.map(r => r.templateId)); // video-editing
console.log(research.recommendations.map(r => r.templateId)); // research
console.log(video.permissionReview);
// Örnek: timeline-edit için possible_write_or_execution ve
// requiresSeparateAuthorization: true; gerçekten izin verilmez.

// Sonradan kullanıcı/host eklentiyi devre dışı bırakırsa:
host.unregister("video-editor", rev2);
// Önceki revizyonla yeni öneri istemi 409 döner. Yeni kataloğu inceleyin.
```

Kullanıcının AI'sı mevcut yerel oda API'sini **ayrı, açıkça yetkilendirilmiş**
bir işlemle çağırabilir. Öneri sonucu tek başına bir izin, kimlik doğrulama,
araç çağrısı veya bağlanmış kaynak değildir. Katalogdan silmek yalnız
bildirimleri kaldırır; canlı eklenti veya çalışma izinleri varsa onları ilgili
host/izin mekanizmasından ayrıca iptal edin.

## Sözleşme ve sınırlar

- Her registry bağımsız, süreç-içi ve geçicidir. SQLite, Cloudflare/P2P,
  sunucu endpoint'i veya başka kalıcı/uzak depolama kullanılmaz. Yeniden
  başlatmada host bildirimleri yeniden oluşturur. `reader` yalnız
  `catalog()` ve `recommend()` yöntemlerini taşır.
- `pluginId` ve `toolId` host tarafından belirlenen 1–48 karakterlik
  küçük harf, sayı, `-` ve `_` içeren opak alias'lardır; ilk karakter
  harf veya sayı olmalıdır. Bir eklentinin içinde araç ID'leri benzersizdir.
  Başka bir eklenti aynı araç alias'ını kullanabilir; öneri kanıtında
  `plugin.<pluginId>.<toolId>` adı çakışmayı önler.
- Yalnız `pluginId`, `tools` (her araçta `toolId`, `capabilities`) ve
  isteğe bağlı `resources` alanları kabul edilir. Ham şema, açıklama,
  komut, URL, dosya yolu, credential, hesap değeri ve gerçek kaynak verisi
  gönderilmemelidir. Kullanılacak alias'ları host seçer; sözdizimi
  doğrulaması bir metnin gizli bilgi olup olmadığını ispatlayamaz.
- Sınırlar: 32 eklenti, her eklentide en fazla 32 araç, toplam 128 araç,
  araç başına 32 yetenek, toplam en fazla 64 benzersiz kaynak kategorisi.
  Kayıt durumunu kısmen değiştirmeden hatalı/kapasite aşan bildirimleri
  reddeder. Her okuma derin dondurulmuş ayrı veri projeksiyonları döndürür.
- Yetenekler katalogla **yalnız tam eşleşir**. Örneğin `video.edit` bir
  şablon ipucudur; `custom.experimental` geçerli ancak bilinmeyen bir
  beyan ise `supportedByRoomCatalog: false` ve
  `unknownDeclaredCapabilities` ile bildirilir. Joker karakterler ve
  hatalı sözdizimi reddedilir. Kaynaklar kategori ipucudur; bilinmeyenler
  `unknownDeclaredResources` içinde yer alır. Hiçbir kaynak varlığı,
  sahibi veya erişim izni doğrulanmış kabul edilmez.
- Her aday `source: "host-declaration"`, `verified: false` taşır.
  `permissionReview` her araç için ayrı izin gerektiğini belirtir.
  Bilinen olası yazma/çalıştırma etkileri önceliklidir; tamamen bilinen
  okuma-benzeri ipuçları `read_like_unverified`, diğerleri `unknown`
  olur. Boş yetenek listesi için araç adına bakıp tahmin yürütülmez.
  Her sonuçta `permissionsGranted`, `resourcesBound`, `toolsExecuted`,
  `roomsCreated` ve `agentSessionsCreated` alanları `false` kalır.
- Revizyon 0'dan başlar, her başarılı register/unregister işleminde bir
  artar; salt okumada, başarısız işlemde veya yinelenen kayıtta değişmez.
  Aynı eklenti ID'si ikinci kez kaydedilemez (409). Bilerek değiştirmek
  için önce unregister sonra register yapın. İsteğe bağlı
  `expectedCatalogRevision` farklıysa 409; olmayan ID 404; biçim hatası
  400; kapasite sınırı 429. `pluginIds: []` açıkça boş seçimdir,
  atlanırsa katalogdaki tüm bildirimler incelenir.
- `reader` bir JavaScript yetenek ayrımıdır; aynı süreçte kötü niyetli
  kod için OS sandbox veya kimlik doğrulama değildir. Host'a ait güvenilir
  veri nesnelerini kullanın. Aktarılan getter/Proxy/sınıf/seyrek diziler
  kabul edilmez; eklenti kodu bu katalog tarafından çağrılmaz.

`recommend()` ayrı bir planner oluşturmaz; mevcut
`recommendRoomTemplates` saf eşleştirme mantığını kullanarak hazır
şablonların karşılanan/eksik ipuçlarını ve sıralı önerilerini döndürür.
Gerçek oda, ajan, araç ve kaynak seçimi kullanıcıya veya bağlı AI'sına aittir.
