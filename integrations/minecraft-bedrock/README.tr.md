# Minecraft Bedrock 3B gözlem adaptörü

UAP, oyun sahibinin açıkça seçtiği Bedrock Script API `Entity` referanslarından dünya koordinatlarında bir 3B gözlem üretir. Adaptör mevcut Godot 3B entegrasyonunun kullandığı `GameStateAdapter` V2 sözleşmesine bağlanır. UAP çekirdeği ve sunucu varsayılanları için ek kayıt gerekmez.

## Oyun ve host bağlantısı

Oyun betiğinde `publisher.mjs` dosyasını paketleyin. Paketleyici kullanmayan davranış paketinde dosyayı `publisher.js` olarak kopyalayın. `manifest.json` içinde hedef Bedrock sürümünde desteklenen, `Entity.getAABB()` sağlayan `@minecraft/server` bağımlılığını tanımlayın. İmzalar `@minecraft/server@2.12.0` ile karşılaştırıldı.

```js
import { system } from "@minecraft/server";
import { createBedrockPublisher } from "./publisher.js";

export function makeSampler({ environmentId, instanceId, dimensionId, canShare }) {
  const publish = createBedrockPublisher({ environmentId, instanceId, dimensionId, canShare });
  return (entries, collided, paused) =>
    publish({ tick: system.currentTick, entries, collided, paused });
}
```

Her oda, alıcı izin kapsamı ve dünya örneği için ayrı bir yayıncı ve adaptör oluşturun. `instanceId` her dünya yüklemesinde yeni ve opak olmalı. Oyun ana iş parçacığından, tick başına en fazla bir kez örnek alın. `entries` listesini oyunun zaten elinde bulunan ve paylaşmak istediği referanslarla oluşturun. Her giriş `{ entity, id, role }` biçimindedir. `id` dünya örneği içinde varlığa atanmış opak, kararlı ve yeniden kullanılmayan bir kimlik olmalı. Roller `player`, `npc`, `obstacle`, `object` ve `zone` değerlerinden biri olabilir. `canShare(entity)` her okumada o varlığın geçerli paylaşım iznini değerlendirmeli; yan etkisiz ve hızlı bir yerel yetki kontrolü olmalı. Yayıncı AABB ve konum okuması arasında, ardından çıktı/olay eklemeden önce geçerlilik, boyut ve paylaşım iznini yeniden denetler. Bir denetimde kayıp görülürse kalan konum okuması yapılmaz veya tüm kayıt/olaylar atılır; kapsam eksik işaretlenir. Bu durum varlığın silindiği anlamına gelmez ve daha sonra geri gelen gözleme kayıp aralık üzerinden hareket olayı atanmaz. Bu denetimler atomik motor snapshot garantisi değildir.

Bu modül yerel aktarım seçimini hosta bırakır. Host, yalnız açıkça yetkilendirilmiş oyun yayıncısından gelen tek satırı `readLine` üzerinden sağlamalı. Sahip tarafından kontrol edilen oda üyeliği, ajan erişimi ve oyun paylaşım izni her gözlemde `authorize` ile denetlenmeli. Ortak adaptör, okuyucu çağrısından önce ve döndükten sonra bu kontrolü uygular. Örnek köprü sunucuya veya Cloudflare'a ek bir rota açmaz.

```ts
import { createMinecraftBedrockAdapter } from "./dist/adapters/minecraft-bedrock.js";

const adapter = createMinecraftBedrockAdapter({
  environmentId,
  readLine: readApprovedLocalFrame,
  authorize: (actor, environment) => roomCanObserve(actor, environment),
});
const observation = await adapter.observe({ environmentId, requestedBy: actor });
```

## Alanlar ve sınırlar

- `Entity.getAABB()` ile gelen çarpışma kutusunun merkezi `c` ve yarı boyutu `e` kullanılır. Minimum köşe `c - e`, boyut `2 × e` olur. Konumlar sağ elli, Y yukarı ve dünya birimindedir. Dünya başına tek boyut seçilir. Kutular ekran alanı, görünürlük veya eylem hedefi taşımaz.
- `entity_moved` ardışık paylaşılan iki örnekte `Entity.location` değişimini bildirir. Ara hareketler gözden kaçabilir. `collision_reported` yalnız yetkili oyun mantığının o tick'te `collided` listesine eklediği ve hâlâ paylaşılabilir olan varlık için çıkar. Olay bağımsız fizik kanıtı taşımaz. `paused` değeri oyunun açıkça ilettiği durumdur ve varsayılanı `false`.
- En fazla 512 varlık ve 128 olay. Geçersiz, izin dışı veya başka boyuttaki kayıtlar atlanır ve kapsam eksik işaretlenir. Varlık adları, motor kimlikleri, tür ayrıntıları ve olay yükleri serileştirilmez. Ortak adaptör zaman, tick, dünya kimliği ve kapsam doğrulamasını uygular. Eylem çağrısı bulunmadığı için oyun girdisi ve eylem doğrulama akışı bu bağlantı üzerinden çalışmaz.
- Yerel satır biçimi `UAP_MINECRAFT_BEDROCK_V1 ` öneki ve tek JSON nesnesidir. Bunu hosta yeni bir gözlem kanalı olarak bağlamak için mevcut izinli okuyucunuzu kullanın. Bu örnek genel amaçlı IPC veya güvenilmeyen süreçler için kimlik doğrulama protokolü sağlamaz.

## Doğrulama

```sh
npm run build
node --test scripts/minecraft-bedrock-smoke.mjs
```

Fixture, Bedrock `Entity` çağrılarını simüle eder ve üretim yayıncısını, derlenmiş UAP adaptörünü ve gerçek `StructuralContextSession` zincirini çalıştırır. Yerel Bedrock Dedicated Server kurulu değildi. Microsoft gerçek sunucu kurulumu için kullanıcı lisans koşullarının kabulünü istiyor. Canlı Bedrock sunucusu, kullanıcı oyunu ve yerel host taşıma yöntemi denenmedi. Unity genişletmesi bu teslimin kapsamına alınmadı. Sentetik AABB/konum çağrısı içinde geçerlilik, boyut veya izin kaybını ayrı ayrı simüle eden altı regresyon, kayıp anında hiçbir varlık/olayın sızmadığını, diğer seçili varlığın korunduğunu, kapsam eksikliğini ve yeni gözleme doğru dönüşü doğrular. AABB sonrası kayıp bilindiğinde konum okunmaz. Canlı motorun bu zamanlamaları ürettiği iddia edilmez.

- [Bedrock Entity API](https://learn.microsoft.com/en-us/minecraft/creator/scriptapi/minecraft/server/Entity?view=minecraft-bedrock-stable)
- [Bedrock Dedicated Server kurulum şartları](https://help.minecraft.net/hc/en-us/articles/49914677714957)
