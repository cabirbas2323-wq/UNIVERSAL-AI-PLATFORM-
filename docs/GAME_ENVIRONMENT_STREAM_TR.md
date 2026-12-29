# Yerel oyun ortamı SDK’sı

Oyun sahibi, paylaşmayı seçtiği nesnelerin ölçülen sınırlarını ve oyunun bildirdiği olayları UAP’ye taşıyabilir. SDK, mevcut 2B/3B oyun adaptörü ve yapısal bağlam oturumuyla çalışır. Oyun entegrasyonları salt okunurdur. Görüntü yorumlama kullanıcının yapay zekâsına aittir.

## Başlangıç

```sh
npm run build
node scripts/game-stream-example.mjs
node --import tsx --test src/tests/game-stream.test.ts
node --test scripts/minecraft-bedrock-smoke.mjs scripts/game-stream-bedrock-smoke.mjs
```

Örnek iki sentetik 3B gözlemi hostun yetki kontrolünden geçirir. İkinci gözlemde hareket ve geometri değişikliğinin yapısal bağlama ulaştığını gösterir.

## Host ve oyun bağlantısı

```ts
import { createLocalGameStream } from "./dist/adapters/game-stream/local.js";
import { createGamePublisher } from "./dist/adapters/game-stream/publisher.js";
import { StructuralContextSession } from "./dist/environment/context.js";

const stream = createLocalGameStream({
  scope, // Hostun yetkili oda, dünya örneği ve frame yapılandırması
  canPublish: binding => ownerAllowsPublisher(binding),
  canObserve: (actor, binding) => roomAllowsAgent(actor, binding),
  canShareEntity: (id, binding) => ownerAllowsEntity(id, binding),
});
const publisher = createGamePublisher(stream.scope, stream.attach());
const context = new StructuralContextSession({
  environmentId: stream.scope.environmentId,
  adapterId: stream.adapter.descriptor.adapterId,
});

const accepted = publisher.publish(sample);
if (accepted) {
  const observation = await stream.adapter.observe({
    environmentId: stream.scope.environmentId,
    requestedBy: agentId,
  });
  const update = context.accept(observation);
}
```

