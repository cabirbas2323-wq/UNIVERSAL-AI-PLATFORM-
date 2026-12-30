# 2B oyun ortamı: açık, yerel gözlem adaptörü (deneysel)

`GameStateAdapter` (`src/adapters/game-state.ts`) oyun geliştiricisinin kendi denetimindeki 2B uygulamada programatik dünya durumunu UAP gözlem modeline dönüştürmesi için SDK bileşenidir. Varsayılan HTTP sunucusuna kaydedilmez: host açıkça bir güvenilir yerel okuyucu ve izin kontrolü sağlamalıdır. Her oyuncu/izin kapsamı için ayrı adapter örneği oluşturun. Bu adaptör hiçbir uygulamaya/hesaba kendiliğinden bağlanmaz; oyuna komut göndermez, ekran yakalamaz ve başka oyuncunun bilgisayarına erişmez.

## Sözleşme

Host, `new GameStateAdapter({environmentId,readState,authorize})` yapar. `readState` çağrıldığında atomik olarak alınan yeni örneği döndürür; `authorize(actor,environmentId)` yalnız sahibin açık izninde true döndürür. İşlem öncesinde/sonrasında kontrol edilir. Örnek:

```json
{
  "schemaVersion": 1,
  "environmentId": "local-demo",
  "instanceId": "world-1",
  "tick": 42,
  "capturedAt": "2026-12-27T00:00:00.000Z",
  "width": 100,
  "height": 100,
  "paused": false,
  "truncated": false,
  "entities": [
    {"id":"player","role":"player","x":10,"y":20,"width":1,"height":1}
  ],
  "events": [
    {"id":"move-42","kind":"entity_moved","tick":42,"occurredAt":"2026-12-27T00:00:00.000Z"}
  ]
}
```

Tarih yalnız gösterim içindir; gerçek örnekte güncel UTC zamanı kullanılır. 512 nesne/128 olay sınırı, 5 saniye azami örnek/olay yaşı, 1 saniye gelecek toleransı. Id'ler sınırlı opak kimlik; nesne türleri player, npc, obstacle, object, zone; olay türleri entity_moved, game_paused, game_resumed, collision_reported. Olaylar host bildirimi; çarpışma varlığını adaptör kendisi kanıtlamaz. Ham oyuncu adı, nesne özellikleri, gizli alanlar ve olay payload'ı geçirilmez. Olay ve nesne kimlikleri dünya örneğine bağlı hash ile takma adlandırılır (tahmin edilebilir kimliklerde anonimlik garantisi değil). Dünya değiştiğinde nesne eşleşmesi durur. Geri tarih/tick, tekrar kullanılan dünya örneği ve aynı tick'te değişen durum reddedilir. Eski instance'lar sınırı dolarsa yeni izinli adaptör oluşturulur.

Konumlar dünya birimindedir, ekran pikseli değil; kamera projeksiyonu olmadığı için ekran koordinatına dönüşüm reddedilir. Görünürlük, tıklanabilirlik veya başarı varsayılmaz. Event bağlamı olay türlerini sayar; payload aktarmaz. Oyun durumu/paused alanı SDK gözleminden okunabilir. Bu V1 sözleşmesi 2B içindir. Z ekseni için aşağıdaki ayrı V2 sözleşmesi; gerçek Roblox/Minecraft/Unity, kamera projeksiyonu ve ağ bağlantısı kapsam dışıdır.

## Yerel doğrulama
```sh
npm run build
node scripts/game-state-smoke.mjs
```
Küçük bağımsız ızgara fixture'ı kendi hareket/çarpışma/duraklatma kuralını yürütür; UAP değişimi ve olayları okur. Bu gerçek harici oyun motoru testi değildir.

## Godot 4.x örnek entegrasyonu (gerçek motor fixture)

