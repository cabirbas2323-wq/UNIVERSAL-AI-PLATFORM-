# Yerel, manuel yapısal bağlam HTTP arayüzü

Bu modül `src/environment/context-api.ts` altında Express route kayıt fonksiyonudur; `src/server.ts` içine owner yetkisi, açık Chromium/Touchpoint allowlist ve kapanış temizliği ile entegre edilmiştir. Kendi kendine gözlem yapmaz, ekran görüntüsü veya AI hesabı kullanmaz, cihazı kontrol etmez. Yalnızca açık istemle, mevcut ve yetkilendirilmiş yapısal adaptörden bir gözlem alıp `STRUCTURAL_CONTEXT_TR.md` belgesindeki SDK ile karşılaştırır ve seçili elemanları teşhis eder.

## Kayıt / entegrasyon

`src/server.ts` içinde mevcut yerel Host/Origin, dev-auth ve JSON body sınırları **korunmalıdır**. Import ekleyip mevcut hata işleyicisinden önce kayıt yapın. Adaptörleri genel eklenti keşfinden otomatik açmayın: yerel, explicit allowlist kullanın.

```ts
import { registerStructuralContextRoutes } from "./environment/context-api.js";

// Mevcut platformOwnerFrom() ve requireTouchpointDesktop() fonksiyonları.
// Express JSON/Host/Origin middleware'den SONRA ve error handler'dan ÖNCE:
const structuralContextApi = registerStructuralContextRoutes(app, {
  authorizeOwner: platformOwnerFrom,
  resolveAdapter(adapterId, actor) {
    // actor zaten platformOwnerFrom ile doğrulanır; ek yetki gerekiyorsa
    // burada adapter + actor özelinde kontrol edin.
    if (adapterId === chromiumBrowserAdapter.descriptor.adapterId) {
      return chromiumBrowserAdapter;
    }
    if (adapterId === touchpointDesktopAdapter.descriptor.adapterId) {
      requireTouchpointDesktop();
      return touchpointDesktopAdapter;
    }
    throw new NotFoundError("Unsupported structural adapter");
  },
});
// startServer() içindeki beginDrain() aşamasında:
// structuralContextApi.close();
```

Yerel kimlik, açık dev-auth başlığı veya opt-in yerel Bearer token ile sağlanır; bunlar gerçek üretim hesap kimliği değildir. Aktör, mevcut platform-owner kontrolü ile doğrulanır. Üretim sunucusu veya LAN üzerinde açmayın. Modülün kendisi mahalle/ağ, kimlik sağlayıcısı veya OS sandbox kontrolü uygulamaz; bunlar mevcut app altyapısının sorumluluğudur.

## İstekler

`POST /api/environment/context/observe`

```json
{
  "adapterId": "chromium-cdp-browser",
  "environmentId": "tab-id-from-local-target-list",
  "diagnoseElementIds": ["cdp:opaque-element-id-from-observation"]
}
```

`diagnoseElementIds` isteğe bağlıdır; en çok 64 benzersiz, boş olmayan kimlik. `environmentId` ve `adapterId` açık, en fazla 512 karakter ve kontrol karakteri içermeyen değerlerdir. `includeLabels`, `includePageTitle`, `includeVisualEvidence`, başka actor, keyfi metadata veya başka alan kabul edilmez. Adaptör her zaman false bayraklarla çağrılır. Kullanıcının yetkili hedef seçmesi gerekir.

Örnek cevap (ilk çağrı):

```json
{
  "context": {
    "schemaVersion": 1,
    "observation": {"observationId": "sample-1", "capturedAt": "2026-01-01T00:00:00Z"},
    "delta": null,
    "diagnoses": [],
    "sampleSequence": 1,
    "eventSummary": {"coverage":"sample_only","counts":[],"truncated":false,
      "sourceRevision":null,"sourceContinuity":"unknown","eventOrder":"unknown",
      "sequenceGap":"unknown","staleEvents":false,"duplicateEvents":false}
  }
}
```

İsteğe bağlı `geometryElementIds` ile seçilen en çok 64 benzersiz elemanın yalnız sayısal geometrisini alabilirsiniz. Varsayılan cevapta `geometry` yoktur. Örnek: `{"adapterId":"chromium-cdp-browser","environmentId":"tab-id-from-local-target-list","geometryElementIds":["cdp:opaque-element-id-from-observation"]}`. Her sonuç `elementId`, `presence` (observed/not_observed), `local2D` (bildirilen sınır kutusu + çerçeve ID, space, birim, eksen, origin, boyut, ölçek ve biliniyorsa ekran ofseti) ve `world3D` (ayrı dünya koordinatları) içerir. Bilinmeyen veya geçersiz yerel geometri null; gözlenmeyen eleman silinmiş sayılmaz. Dünya koordinatı ekran konumuna çevrilmez. Seçilmeyen elemanların geometri değerleri, etiketler, URL, screenshot, serbest metadata verilmez. Yetki kontrolü ve reset sınırları aynı; yalnız yerel, açık istek. Önceki/yeni örnekler aynı kapsamda değerlendirilmelidir.

İkinci başarılı çağrıda (aynı actor, adapter, environment ve TTL içinde), `delta` yapısal değişim ve önceki/yeni gözlem referanslarını içerir. Teşhisler eleman kimliği ve ayrı kanıt temelli bulgular ile döner. Ham gözlem, etiket, başlık, özellik değerleri, screenshot, orijinal evidence veya event payload'ları dışarı verilmez. Kimlik ve zaman bilgileri de yerel bağlamdır; ortak oda ile otomatik paylaşılmaz. `Cache-Control: no-store` eklenir.

`POST /api/environment/context/reset`