- Her alıcı izin kapsamına, oyuna ve dünya örneğine ayrı bir stream ayırın. `canPublish`, `canObserve` ve `canShareEntity` hostun zaten doğruladığı, canlı politika kontrollerini çağırır. `attach` yetkili yerel üreticiye tek bağlantı yeteneği verir. Bunu HTTP rotasına, paylaşılan oda mesajlarına veya güvenilmeyen eklentilere doğrudan açmayın.
- Bir gözlem, ona gerçekten okunan bağlantı token'ı, kare ve nesne kümesiyle bağlanır. Host izin callback'i gözlem başlarken aynı bağlantıya yeni kare yayımlasa bile son nesne paylaşım kontrolü eski kareye değil gerçekten dönecek örneğe uygulanır. Bağlantı değiştirilirse eski gözlem yeni mailbox'ı tüketmeden reddedilir. Tüketilmiş bir karenin erişimi sonradan reddedilirse sonraki örneğin olay kapsamı eksik işaretlenir; bu durum geçerli sonraki geometrinin eksik olduğu anlamına gelmez. Eşzamanlı gözlem aynı alıcı için 409, farklı alıcı için erişim hatası verir. Bu kontroller, hostun canlı izin politikasını çağırır; kendisi yeni izin yaratmaz.
- Aynı makinede ayrı bir motor süreci varsa, host güvenilir ve açıkça seçilmiş bir yerel sürecin pipe'ını `readLocalGameLines` ile okuyabilir. Bu okuyucu parçalara ayrılmış UTF-8 ve CRLF’yi ele alır, bir tam kareyi tüketmeden diğerine geçmez ve aşırı büyük satırları durdurur. Süreç yolu ve sahipliği host tarafından güvenilir kaynaktan belirlenir. Ortak stdout/log dosyasını güvenilir kaynak saymayın. Açık bir ağ dinleyicisi veya paylaşılan dosya kuyruğu gerekmez.
- `publish` tek bekleyen kare doluyken `false` döndürür. Aynı örneği daha sonra deneyin veya yeni bir örnek alın. Üretici, başarısız kabulde delta tabanını ve sıra numarasını ilerletmez. Geçilemeyen örnekleri kuyrukta biriktirmeyin. Olay atıldıysa yeni örneği eksik kapsam olarak işaretleyin. Eski veri 5 saniye sonra gözlemden çıkar ve kuyruk tekrar açılır.
- `publisher.close()` bağlantıyı kapatır. Aynı dünya için tekrar bağlanırken yeni `createGamePublisher(scope, stream.attach())` oluşturun. İlk kare taze tam snapshot olmalı. Kaynak tick'i ve UTC zaman damgası dünya bağlamında geriye gitmemeli. Eski portlar ve daha önce kabul edilen tick'ler çalışma belleğindeki aynı stream’de tekrar kullanılamaz. Dünya yeniden yüklendiyse yeni opak `instanceId` ve yeni stream kullanın. Host süreci yeniden başlarsa yeni dünya yayın oturumu kurun. Geçmiş replay bilgisi disk üzerinde saklanmaz.
- Kimlik için oyuncu adı, motor hesabı, UUID, dosya yolu veya sohbet metni kullanmayın. Oyun içi kimlikten ayrı, sahibin atadığı opak bir alias tutun. SDK kaynak çerçevesi ve dünya birimini gözlem metadata’sında `sourceGameFrame` ve `sourceGameUnit` olarak taşır. UAP geometrisindeki `world`, motorun kaynak birimiyle bire bir ölçektir.

## V1 tel biçimi

Tek UTF-8 JSON satırı, en çok 256 KiB. `scope` her karede aynı olmalıdır. `seq` her bağlantıda sıfırdan başlar, yalnız kabulde artar. `tick` kaynağın güvenli tamsayı gözlem sırasıdır. `capturedAt` ve `occurredAt` milisaniyeli ISO UTC alanlarıdır.

```json
{"version":1,"kind":"snapshot","scope":{"environmentId":"room","instanceId":"world","frame":{"id":"main","basis":"right_handed_y_up","unit":"block"}},"seq":0,"tick":100,"capturedAt":"2026-12-27T14:05:00.000Z","paused":false,"truncated":false,"entities":[{"id":"o1","role":"object","x":1,"y":2,"z":3,"width":1,"height":2,"depth":1}],"events":[]}
```

| Alan | Sözleşme |
| --- | --- |
| 2B frame | `basis: "x_right_y_down"`, `unit: "world"`, pozitif `width` ve `height`. Nesneler `x, y, width, height` taşır. |
| 3B frame | `basis: "right_handed_y_up"`, `unit` için `world`, `block` veya `node`. Nesneler minimum köşe `x, y, z` ve negatif olmayan `width, height, depth` taşır. |
| Delta | `entities` yerine `base`, `upsert` ve `remove` gelir. `base`, hemen önce kabul edilen `seq` olmalı. `upsert` tam nesne kayıtları, `remove` opak kimliklerdir. |
| Nesneler | En fazla 512 aktif nesne. Roller `player`, `npc`, `object`, `obstacle`, `zone`. Sayılar sonlu ve mutlak değerleri en fazla 10⁹. |
| Olaylar | Kare başına en fazla 128. `entity_moved`, `collision_reported`, `game_paused`, `game_resumed`. Yalnız tür, tick ve UTC zamanı. Yeni olayın zamanı ve tick’i önceki kabul edilen örnekten sonra olmalıdır. |
| Durum | `paused` motorun/hostun açıkça bildirdiği değer. `truncated`, atlanan nesne veya olay olduğunda `true`. Görünürlük, ekran projeksiyonu, temas veya aksiyon sonucu çıkarılmaz. |