`integrations/godot/uap_state_publisher.gd` opt-in GDScript yardımcı sınıfıdır. Oyun geliştirici yalnız paylaşmak istediği Node2D referanslarını, opak kimliklerini, rollerini ve **yerel** Rect2 sınırını kaydeder. Sınıf sahneyi taramaz, hiçbir input/aksiyon çalıştırmaz ve ağ açmaz. Dört köşenin gerçek Godot `to_global` dönüşümünden dünya AABB'si hesaplanır; kamera/ekran projeksiyonu değildir. Ölü/geçersiz bir node atlanırsa kapsam eksik işaretlenir. Olaylar oyunun açıkça bildirdiği olaylardır; fixture çarpışma örneğinde gerçek CharacterBody2D.move_and_collide sonucunu kullanır.

Host ana thread'de güncel durumdan `publisher.encode_sample(get_tree().paused, reported_events)` üretir. Bu `UAP_GAME_V1 ` önekli tek JSON satırı, yerel güvenilir host transport'unun `parseGodotStateLine` + `GameStateAdapter` zincirine verilebilir. Okuyucu yerel ve izinli olmalı; bu örnekte dışa açık HTTP, uzağa mesaj veya otomatik başka oyun erişimi yok. Kullanıcıların kişisel oyunlarına otomatik bağlanmaz.

Örnek proje ayrı ve bağımsız (`integrations/godot/project.godot`). Yalnız kullanıcı tarafından kurulmuş güvenilir Godot 4.x binary:

```sh
npm run build
node scripts/godot-state-smoke.mjs
# Gerekirse: GODOT_EXECUTABLE=/mutlak/guvenilir/godot node scripts/godot-state-smoke.mjs
```

27 Aralık Linux Godot 4.8 ile tamamlanan gerçek motor testi yedi taze örneği Node SDK'ya aktarır: hareket, fizik çarpışması, döndürülmüş/ölçeklenmiş node AABB, pause/resume bilgisi, pause sırasında değişmeyen ölçülen konum ve silinmiş node için eksik kapsam. Bu küçük fixture motor entegrasyonunu doğrular; oynanabilir üretim oyunu, başka motorlar, gerçek Windows, kamera projeksiyonu, sürekli güvenli IPC veya AI eylem yürütme doğrulanmadı.


## Godot 4.x opt-in 3B dünya gözlemi (V2)

Godot geliştiricisi, kendi sahnesinde yalnız açıkça kayıt ettiği Node3D ve yerel AABB sınırlarını `integrations/godot/uap_state_publisher_3d.gd` ile dışa verebilir. Eklenti sekiz köşeyi gerçek Godot global transformu ile dönüştürür; ebeveyn transformu, dönüş ve ölçek dahil dünya-ekseni AABB hesaplar. Sadece kayıtlı referanslar okunur; ağ, input, otomatik tarama veya kamera yakalama yok. Silinmiş node kapsamın eksik olduğunu bildirir.

Host, `UAP_GAME_V2 ` önekli tek yerel JSON satırını `parseGodotStateLine(line,"3d")` ile parse eder ve `new GameStateAdapter({dimension:"3d",environmentId,readState,authorize})` kullanır. V1 varsayılanı değişmedi, V2'ye açık opt-in gerekir. Sözleşme:

```json
{"schemaVersion":2,"basis":"right_handed_y_up","environmentId":"local-demo","instanceId":"world-1","tick":42,"capturedAt":"2026-12-27T00:00:00.000Z","paused":false,"truncated":false,"entities":[{"id":"p1","role":"player","x":-2,"y":1,"z":8,"width":2,"height":3,"depth":4}],"events":[]}
```