```json
{"adapterId":"chromium-cdp-browser","environmentId":"tab-id-from-local-target-list"}
```

`{"reset":true,"pendingObservation":false}` cevabı döner. Reset adaptörü çağırmaz. Aynı scope içinde gözlem çalışıyorsa `pendingObservation:true`; o gözlemin sonucu iptal edilir ve tamamlanana kadar aynı scope'a yeni istem kabul edilmez. Önceki örnek silinir.

## Sınırlar ve hata davranışı

- Varsayılan 120 saniye boşta kalma TTL (en fazla 300 saniye), 24 toplam oturum, actor başına 8 oturum ve aynı anda 4 gözlem; toplam ve eşzamanlı sınırlar yapılandırılabilir, 64'ü aşmaz. Süresi dolan boş örnekler zamanlayıcıyla silinir. Kalıcı disk verisi veya sunucu tarafında içerik arşivi oluşturulmaz.
- Her scope için aynı anda bir gözlem. Eşzamanlı ikinci çağrı 409; kapasite dolması 429. Kullanıcılar/ortamlar arasında örnek taşınmaz. Yetki ve adaptör kullanılabilirliği gözlem sonrası tekrar doğrulanır. Yetki reddi veya başarısız örnek, önceki scope önbelleğini geçersiz kılar.
- 30 saniye HTTP gözlem zaman aşımı (maksimum 60 saniye), 504 döner. Bugünkü adaptör arayüzü iptal sinyali desteklemediği için reset veya timeout sonrasında arka plandaki çağrı tamamlanana kadar kapasite slotu rezerve kalır. Böylece hiçbir zaman kontrolsüz şekilde yeni çağrı başlatılmaz veya zaman aşımından sonra eski gözlem yazılmaz. Adaptör sonsuza kadar takılırsa yeni istekler engellenebilir; gerçek adaptörlerin kendi timeout'ları ve ileride abort-sinyali gerekir.
- Ham adaptör hataları kullanıcıya dökülmez; uyumsuz gözlem veya driver hatası genel 502. Kimlik/rol, izin verilen adaptör ve malformed request hataları ayrı 401/403/404/400.
- Başarıyla doğrulanmış istek sırasında adaptörün artık erişilemez olduğu, kimliği uyuşmadığı veya farklı bir instance ile değiştiği gözlenirse o actor + adapter kapsamındaki bütün idle baseline'lar silinir; sürmekte olan eski gözlemler iptal edilir fakat tamamlanana kadar kapasite slotları korunur. Yeniden aynı adaptör erişilebilir olsa bile reddedilmiş eski örneğin delta/geometry/event bilgisi dönmez. Gözlem sonrası owner yetkilendirmesi reddedilirse aynı actor'un tüm eski context'leri temizlenir; ayrı actor'lar etkilenmez. İlk doğrulamayı geçmeyen anonim/forged istek başka actor'un cache'ini silmez. Henüz gözlenmemiş iptal/yeniden yetkilendirme veya adaptör değişikliği otomatik bilinemez; bunlar için TTL ve her istekte yeniden yetkilendirme sınırları geçerlidir. Kapatma, reset veya süre dolunca örnek bırakılır.
- Bu HTTP modülü için sahte adaptör ve gerçek loopback Express HTTP istemcisi ile test yapılmıştır. Üretim auth, canlı Chrome/Windows/oyun gözlemi, action doğrulaması ya da otomatik polling kapsamda değildir. Mevcut ham browser/desktop observe API'leri değiştirilmemiştir.

Test: `node --import tsx --test src/tests/structural-context-api.test.ts`.

### Olay özeti ve süreklilik
Her başarılı owner-only gözlem `sampleSequence` değerini bir artırır; reset, TTL, izin iptali veya adaptör değişimi yeni bir oturum başlatır. `eventSummary` yalnız sabit izinli olay türlerinin sayısını ve küçük bütünlük alanlarını verir. `sourceRevision` yalnız trusted yerel adapter'ın revision/tick değeridir; `sourceContinuity` aynı opak source kimliği içinde sürekliliği açıklar. Yalnız `contiguous_sample_counter` taahhüdü verilmişse art arda olmayan revision `gap` olur. Monotonik revision/tick kaynaklarında artış `advanced` olarak verilir; örnek atlandığı iddia edilmez. Gerileme `stale`, source kimliği değişimi `source_changed` olur. Adapter aynı doğrulanabilir opak kaynak kimliğini ve karşılaştırılabilir sayaç semantiğini sağlamazsa `unknown` kalır; eksik iki kimlik aynı kaynak kabul edilmez. Revision bilgisi olay veya eylem başarısı kanıtı değildir.

`eventOrder` yalnız tüm örnek olaylarında güvenli integer `sequence` varsa `ordered` olur; sıra düşüşü `reordered` olur. `sequenceGap` yalnız adapter `eventSequenceSemantics=contiguous_event_counter` bildirdiğinde hesaplanır. `sample_tick` ve anlamsal taahhüdü olmayan kaynaklarda sayısal sıçrama için `unknown` kalır. `staleEvents` örnek penceresi dışı zamanları, `duplicateEvents` aynı örnek veya önceki oturumlarda tekrar kullanılan ID'leri işaretler. Reordered, boşluk, gerileme, stale veya tekrar işaretli örneklerden event-history yönlendirmesi yapılmaz; bu bütünlük uyarıları varsa `sample_only` sayı listesi gönderilmez (`counts: []`); uyarılar ve tekrar kontrolü için gerekli özet kimlikler yerel oturumda korunur. HTTP SDK uyarıyla birlikte pozitif sample-only sayı gelirse yine reddeder. Kapsam `unknown` ise benzersiz, taze girişlerin sınırlı sayımı yalnız gözlenen örnek olarak kalır; uyarı yokluğu da tam geçmiş kanıtı değildir. En çok 256 giriş incelenir; 1024 yakın event ID digest'i scope oturumunda tutulur. Kimlik, event zamanı ve payload cevapta yoktur.