Bilinmeyen veya yetkisiz nesneyi karede bırakmayın. Eksik kapsama sahip bir kareyi `truncated: true` ile gönderin. Çıkarma, nesnenin yeni izinli gözlemde bulunmadığını belirtir. Tek başına oyunda silinme kanıtı sayılmaz. Olay kapsamı örneğe bağlıdır. Bir fizik sonucu ancak motor ya da oyun tarafından bildirildiyse `collision_reported` olarak işaretlenir.

## Motorlar ve sürüm uyumu

| Hedef | Bağlantı ve doğrulama |
| --- | --- |
| Godot 4.7.2 / 4.8 | Önceki `UAP_GAME_V1` ve `UAP_GAME_V2` satırlarını `godotGameSample` dönüştürür. Gerçek headless 2B ve 3B fixture’ları çalıştı; 4.8 ile yerel pipe/stream üzerinden seçili dönüşümlü geometri, hareket delta karesi, fizik teması, pause/resume ve kayıp nesne kapsamı tekrar doğrulandı. |
| Luanti 5.10.0 | `integrations/luanti/publisher.lua`, sahibin seçtiği ObjectRef ve motorun yerel çarpışma kutusunu kullanır. Luanti sol elli olduğu için Z yansıtılır. Gerçek Linux sunucusunda üç örnek, hareket, Z dönüşümü, izin kapsamı, seçili geometri ve silinmiş ObjectRef sınandı (Debian 5.10.0+dfsg-5+deb13u1). |
| Minecraft Bedrock | Önceki `UAP_MINECRAFT_BEDROCK_V1` üreticisi ve dönüştürücüsü kullanılabilir. API şekli `@minecraft/server@2.12.0` ile doğrulanmıştı. Bedrock nesne API’si simüle edildi. Son okuma sırasında geçerlilik/boyut/izin kaybı için yeni [simüle hata/regresyon sözleşmesi](../integrations/minecraft-bedrock/README.tr.md) doğrulandı; bu canlı motor testi değildir. |
| Minecraft Java | Paper 1.21.4 API ve Java 21 için `integrations/minecraft-java`. API’nin gerçek `BoundingBox` sınıfıyla birim testi ve UAP’ye SDK fixture geçişi var. Canlı Paper/Minecraft dünya sunucusu çalıştırılmadı. |
| Unity | `integrations/unity/GameStatePublisher.cs` ana thread’de seçilen Collider dünya AABB’sini okur. Sol elli Unity dünyasındaki Z yansıtılır. C# 9 kaynakları .NET 8 ile, sınırlı Unity stub’ları kullanılarak derlendi ve UAP’ye örnek aktarımı sınandı. Unity Editor/Player çalıştırılmadı. |
| Roblox | `integrations/roblox/Publisher.luau` sunucu ModuleScript örneği. Sahip tarafından seçilen BasePart’ların sekiz köşesini CFrame ile dönüştürür. Luau 0.751 derleyicisi ve VM üzerinde Studio nesneleri simüle edildi. Roblox Studio çalıştırılmadı. |

### Yerel motor uçtan uca kanıt kapsamı