Gerçek taze timestamp gerekir. `worldGeometry3D`: dünya frame kimliği, açık sağ-elli Y-yukarı eksen sözleşmesi, dünya birimi ve x/y/z/width/height/depth. Dünya AABB bir ekran dikdörtgeni değildir; `bounds` ve ekran frame'leri üretilmez. Kamera projeksiyonu, görünürlük, örtülme, hedeflenebilirlik, tıklama ve eylem başarısı çıkarılmaz. Z-ekseni değişimi bağlam farkında `worldGeometry3D` alan değişikliği olarak döner. Dünya değişimi eski kimliklerle karşılaştırılmaz. Etiket/oyuncu adı/ham engine özellikleri ve event payload aktarılmaz; 2B gibi izin öncesi/sonrası, freshness/tick, limitler ve instance sınırı geçerlidir.

```sh
npm run build
node scripts/godot-state-3d-smoke.mjs
```

Bağımsız örnek 27 Aralık 2026 Linux Godot 4.8 headless ile yedi gerçek örnekte ebeveyn/dönüş/ölçek kaynaklı AABB, sadece Z ekseninde hareket, gerçek physics collision, pause/resume ve silinmiş node kapsamı denetlendi. Platform yalnız programatik gözlem ve kanıt sağlar; görüntüyü yorumlama kullanıcının kendi AI'sına aittir. Bu örnek gerçek kullanıcı oyunu, başka motorlar, Windows, genel 3B ekran projeksiyonu veya input kontrolü değildir.

## Yerel host: mevcut pause/tick/dimension durumu

Yetkili kullanıcının AI'sı için, doğrudan host tarafından yapılandırılan
`GameStateAdapter` veya `createLocalGameStream` gözlemi artık aynı
snapshot'tan sınırlı hedef düzeyinde oyun durumuna dönüştürülebilir.
Bu helper engine discovery, yeni game reader, eylem, ağ veya uzaktaki
oyun erişimi açmaz; mevcut yerel host SDK'dan dışa aktarılır.

```ts
const observation = await configuredGameAdapter.observe({
  environmentId: configuredEnvironmentId,
  requestedBy: authorizedActor,
});
const state = projectStructuralGameState(observation);
```

Alternatif olarak aynı gözlemin var olan context çıktısında explicit
yerel host seçeneği:

```ts
const update = context.accept(
  observation, [], [], [], undefined, undefined, undefined,
  { includeGameState: true },
);
console.log(update.gameState);
```

Varsayılan context örneğinde `gameState` alanı yoktur; host opt-in varsa
desteklenmeyen veya belirsiz kanıt için explicit `null` döner.

- Aynı yetkili snapshot referansı, seçili ortam, adapter kimliği,
  opak world identity ve mevcut `game-sample:` digest referansı.
- Açık `paused` boolean, nonnegative safe integer `tick`, boyut
  `2d` veya `3d`, yalnız bu örnekte gözlenen entity adedi ve
  adapter'in truncation bayrağı. Eşit tick tekrar okuma olabilir;
  daha yeni durum veya eksiksiz event history garantisi değildir.
- 2D `world`: game_world, sağ X / aşağı Y basis, world unit, gerçek
  raporlanan width/height ve opak frame. Ekran ofseti, DPI veya piksel
  karşılığı uydurulmaz.
- 3D `world`: right-handed Y-up AABB basis, world unit, tek gözlenen
  world frame kimliği (örnekte entity yoksa null). 2D ekran dikdörtgeni,
  width/height veya camera projection uydurulmaz.
- Stream adapter kaynağı için açıkça raporlanan `sourceUnit`
  (world/block/node) korunur, doğrudan host reader kaynağı bilinmiyorsa
  null; bu fiziksel metre/piksel dönüştürmesi değildir. Raw producer
  frame/instance adları, entity adları ve event payload paylaşılmaz.
- Scope/dimension/tick/world-source revision ve kimliği, taze aynı
  observation API evidence reference, world frame ve AABB geometrisi
  tutarlı olmalıdır. Eksik/kötü metadata, contradictory/mixed geometry,
  bilinmeyen unit, duplicate entity/API evidence fail closed.
