# Host uygulama yapısal SDK’sı

`HostApplicationAdapter`, oyun motoru gerektirmeyen izinli uygulama
gözlemleri içindir. Host mevcut uygulama API’sinden sade, yapılandırılmış bir
örnek oluşturur ve açıkça kayıt eder. Örnek başına tek uygulama-yerel
koordinat çerçevesi, en çok 512 eleman ve 128 olay desteklenir.

```ts
import { HostApplicationAdapter } from "../src/adapters/host-application.js";
import { CoordinateUnit } from "../src/environment/coordinates.js";
import { AdapterRegistry } from "../src/environment/registry.js";
import { StructuralContextSession } from "../src/environment/context.js";

const scope = { adapterId: "inventory-structure", environmentId: "shared-inventory" };
const viewId = "inventory-view-1"; // Host tarafından üretilen opak görünüm kimliği.
const adapter = new HostApplicationAdapter({
  ...scope,
  authorize: (actor, environmentId) =>
    environmentId === scope.environmentId && ownerCanReadSharedInventory(actor),
  readState: () => ({
    schemaVersion: 1,
    environmentId: scope.environmentId,
    instanceId: viewId,
    revision: inventoryRevision(),
    capturedAt: new Date().toISOString(),
    frame: { width: 800, height: 400, unit: CoordinateUnit.DIP },
    elements: [{ id: "inventory-refresh", role: "button",
      visible: true, enabled: null, bounds: { x: 20, y: 10, width: 60, height: 25 } }],
    eventCoverage: "sample_only",
    events: [],
  }),
});

const registry = new AdapterRegistry();
registry.register(adapter);
const session = new StructuralContextSession(scope);
const reader = registry.getAdapter(scope.adapterId);
// authenticatedOwner mevcut uygulamanın doğrulanmış aktör kimliğidir.
const first = await reader.observe({ environmentId: scope.environmentId, requestedBy: authenticatedOwner });
const selected = first.elements[0].elementId;
session.accept(first, [selected], [selected], [selected]);
const next = await reader.observe({ environmentId: scope.environmentId, requestedBy: authenticatedOwner });
const update = session.accept(next, [selected], [selected], [selected]);
```

`ownerCanReadSharedInventory` ve `inventoryRevision` host uygulamasının
işlevleridir. Kayıt, kendi başına izin vermez. Host yetki politikası verilmezse
gözlem reddedilir. Okuma tamamlandıktan sonra izin yeniden kontrol edilir.
Host, session’ı doğrulanmış aktör ve uygulama kapsamına bağlar ve izin
kaldırıldığında session’ı resetler. Sunucu route’u veya keşif mekanizması
kurulmaz. Adaptör host’un verdiği reader dışında ağ ya da komut çağrısı yapmaz.

Örnek yaşı en çok beş saniyedir. Görünüm değiştirilirse yeni bir
`instanceId` kullanılır. Aynı görünüm içindeki yapısal değişiklik
`revision` değerini ilerletir. Eski görünümler tekrar kabul edilmez.
Görünüm ve kaynak eleman referansları adaptör ömrüne bağlı opak değerler
olarak üretilir. Yeni bir adaptör oluşturulduğunda referanslar değişir.

Bilinmeyen görünürlük veya etkinlik `null` kalır. Çerçeve yoksa yerel sınır
kutusu verilmez. Uygulama koordinatlarına fiziksel ekran ofseti atanmaz.
`elementsTruncated` verilmezse eleman kapsaması bilinmez.
`events: []` ve `eventCoverage: "sample_only"` birlikte verildiğinde
boş ama örneklenmiş bir olay listesi ifade eder. Olay kimliği yeniden
kullanılmaz ve zaman, örnekten sonraya tarihlenmez. Olay kapsamı yalnız
örneğe aittir. Desteklenen olaylar `application_state_changed`,
`document_updated` ve `accessibility_updated` türleridir.

Kaynak label, başlık, alan değeri ve serbest metadata yanıta aktarılmaz.
Olaylar yalnız tür, zaman ve opak kimlikle taşınır; Context SDK olay
türlerini sayıya indirger. API kanıtı host’un yapısal bildirimidir.

