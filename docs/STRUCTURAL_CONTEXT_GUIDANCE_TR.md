# Context SDK karar desteği

`guideStructuralContext`, mevcut `StructuralContextUpdate` içinden açıkça
seçilen en çok 64 hedefe birer öneri ve neden kodu üretir. Tek gözlem kimliği
çıktının hangi örneğe dayandığını gösterir. Bu referans bağımsız kanıt,
başarı doğrulaması veya silinme tespiti değildir. Sonraki adımı kullanıcının
AI'sı seçer. Yardımcı modül veri toplamaz ve eylem başlatmaz.

```ts
import { createStructuralContextClient } from "./dist/environment/context-client.js";
import { guideStructuralContext } from "./dist/environment/context-guidance.js";

const client = createStructuralContextClient({ origin: "http://127.0.0.1:3000",
  auth: { kind: "bearer", token: ownerToken } });
const update = await client.observe({
  adapterId: "chromium-cdp-browser",
  environmentId: approvedTargetId,
  diagnoseElementIds: [selectedElementId],
  geometryElementIds: [selectedElementId],
  deltaElementIds: [selectedElementId],
});
const guidance = guideStructuralContext(update, [
  { elementId: selectedElementId, goal: "local_geometry" },
], { nowMs: Date.now(), maxAgeMs: 5_000 });
```

| Öneri | Anlamı |
| --- | --- |
| `structure_may_suffice` | Seçilen soru için gözlenmiş yapısal veri var. Örneğin yerel kutu, dünya geometrisi veya açık görünürlük bildirimi. |
| `refresh_structural_sample` | Örnek taze değil, belge veya dünya değişti, hedef gözlenmedi veya geometri seçilmedi. Gerekirse host yeni hedef kimliği verir. |
| `visual_review_may_help` | Hedef gözlendi fakat yerel kutu bildirilmedi. Bu öneri yalnız çağıran bilinen yerel görsel yüzeyi `visualSurfaceConfirmed: true` ile belirtirse çıkabilir. |
| `uncertain` | Kanıt eksik veya çelişkili, dünya geometrisinin yerel izdüşümü yok ya da örnek olayları bir hedefin geçmişini kurmaya yetmiyor. |

Gizli olduğu açıkça bildirilen veya çerçeve dışında olduğu bilinen hedef,
eksik kutu nedeniyle görsel incelemeye yönlendirilmez. Dünya 2B ve 3B
kanıtları kendi neden kodlarıyla gelir. Geometriye ait sayılar, olay
içeriği ve teşhisteki serbest metin tekrar aktarılmaz. Olay penceresi
boşluğu ve çıktı sınırı, örnek düzeyindeki `sampleCaveats` listesindedir.
Taze yerel geometri, geçmiş olayların eksik kapsamından bağımsız olarak
kullanılabilir. `event_history` amacı, örnek olay sayımından tam hedef
geçmişi çıkarmaz.

## Çağıran tarafından sağlanan kanıtların doğrulanması

Yardımcı, HTTP istemcisinden bağımsız olarak SDK tüketicisinin verdiği
örneğin yapısını kontrol eder. Hatalı örnek zarfı, olay sayımı/zaman
ilişkisi veya hedef kimlik listesi `ValidationError` ile reddedilir.
Seçilmiş hedefe ait biçimsiz ya da çelişkili geometri/teşhis
`uncertain / inconsistent_evidence` sonucunu üretir. Bu durumlarda görsel
inceleme veya yapısal yeterlilik önerilmez. Seçilmeyen hedeflerin içerik
alanları yorumlanmaz.

Örneğin negatif/sonlu olmayan veya taşan sınır, yanlış koordinat
birimi/uzayı/ekseni, eşlenmemiş ekran ofseti, birlikte bulunan 2B ve 3B
geometrileri, çelişen çerçeve içi/dışı teşhisleri ve yanlış gözlem
referansları güvenli sonuç verir. Sayısal yerel geometri ile bildirilen
kırpılma aynı çerçevede karşılaştırılır; dünya koordinatları ekran
koordinatlarına dönüştürülmez. Geçerli 2B/3B dünya verisi ve yerel host
kutusu mevcut davranışı korur. Belge koordinatı yalnız belgeye göre
yorumlanır; fiziksel ekran eşlemesi veya tıklanabilirlik kanıtı değildir.

Bu kontrol örneğin gerçek dış dünyadan geldiğini ispatlamaz; yalnız
sunulan yapısal kanıtın kendi iç tutarlılığını denetler. Bir görsel model,
otomatik ekran görüntüsü alma sistemi, yeni güven yüzdesi veya eylem
yürütücüsü eklenmemiştir.