- Bu host tarafından doğrulanmış bounded API raporudur, bağımsız engine
  imzası veya fiziksel kullanıcı oyununun kanıtı değildir. Bu projeksiyon
  kendiliğinden gözlem, izin, oyun hareketi, ekran algısı veya AI
  planlama gerçekleştirmez.

Yerel Context HTTP route ve istemcisi hâlâ yalnız izin verilen Chromium/
Touchpoint adaptörlerini kapsar. Host oyun opt-in'i HTTP request alanına
eklenmedi; host `gameState` response'u HTTP istemcisinde kabul edilmez.
Bu sınır uygulamaya arbitrary game reader/network/path erişimi kazandırmaz.

Mevcut disposable Godot 2D/3D fixture'larındaki yedi gerçek engine state
örneği üzerinden tick, pause/resume, dimension, world units ve frame
scope'u da doğrulanır:

```sh
npm run build
GODOT_EXECUTABLE=/trusted/path/godot node scripts/godot-state-smoke.mjs
GODOT_EXECUTABLE=/trusted/path/godot node scripts/godot-state-3d-smoke.mjs
```

Bunlar geliştiricinin sahip olduğu yerel headless fixture'lardır; fiziksel
oyuncu cihazı veya gerçek harici oyun hesabı testi değildir.

### Oyun pause/resume eylem sonrası kanıtı (saf host SDK)

`verifyGamePauseState` kendisi oyunu durdurmaz veya başlatmaz. Kullanıcının
kendi AI/host'u, ayrı izin verilmiş bir pause/resume eylemi yaptıysa taze
iki yetkili game API snapshot'ı ve host'a ait eylem zaman penceresiyle
açık pause postcondition geçişini ölçebilir.

```ts
const result = verifyGamePauseState(before, after, true, {
  actionId: localActionId,
  startedAtMs,
  completedAtMs,
  verifiedAtMs,
});
// false: resume sonucu
```

- Aynı adapter/hedef/world identity/dimension, aynı world-basis/unit/
  varsa source-unit, 2D frame boyutları veya iki bilinen 3D frame aynı;
  geçişi kanıtlayan taze ve sıralı observation'lar, ayrı evidence ref ve
  ileri producer tick/revision gerekir. Empty 3D sample'da bilinmeyen
  frame uydurulmaz; world identity pause state için yeterli bağlamdır.
- **Producer tick/revision fizik motorunun simulation step sayısı değildir.**
  Mevcut Godot exporter her state sample'ında revision artırır; oyun
  pause olsa da yeni snapshot olabilir. Başka okuyucu aynı pause tick'ini
  tekrar raporlayabilir; farklı observation ID/timestamp tek başına yeni
  engine state geçişi ispatlamaz.
- Aynı tick + aynı explicit state ve aynı evidence zaten bekleneni
  karşılıyorsa `unverified/already_satisfied`; aynı tick ve beklenen
  karşılanmıyorsa veya state/ref çelişkiliyse `unverified/stale_or_unordered_observation`.
  İleri tick ile açık karşıt son state `failed/postcondition_not_met`;
  ileri tick ve açık before→expected after boolean değişimi
  `succeeded/transition_observed`. Başarılı/başarısız check yalnız
  hash evidenceRef döndürür. Eksik game state/evidence, scope/world
  değişikliği veya geçersiz/stale action window unverified.
- Pause/resume event sayımı tek başına başarı kanıtı değildir. Mevcut
  host API state üzerinden postcondition kontrolü, eylemin değişikliğe
  neden olduğunu bağımsız ispatlamaz. New executor, izin, HTTP route,
  oyun input'u veya screen mapping eklenmedi.

Mevcut disposable gerçek headless Godot 2D/3D fixture'ları kendi
SceneTree pause/resume değişimlerinin gerçek zaman pencerelerini
raporlar. Her iki boyutta da positive before/after postcondition
başarılı, ters beklenen durum failed. Bu kullanıcı oyunu/cihazı
üzerinde native kontrol testi değildir.

