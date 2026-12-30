# Yerel Blender 3B sahne farkındalığı (host SDK)

UAP yeni bir oyun durumu uydurmaz. Blender tasarım sahnesi, oyun tick'i,
pause durumu veya ekran koordinatı değildir. Bu nedenle `scene-state-3d`
ayrı ve yalnız yerel güvenilen host adaptörüdür; mevcut ortak
`WorldGeometry3D`, katalog, seçili geometri ve yapısal delta'yı kullanır.

## Açıkça izin verilen nesne bağlama

Blender'ın Python ana thread'inde, güvenilen hostun zaten seçtiği ve
yetkilendirdiği mesh referanslarını geçir:

```python
from uuid import uuid4
from export_scene import BlenderSceneExporter

instance_id = uuid4().hex
# approved_meshes: hostun açıkça yetkilendirdiği Blender Object referansları.
exporter = BlenderSceneExporter("my-local-scene", instance_id,
    [(uuid4().hex, obj) for obj in approved_meshes])
# Host yetkisini kontrol ettikten sonra, kendi açık isteğiyle:
sample = exporter.sample(approved_depsgraph)
```

`integrations/blender/export_scene.py` kendiliğinden sahne, seçim, dosya
veya pencere taramaz; Blender'da giriş, işlem veya operatör çalıştırmaz.
Sahne dosyası okumaz/açmaz. En çok 512 açıkça seçilmiş mesh, sabit opaque
UUID4 kimlikleri ve her başarılı örnekte artan sequence. Aynı exporter
fixed nesne bağını korur; yeni seçim için yeni rastgele instance ve
adapter kullanılır. Nesne silinmiş, boş veya geometrisi bilinmiyorsa
örnek reddedilir. Ad, materyal, yol, vertex listesi veya ekran görüntüsü
yoktur. Mesh vertex sayısı yalnız boş geometriyi reddetmek için kontrol
edilir; koordinatlar okunmaz. Hostun kendisi izinli depsgraph sağlamalıdır.

Blender mesh-local değerlendirilmiş bounding box'ının 8 köşesi
`matrix_world` ile dönüştürülür, sonra `(x,z,-y)` uygulanır.
Sağ-elli Y-up canonical frame'e dönüşür; uzunluk Blender birimidir,
metre veya piksel olarak iddia edilmez. Sonuç çevreleyen dünya AABB'si,
tam mesh hull, materyal, görünürlük, perspektif veya ekran projeksiyonu
değildir. Dönme/nonuniform scale'de iki köşe yeterli değildir.

## Yerel TypeScript host

Host, üreticinin belirtilen sample'ını güvenli kendi yerel mekanizmasıyla
(okuma yetkisi ve ulaşım sınırı host sorumluluğudur) sağlar. Yeni halka
açık HTTP/MCP listener veya otomatik Blender bağlantısı yoktur.

```ts
const adapter = new HostScene3DAdapter({
  environmentId: "my-local-scene", actorId: ownerId, instanceId,
  readState: readOneAuthorizedBoundedSceneSample,
  authorizationRevision(binding) {
    // null = denied. Her etkin yetki değişiminde artırılan revision.
    return existingLocalScenePolicy.currentGrantRevision(binding);
  },
});
const observation = await adapter.observe({
  environmentId: "my-local-scene", requestedBy: ownerId,
});
const context = new StructuralContextSession({
  adapterId: "scene-state-3d", environmentId: "my-local-scene",
});
const first = context.accept(observation, [], [], [], 32);
// Catalog'dan seçili opaque ID ile sonraki örnekte geometri:
const next = await adapter.observe({
  environmentId: "my-local-scene", requestedBy: ownerId,
});
const selected = context.accept(next, [selectedId], [selectedId], [selectedId], 32);
```

Yetki sabit actor/env/instance'e bağlanır ve async okuma öncesinde,
sonrasında ve teslimden önce karşılaştırılır; revoke/regrant revision
değişimini gizleyemez. Aynı anda bir okuma; stale/future, replay,
yanlış scope, özel alanlar, geçersiz AABB veya duplicate ID reddedilir.
Kaynak birimini `observation.metadata.sourceSceneUnit` veya adaptör
descriptor'ündeki `sourceUnit` belirtir; ortak geometri `unit:"world"`
Blender birimlerini taşır. Katalog kapsamı bounded/unknown,
yalnız izinli meshler; tüm sahnenin eksiksiz listesi iddiası yoktur.
Game state/pause/tick yoktur. Üretici sequence'i fizik tick değildir.
Oyun action verification ve HTTP allowlist genişletilmez.

## Atılabilir gerçek Blender doğrulaması

```sh
npm run build
UAP_BLENDER_FIXTURE=1 BLENDER_EXECUTABLE_PATH=/trusted/blender \
  node scripts/blender-scene-smoke.mjs
```

`--background --factory-startup --disable-autoexec` ile yalnız
fixture oluşturulur, hiçbir user .blend dosyası açılmaz. 45° rotation,
nonuniform scale, translation, 8 köşeden AABB dönüşümü, iki taze
örnekten aynı scene/nesne delta, başka meshlerin hariç tutulması,
boş/duplicate mesh reddi ve yetkisiz actor/revoke sonrası okuma yokluğu
doğrulanır. Fiziksel Windows, Blender GUI, gerçek kullanıcı sahnesi
veya kullanıcı AI sağlayıcısı test edilmedi.