`game-stream-engine-smoke.mjs` yalnız depo içindeki bize ait sentetik oyunları
başlatır. Yerel stdout pipe, açık izinli varlık listesi, gözlemci erişiminin
reddedilmesi, snapshot/delta ve seçili geometri birlikte sınanır. Godot'un
kendi fixture hareketi altı dünya birimidir; gerçek fixture başlangıç/bitiş
zamanları ile en az beş birim için `succeeded`, en az yedi birim için
`failed` doğrulanır. Kayıp varlık için `not_observed` ve `unverified`
döner (silinme veya eylem başarısı çıkarılmaz). Lua tarafındaki varsayılan
saniye çözünürlüklü UTC nedeniyle Luanti fixture hareketi için ayrı eylem-zamanı
doğrulama iddiası yoktur; yansıyan koordinat ve gözlem deltası doğrulanır.
Bunlar gerçek motor yürütmeleridir, dış oyunlar/hesaplar, tüm ekran, üretim
oyun entegrasyonu veya ajan tarafından gerçekleştirilen gerçek oyun hareketi
testi değildir. Luanti dünyası geçicidir; sunucu duyurusu ve uzak medya kapalı, UDP yalnız
127.0.0.1 olarak yapılandırılır. Prometheus derleme seçeneği olan motorlarda
ek metrik dinleyicisi de yalnız 127.0.0.1 ve geçici portta açılır. Debian
fixture sürecinde iki bağlama da loopback olarak doğrulandı; sonuçlar dış
sunucuya gönderilmez.

### Motoru bağlama

- Godot için `node scripts/game-stream-engine-smoke.mjs godot` çalıştırın. Gerekirse `GODOT_EXECUTABLE` mutlak güvenilir motor yolunu gösterir. Önceki `godot-state-smoke.mjs` ve `godot-state-3d-smoke.mjs` doğrulamaları kullanılabilir.
- Luanti için `node scripts/game-stream-engine-smoke.mjs luanti` çalıştırın. Gerekirse `LUANTI_EXECUTABLE` mutlak yolunu verin. Fixture kendine ait geçici dünya oluşturur ve UDP’yi yalnız loopback’e bağlar. Gerçek oyun betiğinde yayıncıyı `dofile` ile yükleyin ve `new(core, environmentId, instanceId, canShare, utcNow)` çağırın. Dönen fonksiyon `tick, entries, paused` alır. Her giriş açık ObjectRef ile `{ id, role, object }` taşır. Varsayılan saat saniye çözünürlüklüdür. Saniyede birden fazla kare gerekiyorsa host milisaniyeli doğrulanmış UTC saatini sağlamalı. `UAP_LUANTI_V1 ` öneğinden sonra gelen JSON’u `legacyGameSample` ile geçirin.
- Java için `cd integrations/minecraft-java && mvn package`. Jar’ı yalnız yönettiğiniz Paper sunucusunda kurun. İlk `config.yml` devre dışı gelir. Yetkili dünya UUID’sini ve `entities` altına `alias: {uuid: "...", role: "object"}` kayıtlarını ekleyin. Yeni dünya yüklemesinde yeni opak `instance` kullanın. Yönettiğiniz güvenilir companion plugin, ana thread’de `Bukkit.getServicesManager().load(SnapshotSource.class)` ile referansı alıp `sample()` dönen satırı yerel host kanalına geçirebilir. Kod aynı dünya, UUID ve rol izinleri değiştiğinde çıktıyı keser ya da ilgili varlığı atlar. Yeni kayıtlar için plugin’i yeniden başlatın. UUID’ler yerel ayarda kalır. `UAP_MINECRAFT_JAVA_V1 ` satırını `legacyGameSample` ile işleyin.
- Unity için `GameStatePublisher.cs` dosyasını kendi projenize ekleyin. Ana thread’de açık bir root Transform ve izin callback’i ile `new GameStatePublisher(environmentId, instanceId, root, canShare)` oluşturun. `Capture(tick, paused, entries)` için yalnız izin verilen Collider referanslarını verin. Fizik durumuyla eşleşen bir frame aşamasında okuyun. `UAP_UNITY_V1 ` satırındaki JSON `legacyGameSample` ile alınır. Fixture için `dotnet run --project integrations/unity/fixture/UnityAdapterFixture.csproj`.
- Roblox’ta `Publisher.luau` dosyasını güvenilir sunucu ModuleScript olarak ekleyin. `require(module).new(environmentId, instanceId, allowedRoot, canShare)` ile kurun. Örnekleme fonksiyonu `tick, DateTime.now():ToIsoDate(), entries, paused` alır. Her giriş `{ id, role, part }` taşır. Çıkan tabloyu yerel sahip denetimli köprüde JSON’a çevirin. Boş `entities` ve `events` alanları JSON dizisi olmalı. Sunucu tarafında açık RemoteEvent, ağ aktarımı veya Studio hesabı konfigürasyonu bulunmaz. Fixture için `luau integrations/roblox/fixture.luau`.