### Oyun dünya hedef koordinatına ulaşma doğrulaması

Mevcut `world_position_changed_2d` / `world_position_changed` minimum
hareket miktarını kontrol eder. Hareket etmiş olmak istenen koordinata
varmak değildir: yanlış yönde ilerleme veya hedefi aşma da mesafe
koşulunu sağlayabilir. Ayrı, saf trusted-host helper
`verifyGameWorldDestination` açık hedef koordinatını kontrol eder;
genel displacement doğrulaması değişmez.

```ts
const arrived = verifyGameWorldDestination(before, after, {
  dimension: "2d",
  elementId: selectedOpaqueGameElementId,
  anchor: "aabb_min",
  x: 14,
  y: 8,
  tolerance: 0.01,
}, hostOwnedActionWindow);
```

3D için `dimension: "3d"` ve açık `z` zorunludur. Dünya AABB anchor
seçimi zorunludur:
- `aabb_min`: raporlanan world-axis AABB'nin x/y(/z) minimum köşesi.
- `aabb_center`: min + her eksendeki extent / 2. Nesne pivotu,
  sprite'ın merkezi ya da kamera/screen koordinatı değildir.

Hedef koordinatları sonlu ±1e9 world-unit, tolerance açıkça seçilen
sonlu 0–1000 world-unit Öklid uzaklığıdır. 0 tam eşitliktir; beklenti
gizli bir epsilon veya per-axis dikdörtgen toleransı eklemez. Bu metre,
blok/ekran pikseli dönüşümü değildir. Kullanıcı/host anlamlı ve yeterince
dar toleransı kendi görevi için seçer.

- Aynı yetkili game-adapter environment/world identity/dimension, aynı
  world basis/unit/source unit ve coordinate frame, aynı opak entity ID
  ve rol; aynı AABB extents (resize/rotation'ın kutuyu değiştirmesi
  hareket kanıtı yapılmaz). Yeni world veya eksik/duplicate gözlem
  başarı sayılmaz.
- Aynı host eylem penceresini bracketing iki taze observation ve açık
  API evidence; artan producer tick/revision, ayrı sample evidence
  gerekir. Aynı tick/aynı evidence tekrar okuma başarı sayılmaz;
  hedef zaten sağlanmışsa unverified/already_satisfied.
- Başlangıçta tolerance dışında, sonda tolerance içindeyse succeeded.
  Son anchor tolerance dışında (wrong direction, overshoot veya
  hareket yok) ve yeni kanıt açıksa failed/postcondition_not_met.
  Başlangıç ve son zaten tolerance içindeyse unverified/already_satisfied.
  Belirsiz evidence/geometry/time/world/frame/identity unverified.
- Bu observable destination postcondition'dır; nakil yolu, neden,
  fiziksel engine komutu, screen analizi ya da eylemin gerçekten
  dispatch edildiğinin kanıtı değildir. Digest bağlanır, raw
  entity label/data verilmez. Yeni executor, game control, HTTP API
  veya izin genişletme yok.

Mevcut gerçek disposable Godot 2D/3D movement fixture'ında aynı
before/after hareket penceresi kullanılır: AABB min ve center gerçek
hedefler başarılı, ters yön ve hedefi aşan yanlış beklentiler başarısız;
önceki displacement verification da aynı şekilde geçer.

### Kendi AI'nızın mevcut local game context'i araç olarak okuması

`createLocalGameContextTool` explicit trusted-host function-tool
wrapper mevcut yetkili game adapter/actor/environment scope'u sabit
tutar, modelin yalnız bounded katalog limitini ve seçili game entity
opak ID'lerini belirtmesine izin verir. Aynı yetkili snapshot'tan
gameState + elementCatalog + seçili geometry + sample event summary;
önce/sonra/delivery authorization, no baseline/cache, fail closed.
Generic tool definition'ı kendi güvenilir local function-tool host'unuza
eşleyin; yeni MCP/HTTP listener yok ve sağlayıcı hesabını kendisi
çağırmaz. Runnable synthetic tutorial ve gerçek disposable Godot stream
kanıtı: [GAME_ENVIRONMENT_STREAM_TR.md](GAME_ENVIRONMENT_STREAM_TR.md).