Chromium CDP yalnız açık gözlem bağlantısı süresince Page.frameResized, Page.loadEventFired, DOM.documentUpdated ve Accessibility.nodesUpdated bildirimlerini toplar; payload tutulmaz. Erişim kapalıyken veya örnekler arasında sürekli takip yok. Diğer adaptörler event desteği bildirmediğinde kapsam `unknown` kalır. Sıfır olay değişiklik olmadığı anlamına gelmez, bir olay da beklenen kullanıcı eyleminin başarı kanıtı değildir. Olaylar ve sayaçlar otomatik P2P/oda paylaşımına gönderilmez.

Gerçek yerel Chromium + owner-only HTTP adapter discontinuity kontrolü `node scripts/context-scope-authority-chromium.mjs` ile çalıştırılır: bir önceki gerçek Chromium örneği sırasında gözlenen disable/re-enable, geç örneği reddeder (409), sonraki gözlem yeni baseline ve seçili buton geometrisiyle döner. Gerçek yerel Chromium giriş kontrolü `node scripts/context-event-continuity-chromium.mjs` ile çalışır (build edilmiş `dist` gerektirir); sistem Chromium'unda yalnız loopback fixture sayfasını açıp adapter ve `StructuralContextSession` üzerinden iki okuma yapar. Gerçek headless Godot V1/V2 entegrasyonları `node scripts/godot-state-smoke.mjs` ve `node scripts/godot-state-3d-smoke.mjs` ile denenir. Bunlar yerel sentetik fixture'lardır; gerçek kullanıcı tarayıcısı, Godot oyunu veya prod yetkisi kullanılmaz.

### Gerçek Chromium seçili değişim ve olay kanıtı

Build sonrasında yerel Chromium executable'ı açıkça belirterek
`UAP_CONTEXT_WATCH_FIXTURE=1 CHROMIUM_EXECUTABLE_PATH=/path/to/chromium node scripts/context-watch-chromium.mjs`
çalıştırılabilir. Yalnızca izole test makinesinde sandbox devre dışı bırakılması zorunluysa
`UAP_ISOLATED_CHROMIUM=1` ayrıca açıkça verilebilir; varsayılan sandbox açık. Fixture yalnız yeni disposable headless profil ve
127.0.0.1 üzerindeki kendi iki butonlu sayfası kullanır. UAP observer read-only
kalır; yalnız test controller kendi fixture sayfasını değiştirir.

Bu test gerçek owner-only HTTP SDK watch ile seçili viewport ve eleman
geometrisi değişimi, disabled durumu, display:none sonrası gözlenmeyen
eleman, ilgisiz eleman değişiminin selected output'tan dışlanması, quiet
checkpoint ve aynı-origin yeni belge sınırında refresh/stop davranışını
kontrol eder. Ayrı bir fixture image yanıtı CDP gözlem bağlantısı açıkken
serbest bırakılır; bu sayede gerçek Page.loadEventFired bildiriminden
payload/ID çıkarmadan sample_only eventCount, gerçek typed HTTP context
client üzerinden doğrulanır. Bir başka fixture anında viewport değişirse
adapter karışık koordinat sonucu yerine 409 verir; HTTP API'de observation
failure 502 ve sonra yeni baseline (sequence 1, delta null) beklenir.

Tarayıcı sekmesi oda/OS penceresiyle aynı şey değildir. Headless fixture
ikinci sekmeye geçerken görünürlük/focus değişimi garanti edilmez.
Chromium adapter windowActive/windowVisible değerlerini bildiriyor veya
event'leri sürekli takip ediyor varsayılmaz. Bu değerlerin yokluğu
bilinmiyor anlamına gelir. Örnekler arası olaylar kaçabilir; zero count
olay yokluğu, page_loaded sayısı ise kullanıcı eyleminin başarılı olduğu
anlamına gelmez. No screenshot, external page or actual user's browser.

Sentetik byte/latency karşılaştırması `node scripts/context-event-continuity-benchmark.mjs` ile yapılır: 512 adet 1 KiB payload taşıyan fixture olayı, 256 girişlik SDK projection tavanından geçirilir. Süre yalnız bu yerel ölçüm çağrısıdır, üretim SLA'sı değildir.


### Seçili eleman değişiklikleri

`POST /api/environment/context/observe` gövdesindeki isteğe bağlı `deltaElementIds`, en çok 64 benzersiz eleman kimliği alır. Karşılaştırma, yalnız seçilen elemanları ve bu elemanların önceki veya güncel örnekte bağlı olduğu yerel çerçeveleri `delta.changes` alanına alır. Filtre çıktı sınırından önce uygulanır. Boş dizi, değişiklik listesini boş döndürür. Alan gönderilmediğinde mevcut genel delta davranışı geçerlidir.

Seçim, her istek için yeniden yapılır. Karşılaştırma aynı yetkili oturumun son örneğini kullanır. İlk örnek ve reset sonrası ilk örnekte `delta` null olur. Kapsama, sınır değişiklikleri, pencere durumu ve olay özeti örnek kapsamındadır. Sayısal geometri için ayrıca `geometryElementIds` kullanılabilir. SDK'da aynı seçim `StructuralContextSession.accept` çağrısının dördüncü veya `compareStructuralObservations` çağrısının üçüncü parametresidir.


### Olay penceresi boşluğu