## Yerel HTTP quickstart

Şu komut gerçek loopback HTTP sunucusunu ephemeral bir portta başlatır,
istemciyle mevcut Context rotalarını çağırır ve her test sonunda kapatır.

```sh
node --import tsx --test src/tests/host-application-loopback.test.ts
```

`src/environment/examples/host-application-loopback.ts` içindeki
`startHostApplicationLoopbackFixture()`, açıkça kayıt edilmiş adaptör,
mevcut `registerStructuralContextRoutes` ve Node TypeScript istemcisini
birleştirir. Fixture, her çalıştırmada kendi yerel Bearer kimliklerini
üretir. Test verileri sentetiktir ve ağ dinleyicisi `127.0.0.1` ile sınırlıdır.

```ts
const fixture = await startHostApplicationLoopbackFixture();
try {
  const id = await fixture.selectSharedElement();
  const update = await fixture.client.observe({
    ...fixture.scope,
    geometryElementIds: [id],
    diagnoseElementIds: [id],
    deltaElementIds: [id],
  });
  console.log(update.geometry?.[0]?.local2D?.bounds);
} finally {
  await fixture.close();
}
```

Üretim entegrasyonunda opak hedef kimliğini güvenilir host, mevcut izinli
uygulama akışı üzerinden seçip aktarır. Fixture bunu süreç içi bir çağrıyla
gösterir. Kimlik sahibi kontrolü HTTP katmanında, uygulama okuyucusu izni
host katmanında ve paylaşılacak nesnelerin seçimi adaptörün host paylaşım politikasıyla yapılır.
Hedef listesi yanıt kapsamını daraltır; paylaşım iznini host belirler.

Yetki kaldırıldığı zaman host yeni okumaları keser ve oturum tabanını
geçersiz kılar. HTTP örneğinde hesap sahibi, host kaynağı okunamazken bile
kendi Context oturumunu resetleyebilir. Hesap sahibi de yetkisini
kaybettiyse yaşam döngüsündeki reseti yetkili host yönetir. Görünüm
değiştiğinde önceki hedef referansları geçersizleşir ve host yeni hedefi
seçer. Süresi dolmuş örnek reddedilir; sonraki taze örnek yeni taban olur.


### Nesne bazında paylaşım

Birden çok nesne döndüren ortak reader için `canShareEntity` ve
`sharingRevision` birlikte verilmelidir. İlki doğrulanmış aktörü, ortamı ve
kaynak eleman kimliğini alır. Açık `true` dışındaki sonuçlar veya callback
hatası o elemanı gizler. Kaynak kimliği politika kontrolü için kullanılır.
Gizlenen elemanın rolü ve koordinatları okunmaz. Kapsam eksik işaretlenir.
Nesneye bağlanamayan örnek olayları da kısmi görünümde gizlenir.

```ts
const adapter = new HostApplicationAdapter({
  ...scope,
  readState: readInventoryStructure,
  authorize: canReadInventoryView,
  canShareEntity: (actor, environmentId, id) => grants.canRead(actor, environmentId, id),
  sharingRevision: (actor, environmentId) => grants.revision(actor, environmentId),
});
```

Host, etkili izinler her değiştiğinde ilgili aktörün monoton paylaşım
revizyonunu artırmalıdır. İznin kaldırılıp hemen geri verildiği durumlarda
da artış gerekir. Örnek okuma sırasında revizyon değişirse örnek reddedilir.
Yeni paylaşım revizyonu, eski opak hedefleri geçersiz kılar ve Context
oturumu görünüm sınırı bildirir. Aktörler ayrı hedef kimlikleri kullanır.
Kaynak revizyonu ile paylaşım revizyonu bağımsızdır. Gizlenen özellikler
yapısal parmak izine girmez. Adaptör ömründe en çok 64 aktörün sürüm bilgisi
tutulur.

Önceden kapsamlandırılmış mevcut reader’lar için iki callback isteğe
bağlıdır. Bu modda reader, paylaşım kapsamı dışında kalan hiçbir nesneyi
girdi olarak vermemelidir. Varsayılan gözlem yetkisi her iki modda da
reddir. Eksik politika çifti yapılandırma hatasıdır.