### Godot 2D: ayrı, açık izinli viewport geometri okuyucusu

Godot V1/V2 oyun-dünyası sözleşmeleri kamera projeksiyonu eklemez ve değiştirilmemiştir.
Yeni **bağımsız host SDK** yalnızca Godot 2D seçilmiş düğümlerin gerçek kamera/canvas
dönüşümünü kullanarak **mantıksal viewport pikselleri** cinsinden geometrik AABB verir.
Tam ekranın fiziksel pikselleri, ekran ofseti, pencere konumu, örtülme, görünürlük,
tıklanabilirlik, oyun durumu veya dünya adaptöründeki ID ile eşleştirme değildir.
Ekran ofsetleri `null` ve görünürlük/etkinlik bilinmiyor olarak döner. Dikdörtgen
viewport dışında bile olabilir; bu yalnızca geometrik konumdur.

Kaynak entegrasyonunda `integrations/godot/uap_viewport_projection_2d.gd` yardımcı
sınıfını host tarafından kendi izniyle yükleyin. Bir kere sabit Viewport ile en çok 64
benzersiz, açıkça seçilmiş Node2D referansını, opak ID ve **yerel** Rect2 ile bağlayın.
Örn. `helper.bind(viewport,[{"id":"selected-a","node":selected_node,"rect":Rect2(1,2,10,4)}])`.
Ref'ler aynı viewport ve canvas içinde olmalı. Helper hiçbir sahne ağacını taramaz,
isim/yol görüntülemez, motoru veya kamerayı değiştirmez. Host kamera/canvas
güncellemelerinden sonra motor ana thread'inde `capture()` çağırır. Gerçek
`get_global_transform_with_canvas()` ile dört köşe dönüştürülüp en küçük/büyük X/Y
değerlerinden AABB oluşturulur. Bir referans silinmiş, taşınmış, farklı canvas'a
alınmış veya geometri geçersizse tüm örnek reddedilir (boş Dictionary).

UAP TypeScript host köprüsü açıkça oluşturur; otomatik ağ, oyun protokolü, MCP
aracı, adapter kaydı veya UI başlatılmaz. Köprü kendi güvenilir yerel engine bağını,
aynı sabit seçim ve instance ile korumalıdır. Örneğin:

```ts
import { GodotViewport2DReader, StructuralContextSession } from "universal-ai-platform/environment-sdk";

const binding = {actorId: "local-owner", environmentId: "my-viewport", instanceId: "viewport-epoch-1"};
const reader = new GodotViewport2DReader({
  ...binding, adapterId: "my-projection", selectedIds: ["selected-a"],
  permissionRevision: bound => /* host izin görevi: geçerli revizyon veya null */ currentRevision(bound),
  readSample: async request => {
    // Host tarafından uygulanan güvenilir yerel çağrı; bu örnek bir takip/ağ köprüsü kurmaz.
    const geometry = await readExplicitBoundGodotCapture();
    return {...geometry, schemaVersion: 1, request};
  },
});
const observation = await reader.readProjection({...binding, sequence: 1, permissionRevision: 7});
const context = new StructuralContextSession({adapterId: "my-projection", environmentId: binding.environmentId});
const ids = observation.elements.map(element => element.elementId);
const result = context.accept(observation, ids, ids);
```