Ardışık iki örneğin yakalama zamanları arasında 120 saniyeden fazla varsa
`eventSummary.gap` alanı `lookback_exceeded` olur. Örnekleme sırası kesintisiz
ilerlese bile önceki örnekten bu yana geçen sürenin tamamı olay sayımına giremez.
İlk örnekte veya tam 120 saniye arayla alınan örneklerde alan gönderilmez.
`truncated` ayrıca giriş veya çıktı sınırını bildirir. Boşluk işareti
olmadığında da `coverage` yalnız örnek düzeyi bilgisi verir. Event ID, olay zamanı
ve ham payload yanıta eklenmez. Bir olay, beklenen kullanıcı eyleminin başarı kanıtı değildir.


### Teşhis kanıtının kapsamı

`geometry_unavailable` bulgusu, `geometryIssue` alanında eksik yerel
dikdörtgen, geçersiz koordinat, eşleşmeyen çerçeve, desteklenmeyen çerçeve,
dünya geometrisi veya koordinat taşması arasında ayrım yapar.
`inside_frame`, `partly_outside_frame` ve `outside_frame` yerel birimlerle
hesaplanır. Fiziksel ekran ölçeği tek tarafa uygulanmaz. Pencere görünürlük
bildirimi, yerel dikdörtgenin çerçeveye göre konumundan bağımsız bir bulgudur.

Oturum teşhisinde `continuity`, belge veya dünya sınırını ya da önceki
örnekte görülen elemanın mevcut örnekte gözlenmediğini bildirir.
`no_longer_observed` silinme kanıtı sayılmaz. Belge ve dünya kimliklerinin
ham değerleri teşhise eklenmez.

Yerel konum doğrulamasında yerel sınır kutusu yeniden boyutlanırsa sonuç
`local_bounds_changed` olur. Aynı ölçekte ve aynı çerçevede karşılaştırma
yapılır ve dünya geometrisi yerel hareket kanıtına dahil edilmez.


### TypeScript istemcisi

Node.js istemcisi, `src/environment/context-client.ts` modülünden
`createStructuralContextClient` ile oluşturulur. Derlenmiş kullanımda
karşılık gelen `dist/environment/context-client.js` dosyasını içe aktarın.
Loopback hedefi ve sahibi yetkilendiren kimlik bilgisi çağıran tarafından
açıkça sağlanır. `localhost` doğrudan IPv4 loopback'e bağlanır. IPv6 için
`http://[::1]:3000` kullanılır. İstemci yönlendirmeleri takip etmez ve
gizli anahtarı hata ayrıntısı olarak döndürmez.

```ts
import { createStructuralContextClient } from "./dist/environment/context-client.js";

const token = process.env.UAP_CONTEXT_OWNER_TOKEN;
if (!token) throw new Error("Owner token is required.");

const client = createStructuralContextClient({
  origin: "http://127.0.0.1:3000",
  auth: { kind: "bearer", token },
  timeoutMs: 10_000,
});
const scope = { adapterId: "chromium-cdp-browser", environmentId: approvedTargetId };
const controller = new AbortController();
const update = await client.observe({
  ...scope,
  diagnoseElementIds: [selectedElementId],
  geometryElementIds: [selectedElementId],
  deltaElementIds: [selectedElementId],
}, { signal: controller.signal });

const geometry = update.geometry?.[0];
if (geometry?.local2D) useDeclaredFrame(geometry.local2D);
if (geometry?.world3D) useWorldAabb(geometry.world3D);

await client.reset(scope);
```

Örnekteki kimlikler ve geometri işleyicileri çağırana aittir. Geliştirme
sunucusunun açık dev-auth modu için alternatif kimlik
`{ kind: "development", actorId: ownerId }` biçimindedir. Bozuk, kapsam
dışı ve fazla büyük yanıtlar `StructuralContextClientError` ile ayrılır.
HTTP hatasında yalnız güvenli hata kodu ve sayısal HTTP durumu taşınır.
Yanıt boyutunun varsayılan sınırı 2 MiB, ayarlanabilir üst sınırı 4 MiB'dir.
İstemci ayrıca aynı örnekte çelişen veya tekrarlanan değişiklikleri,
belge/dünya sınırından taşan eleman değişikliklerini ve 256 olay sınırını
aşan özeti reddeder. Delta kimlikleri, zaman aralığı, ilk örnek sırası ve
olay geçmişi boşluğu birbirini doğrulamalıdır. Bunlar yanıt tutarlılığı
kontrolleridir; kaynağın gerçek bir dış olayı gözlemlediğinin bağımsız
kanıtı veya eksiksiz geçmiş garantisi değildir.

### Adaptör keşfi (SDK, salt okunur)

Aynı istemcinin `discoverAdapters()` çağrısı mevcut sahip-yetkili
`GET /api/adapters` rotasının sınırlanmış, tipli görünümünü verir.
Örneğin:

```ts
const adapters = await client.discoverAdapters({ signal: controller.signal });
for (const { descriptor, reportedHealth, availability } of adapters) {
  console.log(descriptor.adapterId, descriptor.capabilities, reportedHealth, availability);
}
```

Yalnız yerel registry'de kayıtlı ve SDK tarafından açıkça izin verilen
Chromium ile Touchpoint adaptörleri listelenir. Bunların sabit görünen
adları, doğrulanmış sürümü, izin listesiyle kesişen yapısal yetenekleri
ve koordinat uzayları gösterilir. Bilinmeyen adaptörler gösterilmez;
ham descriptor metadata, sağlık mesajı, hedef kimliği, URL, kimlik bilgisi
ve eylem yeteneği döndürülmez. Yeni adaptörlerin SDK keşfine eklenmesi
açık kod ve izin listesi incelemesi gerektirir.