## Yük testi ve sorun giderme

```sh
node scripts/game-stream-benchmark.mjs
```

Benchmark, ayrı süreçlerde 1/10/50 sentetik kaynağın her biri için 80 nesne, 5 ısınma ve 30 ölçüm turu kullanır. Bir nesne değişir. Örnek başına delta tel baytları, tam snapshot karşılığıyla kıyaslanır. Gecikme, yayından UAP gözleminin tamamlanmasına kadar ölçülür. Yığının ve RSS’in başlangıç, bitiş ve süreç tepe değerleri kaydedilir. Bunlar oyun sunucusunun kapasite ölçümü değildir.

| Belirti | Kontrol |
| --- | --- |
| 403 | Kaynak, oda ajanı ve nesne izinlerini, ardından doğru stream kapsamını kontrol edin. |
| 409 | Aynı stream’de ikinci yayıncıyı kapatın. Yeniden bağlanmada taze tam snapshot gönderin. |
| `false` | Tek karelik kutuda tüketilmemiş örnek var. Son başarılı tabandan devam edin. |
| Stale/replay/sequence | UTC saati, 5 saniye sınırı, ilk `seq: 0`, bağlantı baz çizgisi ve dünya tick sırasını doğrulayın. |
| Çerçeve uyuşmazlığı | Yeniden yüklenen dünya veya değişen eksen/birim için yeni instance ve stream oluşturun. |
| Eksik nesne | Bilinmeyen konumu sıfırla doldurmak yerine nesneyi atlayın ve `truncated` işaretleyin. |

## Bağımlılıklar ve lisanslar

UAP adaptör kaynakları tabanın MIT lisansıyla teslim edilir. Godot (MIT), Luanti (motor kodu LGPL-2.1-or-later), Luau VM (MIT), Paper API, Unity, Minecraft ve Roblox motorları teslim ZIP’ine eklenmemiştir. Üçüncü taraf motorları kendi koşullarına göre edinin ve çalıştırın.

- [Godot lisansı](https://godotengine.org/license/) ve [Luanti lisans dosyası](https://github.com/luanti-org/luanti/blob/master/LICENSE.txt).
- [Luanti koordinat sistemi](https://api.luanti.org/coordinate-system/) ve [Luau lisansı](https://github.com/luau-lang/luau/blob/master/LICENSE.txt).
- [Paper API deposu](https://repo.papermc.io/repository/maven-public/) ve [Paper projesi](https://github.com/PaperMC/Paper).
- [Unity Collider.bounds](https://docs.unity3d.com/ScriptReference/Collider-bounds.html), [Roblox CFrame](https://create.roblox.com/docs/reference/engine/datatypes/CFrame) ve [Bedrock Entity API](https://learn.microsoft.com/en-us/minecraft/creator/scriptapi/minecraft/server/Entity?view=minecraft-bedrock-stable).


Yeniden bağlantıdan sonraki ilk taze örnek, geçerli yapısal durumu taşır.
Bağlantı sınırında olay kapsamı eksik olabileceğinden bu örnekte
`eventsTruncated` işaretlenir. Benzer biçimde, gözlemci bekleyen bir kareyi
zaman aşımı veya nesne izni nedeniyle alamadıysa sıradaki kabul edilen
karenin olay kapsamı eksik işaretlenir. Context Engine bunu
`eventSummary.truncated` olarak yansıtır. Geometri kapsamı ayrı kalır.