`currentRevision` ve `readExplicitBoundGodotCapture` geliştirici tarafından
uygulanacak host işlevleridir; yukarıdaki kod tek başına Godot bağlantısı kurmaz.
Her geçerli okumaya yeni, artan sequence verilir; izin değişikliklerinde
revizyon monoton artmalıdır. Yanlış actor/environment/instance/permission veya
stale sequence host okumasından önce reddedilir. Okuma sırasında izin değişirse
veri çıkmaz, otomatik tekrar yoktur. Host politikası ve yerel çağrı güvenilir
olmalıdır; bu SDK kendi başına OS izolasyonu veya motor güvenlik sınırı değildir.
Örnek zaman damgası en fazla 5 saniye yaşlı olabilir. Aynı reader/izin revizyonunda
ID'ler kararlıdır; yeni izin revizyonu yeni opak ID kapsamı verir. Gerçek
viewport/canvas/seçim değişiminde yeni instance ve reader gerekir; host izin
iptalinde context'i resetlemeli ve tuttuğu eski verileri bırakmalıdır.

Merkez referansı istenirse aynı frame'in pozitif-sağ/pozitif-aşağı AABB merkezi
için `x + width/2 - viewportWidth/2`, `y + height/2 - viewportHeight/2`
hesaplanabilir. Olası içeri/dışarı taşma yalnızca bu frame'in geometrik sınırlarına
göredir, görünürlük veya ekran üzerindeki fiziksel konum değildir.