`registered: true` yalnız kayıt anlamına gelir.
`reportedHealth.status` (`unknown`, `healthy`, `unhealthy`) ve
`checkedAt`, registry'ye bildirilmiş son durumdur; canlı bir bağlantı
veya erişim garantisi değildir. `availability: "not_probed"` her zaman
korunur. Keşif tarayıcı, masaüstü, ağ veya ekran taramaz; gözlem
başlatmaz, erişim izni vermez, hedef seçmez ve sağlık kaydı yazmaz.
Gerçek hedef gözlemi yalnız ayrı ve açık kapsamlı `observe()` çağrısıyla
gerçekleşebilir. Buradaki filtreleme SDK sonucuna uygulanır; mevcut
sahip-yetkili ham registry HTTP rotası değişmemiştir.

### Seçili hedefleri süre ve örnek bütçesiyle izleme

TypeScript istemcisindeki `watch()`, mevcut owner-only loopback
`observe` rotasını istek üzerine örnekler. İlk `next()` çağrısına
kadar ağ isteği veya süre sayacı başlamaz. Bir çağrı beklerken ikinci
`next()` reddedilir. Tüketici ilerlemediğinde yeni istek başlatılmaz.
İzleyici aynı kapsamdaki sunucu snapshot/TTL sınırına uyar.

```ts
const watch = client.watch(
  { adapterId: "chromium-cdp-browser", environmentId: approvedTargetId },
  {
    elementIds: [selectedElementId],
    includeGeometry: true,
    maxSamples: 12,
    maxDurationMs: 20_000,
    minIntervalMs: 500,
    maxIntervalMs: 2_000,
    signal: controller.signal,
  },
);
for await (const item of watch) {
  consumeStructuralEvidence(item);
  if (item.kind === "refresh") break;
}
```

En çok 16 hedef, 128 örnek ve 300 saniye seçilebilir. Hedef listesi
teşhis ve deltaya uygulanır; geometri ayrıca açılır. İstek aralığı en az
250 ms, en fazla 10 saniyedir. Varsayılan aralık 500 ms'den başlar ve boş
değişikliklerde en çok 4 saniyeye kadar ikiye katlanır. Anlamlı bir
yanıt aralığı başlangıç değerine döndürür. Bütçe, bastırılan örnekleri de
sayar. Gövde boyutu sınırı mevcut istemcinin sınırıdır.

- `initial` ilk örneğin seçili kanıtını verir. Sunucunun daha önceki
  oturumuna ait olabilecek delta başlangıç çıktısına eklenmez.
- `update` seçili durum, delta, olay veya kapsam değişikliğini neden
  koduyla verir. Olay özeti yalnız örnek düzeyindedir. Yeni olay penceresi
  boşluğu açıkça işaretlenir. Açık olay sürekliliği uyarısı, olay sayısı
  bastırılmış ve seçili yapı değişmemiş olsa da
  `event_continuity_unreliable` ile hemen verilir; uyarı durumunun değişimi
  `event_continuity_changed` olarak iletilir. Bu örneğin uyarısız olması
  önceki olay geçmişinin tamamlandığını kanıtlamaz.
- `checkpoint` dört ardışık sessiz örnekte veya örnek sayısı tükenirken
  yalnız son gözlem referansı, zaman, sıra ve kapsamı verir. Aradaki
  örnek sayısı `coalescedSamples` olarak taşınır. Eşdeğer görünen örnekler,
  gerçek dünyanın arada değişmediğini kanıtlamaz.
- `refresh` belge/dünya sınırını, sunucu tabanının kaybını veya sıralama
  kopukluğunu bildirir ve izleyiciyi sonlandırır. Örneğin aynı kapsamda
  başka bir manuel gözlem araya girerse onun deltasından sonuç çıkarılmaz.
  Bu çıktıda yalnız referans ve neden bulunur. Çağıran gerekirse hedefi
  yeniden seçip açıkça yeni bir izleyici başlatır.

İzin ve taşıma hataları izleyiciyi kapatır ve istemci hatası olarak
iletilir. İptal, `return()` veya süre sonu beklemeyi ve devam eden istemci
isteğini kapatır. Sessiz örnekler bu durumda sonradan teslim edilmez.
İzleyici kendiliğinden yeniden başlamaz. OS push aboneliği açmaz ve
Context reset, ekran görüntüsü veya eylem çağrısı yapmaz.


İlk watch çıktısında paylaşılan önceki delta kapsamı referans kabul edilmez;
watch coverage unknown başlar. Süre sınırı, önceden başarıyla ve yetkili
olarak alınmış sessiz örnekleri coalescing sırasında keserse son kabul
edilmiş gözlemin kısa checkpoint'i bir kez döner. Açık çağıran iptali,
iterator return, izin veya taşıma hatasında sonra veri döndürülmez.

### Normal arayüzden açık yerel hedef seçimi (30 Aralık)

Ana Ekran → **Ortam Algısı** veya alt oda yönetiminde **Ortamı incele**
düğmesi yerel, salt okunur gözlem penceresini açar. Önce Chromium tarayıcı
veya (etkinse) Touchpoint masaüstünü seçin. **Yerel hedefleri listele**
düğmesi mevcut owner-only listeleme rotasını çağırır. Hedef otomatik
seçilmez: kullanıcı listeden bir sekme/pencereyi açıkça seçer.
Tarayıcı yalnız sayfa kökeni ve kısa opak kimlik gösterir, URL yolu/sorgusu,
sekme başlığı veya etiket göstermez. Masaüstü yalnız pencere kimliği gösterir.

**Tek gözlem al** önce aynı hedefi yeniden listeden kontrol eder; hedef
kaybolmuş veya tarayıcı kökeni değişmişse POST gönderilmez, yeniden seçim
gerekir. Listeleme ile gözlem arasında sayfa yine değişebilir; gerçek
adaptörün belge/geometri sınırları ayrıca geçerlidir. İlk örnek karşılaştırma
tabanıdır, sonraki örnekler Türkçe açıklanan farkları verir. İsteğe bağlı
opak eleman kimlikleriyle tanı ve seçili fark kapsamı kullanılabilir.
**Karşılaştırma tabanını sıfırla** sonraki örneği yeni taban yapar.
Pencere kapanınca yerel seçim/sonuç temizlenir; in-flight yanıt yeni pencereye
yazılmaz. Sunucu tabanı kendi TTL veya açık sıfırlama sınırına tabidir.
Yetki, kayıp hedef veya adaptör hatasında güvenli yerel açıklama gösterilir;
otomatik gözlem, otomatik tekrar, AI/oda/P2P paylaşımı ve eylem yürütme yoktur.

Gerçek yerel Chromium ve ayrı disposable CDP hedefiyle
`scripts/dashboard-context-target-smoke.mjs` kontrolü yapılabilir:
`UAP_RTC_LOOPBACK=1 PLAYWRIGHT_MODULE=/absolute/path/playwright/index.mjs CHROMIUM_EXECUTABLE_PATH=/absolute/path/chromium node scripts/dashboard-context-target-smoke.mjs`.
`UAP_CONTEXT_TARGET_OUTPUT` mutlak dizine sentetik fixture ekran görüntüsü
alır. Gerçek kullanıcı tarayıcısı, fiziksel Windows, etkin native Touchpoint
veya dış ağ bu testte kullanılmaz. İlk kullanım için ayrı loopback CDP profil
kurulumu [BROWSER_OBSERVATION_SETUP.md](BROWSER_OBSERVATION_SETUP.md) belgesinde.

### SDK ile açık yerel hedef listeleme

`client.listLocalTargets("chromium-cdp-browser")` veya
`client.listLocalTargets("touchpoint-native-desktop")` yalnız çağıranın
açık isteğiyle, mevcut owner-only loopback hedef rotasını çağırır.
Tarayıcı sonucu opak ortam kimliği ve canonical HTTP(S) kökeni, masaüstü
sonucu yalnız opak pencere kimliği taşır. Köken hassas olabilir; kayıt veya
otomatik AI/oda paylaşımı yapılmaz. İstemci kökene bağlanmaz, hedefi
kendiliğinden seçmez ve gözlem başlatmaz. Kullanıcı seçtikten sonra
`observe({ adapterId, environmentId })` ayrı çağrıdır; listeleme anı ile
gözlem arasında hedef değişebilir. Liste bir erişim izni veya sürekli
canlılık kanıtı değildir. Oyun/host SDK kaynakları bu rotalara eklenmez.

### İlk örnekten açık eleman kimliği seçimi

İlk bağlam örneği normalde yalnız gözlem referansı ve seçilmiş tanıları
taşır; fark tabanı henüz yoktur. SDK'ya daha önce verilmiş eleman kimlikleri
yoksa tek bir açık gözlem içinde **`elementCatalogLimit` (1–256)** verin:

```ts
// Kullanıcı tarafından ayrı açıkça seçilen ortam; otomatik hedef seçimi yok.
const scope = { adapterId: selected.adapterId, environmentId: selected.environmentId };
const sample = await client.observe({
  ...scope,
  elementCatalogLimit: 128,
  // Bilinmeyen bütün elemanların geometrisini toplama ihtiyacını azaltır.
  deltaElementIds: [],
});
console.log(sample.elementCatalog);
const candidates = sample.elementCatalog!.entries.filter(row => row.role === "button");
// Bu seçim, rol/ID'nin eylem yetkisi veya gerçek tıklanabilirlik kanıtı olduğu anlamına gelmez.
// Kullanıcı ya da yetkili AI, adayları kapsam dahilinde ayrıca inceleyebilir.
const chosenIds = candidates.slice(0, 16).map(row => row.elementId);
if (chosenIds.length) {
  const selectedGeometry = await client.observe({
    ...scope, geometryElementIds: chosenIds, diagnoseElementIds: chosenIds,
    deltaElementIds: chosenIds,
  });
}
```

Katalog yalnız o anda zaten gözlenen opak eleman kimliklerini, sabit sınırlı
rol sözlüğünü (`button`, `textbox`, `player` vb.; bilinmeyen `other`) ve
adaptörün açıkça bildirdiği `visible`/`enabled` değerlerini (`null` =
bilinmiyor) verir. Etiket, metin, başlık, CSS seçici, URL, ham rol, sayısal
geometri ve keyfi metadata verilmez. `adapterId`, `environmentId` ve
`observation` aynı örneğin kanıt kapsamını bağlar. Gözlemin sınırlandırılması
ve kimliklerin hassas bağlam bilgisi olabileceği hâlâ geçerlidir.

`observedCount` sadece adaptörün döndürdüğü bounded örnekteki sayıdır;
`outputTruncated` istenen katalog sınırından dolayı satır atlanmasını ve
`coverage` adaptörün ayrı kapsama beyanını ifade eder. Sıra opak kimliğin
kod-birimi sırasıdır; yerleşim/önem sırası değildir. Katalog yokluğu,
boş liste veya bir ID'nin bulunmaması ortamda eleman olmadığı/silindiği
anlamına gelmez. Sayfa/belge/dünya değiştiğinde önceki kimliği yeniden
kullanmak yerine yeni açık katalog örneği isteyin.