Gerçek motor testi (yalnızca kendi disposable sentetik fixture'ımız; Godot
4.8 headless Linux'ta doğrulandı):

```sh
npm run build
UAP_GODOT_VIEWPORT_FIXTURE=1 GODOT_EXECUTABLE=/absolute/path/to/godot node scripts/godot-viewport-2d-smoke.mjs
```

Test gerçek Camera2D hareketi/yakınlaştırması, döndürülmüş ve orantısız
ölçeklenmiş düğüm, viewport yeniden boyutlandırma, viewport dışındaki nesne,
yabancı viewport/canvas ve izin/sequence sınırlarını kontrol eder. Windows,
fiziksel ekran, gerçek kullanıcı oyunu ve Godot 3D kamera projeksiyonu bu
özelliğin doğrulama kapsamına girmez.

### Gerçek Godot 2D fixture: izinli eylem sonrası bağımsız hedef doğrulama

Aşağıdaki kabul testi, gerçek headless Godot sürecinde tek bir sentetik
Node2D'yi kaynak koddaki sabit işlemle hareket ettirir. Önce bağımsız gerçek
V1 world-AABB gözlemi, ardından `runVerifiedStructuralAction` ile mevcut
izin/idempotency denetimi, tek host callback ve tekrar gerçek V1 gözlemi alınır.
Hedef `aabb_min` dünya koordinatıdır, düğümün yerel origin'i veya ekran koordinatı
değildir. Bu **yalnızca disposable fixture** ve test kanıtıdır; genel oyun motoru
executor'ı, gerçek kullanıcı oyununa erişim, MCP/ağ servisi veya üretim
entegrasyonu sağlamaz. Test süreci yalnızca sınırlı sabit komutları alır;
genel sahne, dosya, kod veya input komutu yoktur. Kullanıcı sahnelerine uygulanmaz.

```sh
npm run build
UAP_GODOT_ACTION_FIXTURE=1 GODOT_EXECUTABLE=/absolute/path/to/godot node scripts/verified-action-godot-smoke.mjs
```

Godot 4.8 headless Linux'ta gerçek sürecin ilk AABB minimumu (10,10),
başarılı hedefi (20,30) olarak doğrulandı. İzin reddi, yabancı environment,
seçilmemiş ID, işlem ve hedef değişikliği, idempotent replay ek okumaya
veya dispatch'e neden olmadı. (30,40) beklenirken gerçek konumun (24,34)
olması başarısız sonuç döndürdü; dispatch'ten sonra yetki iptalinde ikinci
gözlem yapılmadı ve sonuç `unverified` kaldı (başarılı iddiası yok).
Süreç test sonunda temiz kapatılır; zaman aşımında yalnız disposable çocuk
süreç durdurulur. Windows veya gerçek kullanıcı oyunu test edilmedi.

### Godot 3D: bağımsız açık izinli perspektif kamera viewport okuyucusu

Kaynak entegrasyonunda `integrations/godot/uap_viewport_projection_3d.gd`
ve SDK'daki `GodotViewport3DReader` aynı sabit izin/sequence sınırlarını kullanır.
Mevcut 2D okuyucu ve V1/V2 dünya sözleşmeleri değişmez. Bu **perspektif Camera3D**
için ayrı geometri kaynağıdır; ortografik/frustum kamera, fiziksel ekran, 3D dünya
konumu, örtülme, mesh geometrisi, görünürlük veya oyun durumu iddiası yoktur.

Güvenilir host tek bir geçerli Viewport, **aktif** Camera3D, World3D ve en çok 64
benzersiz seçilmiş Node3D referansını yerel AABB'leri ile bağlar. Örneğin
`helper.bind(viewport,camera,[{"id":"selected-a","node":node,"aabb":AABB(Vector3.ZERO,Vector3.ONE)}])`.
Helper motor ana thread'inde seçilen yerel AABB'nin sekiz köşesini node'un gerçek
dünya dönüşümüyle (rotasyon/orantısız ölçek dahil) dönüştürür, tüm köşelerin kamera
near/far derinlikleri içinde olduğunu denetler ve gerçek Camera3D
`unproject_position()` ile mantıksal viewport'a projekte eder. Sonuç sekiz
köşenin ekran eksenine paralel **geometrik AABB**'sidir; görüntüdeki nesne
silueti veya kırpılmış/örtülmüş bölge değildir. Bir köşe kamera arkasında,
near/far düzlemi üzerinde veya dışında, geçersiz/nonfinite ise tüm örnek
reddedilir; kesişim kırpması uydurulmaz. Yatay/dikey viewport dışında kalan
sonlu AABB'ler geometrik veri olarak korunur.

Kamera/viewport/world veya seçilmiş referans bağında gözlenen geçersizlik
helper'ı emekli eder. Yeni gerçek bağ için host yeni instance, reader ve helper
oluşturmalıdır. Host, örnekler arasında gözlemlenmemiş değişiklikleri de kendi
güvenilir izin/instance politikası ile yönetir; SDK bir OS/motor izolasyon
sınırı değildir. Dünya adaptöründeki ID ile viewport okuyucu ID'sinin
otomatik ilişkisi yoktur.

TypeScript kullanımı yukarıdaki 2D örneği ile aynıdır, yalnız
`new GodotViewport3DReader(...)` kullanılır. 3D örnek, helper'ın verdiği zorunlu
`projection: "godot_3d_viewport_aabb"` işaretini ve geçerli zaman damgasını
koruyarak exact request ile host callback'ten döner. Yanlış 2D/3D örnek değişimi
reddedilir. Geometri `CoordinateSpace.VIEWPORT`, mantıksal piksel, top-left,
screenOffsetX/Y=null olarak döner, dünya 3D veya visibility alanı doldurulmaz.

Gerçek disposable Godot 4.8 headless Linux testi:

```sh
npm run build
UAP_GODOT_VIEWPORT_3D_FIXTURE=1 GODOT_EXECUTABLE=/absolute/path/to/godot node scripts/godot-viewport-3d-smoke.mjs
```

Test bağımsız sayısal perspektif hesabı ile gerçek Godot sekiz-köşe çıktısını
karşılaştırır: döndürülmüş ve orantısız ölçeklenmiş nesne, kamera hareketi ve
FOV değişimi, viewport yeniden boyutlandırma, viewport dışı nesne, near/behind/far,
yabancı kamera/dünya/viewport ve emekli bağ. Dünya dönüşümünün sabit kaldığı
doğrulanır. Gerçek kullanıcı oyunu, Windows, GPU ekran veya görünürlük testi
yapılmadı.