Bu seçenek yeni bir rota açmaz: mevcut owner-only gözlem çağrısına,
aynı yetkiyi yeniden doğrulayan ve aynı örnekten elde edilen bir projeksiyon
ekler. Reset, listeleme ve watch otomatik katalog istemez; seçenek verilmezse
yanıt önceki gibi kalır. SDK beklenmeyen katalog, başka kapsam, yanlış
referans, çoğaltılmış/sırasız satır, çelişkili aynı örnek bulgusu ve hassas
bearer/fingerprint içeren çıktıyı reddeder. Katalogdan otomatik eylem, görüntü
yakalama, AI planlayıcısı veya başka kullanıcıya/sunucuya aktarım yoktur.

## Hedef düzeyinde durum ve element olmadan izleme

Seçili yerel Chromium veya Touchpoint hedefinin mevcut boyutunu/aktiflik
durumunu görmek için artık her zaman bir element kimliği gerekmiyor.
`includeTargetState: true` aynı yetkili gözlemden sınırlı hedef
projeksiyonu ister; ek gözlem başlatmaz. Alan isteğe bağlıdır ve
varsayılan davranış değişmez.

```ts
const sample = await client.observe({
  adapterId: "chromium-cdp-browser",
  environmentId: selectedTabId,
  includeTargetState: true,
  deltaElementIds: [], // target-only; element geometri kutuları istenmez
});
console.log(sample.targetState);
```

- Chromium: `browser_visual_viewport`, CSS pixel genişlik/yükseklik,
  visual viewport scale ve viewport frame kimliği. Layout viewport
  fallback, ölçüsü/ölçeği bilinmeyen veya yetersiz kanıt içeren durum
  `null` döner. Fiziksel pencere/ekran ölçüsü, DPI veya zoom nedeni
  olarak sunulmaz.
- Touchpoint: `desktop_window`, backend tarafından raporlanan pencere
  genişliği/yüksekliği, ekran ofseti ve açık aktif/görünür bayrakları.
  Yerel backend koordinatları fiziksel DPI doğrulaması değildir.
  Gizli pencere zaten gözlem erişiminde reddedilir; gözlenmemiş
  görünürlük için false varsayılmaz. Bu örnek aynı gözlem için rapordur;
  farklı native lifetime/window handle'larının aynı hedef olduğunu
  doğrulamaz.
- Bilinmeyen veya desteklenmeyen hedef durumunda `targetState: null`;
  opt-in yoksa alan hiç dönmez. Referans/scope/koordinat birimleri ve
  sınırları doğrulanır. Ham URL/origin, başlık, etiket, form değeri,
  screenshot veya raw metadata döndürülmez.
- `deltaElementIds: []` kullanmak eski davranış gibi geniş frame/element
  delta listesini de kapatır. Target-state değerini güncel örneğin
  `targetState` alanından okuyun; yalnız yeni observation referansı
  oluştu diye gerçek bir değişim varsaymayın.

Bir boş tarayıcı sayfası veya element seçiminden bağımsız pencere için:

```ts
const watch = client.watch({
  adapterId: "chromium-cdp-browser",
  environmentId: selectedTabId,
}, {
  elementIds: [], // yalnız includeTargetState:true iken geçerli
  includeTargetState: true,
  maxSamples: 16,
  maxDurationMs: 30_000,
});
for await (const event of watch) {
  if (event.kind === "initial" || event.kind === "update") {
    console.log(event.context.targetState);
  }
}
```

Yalnız tüketici sonraki örneği istediğinde mevcut yetkili ve sınırlı
watch mekanizması çalışır; izin değişiklikleri ve deadline kontrolleri
değişmez. Hedef projeksiyonu değerleri değişirse
`target_state_changed` bildirilir. Gerçek değişiklik olmadan yeni
observation ID oluşması hedef değişimi sayılmaz. Bilinen durumun
`null` olması da bir durum değişimidir. Reload/başka belge ve baseline
kopukluğunda mevcut refresh davranışı korunur; aynı native identity'nin
ömür boyu geçerli olduğu iddia edilmez.

Gerçek Chromium, owner-only loopback HTTP SDK ve sentetik boş sayfa
fixture'ı:

```sh
npm run build
UAP_TARGET_WATCH_FIXTURE=1 CHROMIUM_EXECUTABLE_PATH=/trusted/path/chromium \
  node scripts/context-target-watch-chromium.mjs
```

Disposable test browser'da emulated CSS viewport 800×600→900×700,
element olmadan size update, unauthorized ret sıfır çağrı, demand yokken
sıfır ek çağrı, quiet checkpoint ve reload refresh doğrulanır. Bu
fiziksel pencere veya harici kullanıcı hesabı testi değildir. Yalnız
ayrı atılabilir test bilgisayarında açık `UAP_ISOLATED_CHROMIUM=1`
opt-in ile sandbox dışı çalıştırma yapılabilir.

Yerel dashboard'da **Ortam Algısı** veya oda yönetiminde **Ortamı incele**
penceresini açın, yerel hedefi açıkça seçin, **Yalnız hedef boyutu ve
pencere durumu** seçeneğini işaretleyin ve **Tek gözlem al** düğmesine basın.
Bu modda öğe kataloğu ve öğe tanısı gönderilmez. Seçenek değiştirmek veya
hedef seçmek kendi başına hiçbir gözlem başlatmaz. Bilinmeyen durum aynı
örnekte doğrulanamadı olarak gösterilir; fiziki ekran bilgisi iddia edilmez.

## Seçili checkbox/radio/switch durumunu güvenli okuma

Chromium erişilebilirlik ağacından keşfedilen opak bir öğe kimliğiyle
AI ajanı kendi kullanıcı görevi için mevcut işaretleme durumunu doğrudan
sorabilir. Önceden element katalog rol/kimlik gösteriyordu ama explicit
checked bilgisi Context SDK üzerinden görülmüyordu. Şimdi yalnız açıkça
seçilen (en çok 64 benzersiz) kimlik için, aynı yetkili gözlemde,
`controlStateElementIds` isteğe bağlı alanı kullanılır:

```ts
const catalog = await client.observe({
  adapterId: "chromium-cdp-browser",
  environmentId: selectedTabId,
  elementCatalogLimit: 128,
  deltaElementIds: [],
});
const checkboxes = catalog.elementCatalog!.entries
  .filter(item => item.role === "checkbox").map(item => item.elementId);
const control = await client.observe({
  adapterId: "chromium-cdp-browser",
  environmentId: selectedTabId,
  controlStateElementIds: checkboxes.slice(0, 64),
  deltaElementIds: [], // durum için element geometri kutusu gerekmez
});
console.log(control.controlStates);
```

Sonuç, örneğin scope ve observation referansına bağlı, istenen sırada
`{elementId,presence,role,checked}` kayıtları taşır:

- `presence:` observed veya not_observed. Sonuncusu yok edildi anlamına
  gelmez; seçili sınırlandırılmış gözlemde görülmedi.
- `role:` checkbox, radio, switch veya null (diğer/unsupported roller
  için). Yalnız Chromium'dan normalleştirilmiş AX rolü.
- `checked:` explicit true, false, checkbox için "mixed" veya null.
  null bilgisi eksik, belirsiz, desteklenmeyen veya yeterli yapısal
  source/target/document/origin kanıtı olmayan demektir; false varsayılmaz.
  Radio/switch için "mixed" kabul edilmez.
- Sadece bu sonlu state; input value, label, metin, arbitrary attribute,
  URL, origin veya screenshot yok. Aynı gözlemdeki kaynak referansı
  bağımsız fiziksel doğrulama/eylemin neden olduğu değişim imzası değildir.
  SDK isteği işlem yapmaz, yeni izin vermez veya seçerek tıklamaz.

`controlStateElementIds` verilmezse alan yoktur. Açık boş liste için
boş, scope'a bağlı envelope dönmesi dışında mevcut Context protokolü
değişmez. Tekrarlı/geçersiz kimlik, yanlış scope/referans, rol-state
çelişkisi veya aynı örnek katalog/geometri/diagnosis/delta çelişkisi
reddedilir. Reset ucu bu alanı almaz. Desteklenmeyen diğer adaptörlerde
role/state null; native desktop durumları doğrulanmış Chromium AX
değerleri olarak sunulmaz.

Mevcut seçili-element demand-driven watch'a ayrı opt-in verilebilir:

```ts
const watch = client.watch({
  adapterId: "chromium-cdp-browser",
  environmentId: selectedTabId,
}, {
  elementIds: checkedIds,
  includeControlStates: true,
  maxSamples: 12,
  maxDurationMs: 20_000,
});
for await (const event of watch) {
  if (event.kind === "initial" || event.kind === "update") {
    console.log(event.context.controlStates);
  }
}
```

Boş element seçimiyle control izleme başlatılmaz. Var olan watch
seçiminin geometri/diagnosis davranışı korunur; bu opt-in ek observation
başlatmaz. Checked/presence/role projeksiyonu değişince
`control_state_changed` oluşur; yalnız yeni observation referansı
farklıysa quiet checkpoint korunur. Uygulama kendi kararını verir.
Yerel trusted-host eylem kontrolü için ayrı `browser_checked` doğrulama
ve mevcut permission fence akışı kullanılabilir.

Gerçek Chromium fixture'ı yalnız kendi sentetik localhost sayfasında
gerçek sabit mouse input ile checkbox false→true ve gerçek AX
mixed/radio/switch okunmasını test eder; tıklama genel uygulama
eyleyicisi değildir:

```sh
npm run build
UAP_CONTROL_STATE_FIXTURE=1 CHROMIUM_EXECUTABLE_PATH=/trusted/path/chromium \
  node scripts/context-control-states-chromium.mjs
```

Sandbox dışı seçenek yalnız atılabilir test bilgisayarında explicit
`UAP_ISOLATED_CHROMIUM=1` ile. Gerçek harici kullanıcı hesabı veya
fiziksel Windows masaüstü testi değildir.

Dashboard'da yapısal öğe kataloğundan onay kutusu, tekli seçim veya anahtarı
seçip **Tanıya ekle** düğmesine basabilirsiniz. İsteğe bağlı eleman tanısında
**Seçili kontrollerin işaret durumunu da göster** seçeneğini açıp açıkça yeni
gözlem isteyin. Durum işaretli, işaretsiz, kısmi, bilinmiyor veya gözlenmedi
olarak gösterilir; form değeri, etiket ve canlı hesap bilgisi gösterilmez.
Bu yapı otomatik tıklama ya da sürekli izleme başlatmaz.

## Oyun state'i (yalnız explicit yerel host SDK)

Configured game adapter için `projectStructuralGameState(observation)`
veya `StructuralContextSession.accept(..., {includeGameState:true})` final
host-options argümanı erişilebilir (bkz. [GAME_STATE_SDK_TR.md](GAME_STATE_SDK_TR.md)).
Bu, mevcut browser/desktop Context HTTP body/target-state protokolüne
oyun adaptörü eklemez. Yerel host, önceden yetkilendirilmiş read-only oyun
gözlemini kendisi toplar; HTTP istemcisi host-only `gameState` alanını
reddeder. Herhangi bir oyun yolu, network adresi, game action ya da
başka kullanıcı cihazına erişim bu işlevle açılmaz.
