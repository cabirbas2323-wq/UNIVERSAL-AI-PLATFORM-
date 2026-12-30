# Yapısal ortam farkı ve kanıta dayalı teşhis (yerel SDK)

`src/environment/context.ts` bir bağımsız, salt okunur SDK alt katmanıdır. Mevcut Chromium CDP veya Touchpoint (veya uyumlu başka adaptör) çıktısından iki yapısal gözlemi karşılaştırabilir ve belirli bir elemanın yerel çerçevesini yorumlayabilir. Ağ bağlantısı kurmaz, screenshot almaz, uygulama üzerinde işlem gerçekleştirmez ve yeni bir AI planlayıcısı değildir.

## Kullanım

Gözlemleri **aynı kullanıcının, yetki kontrolünden geçmiş, aynı adaptör ve ortam okuma oturumundan** alın. Bu fonksiyonlar yetki dağıtmaz veya mevcut sunucu yetkilendirmesinin yerini almaz.

```ts
import {
  compareStructuralObservations,
  diagnoseStructuralElement,
} from "../src/environment/context.js";

// previous ve current: yetkilendirilmiş adaptörün EnvironmentObservation çıktısı
const delta = compareStructuralObservations(previous, current);
const diagnosis = diagnoseStructuralElement(current, "cdp:123");
```

- Fark çıktısı iki gözlem kimliği/zamanı, değişen çerçeve/eleman kimlikleri, değişen alan **adları** ile bilinen pencere durum değişikliklerini içerir. Örneğin `visible`, `enabled`, `bounds`, `width`, `scaleFactor`. Ham olay payload'ları, etiketler, özellik değerleri, başlıklar, URL'ler ve rastgele metadata aktarılmaz.
- `first_observed` veya `no_longer_observed` sadece iki gözlem örneği arasındaki farktır; oluşturma/silme kesinliği vermez. AX kimliklerinin navigasyonlar arasında korunması garanti değildir. İki gözlemde bilinen sayfa kökeni değişmişse eleman kimliği karşılaştırması bastırılır, `pageOriginChanged=true` bildirilir; köken değerleri döndürülmez. Aynı kökenin altında navigasyon olup olmadığı bilinmeyebilir.
- `coverage` adaptörün kısıtlama bilgisini taşır. `adapter_reports_not_truncated` tam DOM veya tam ortam garantisi değildir; sadece adaptör metadata'sındaki açık kısıtlama işaretlerine dayanır. Belirsiz veya sınırlandırılmış örnekte eleman kaybı gerçek silinme sayılamaz.
- En fazla 5.000 eleman ve 5.000 çerçeve girişte kabul edilir; 1.000 değişiklik döndürülür. Fazlası varsa `outputTruncated=true`; giriş sınırı aşılırsa veya yinelenen kimlik, karışık adaptör/ortam, ters tarih sırası tespit edilirse hata alınır.
- Teşhis, ayrı bulgular ve gözlem referansları döndürür: `not_observed`, `visibility_reported_hidden`, `enabled_reported_false`, `geometry_unavailable`, `outside_frame`, `partly_outside_frame`, `inside_frame`, `zero_area` vb. Her bulgu `reported`, `derived` veya `unknown` dayanağına sahiptir. Rastgele olasılık veya güven yüzdesi yoktur.
- Geometri aynı çerçeve içinde mantıksal birimlerle hesaplanır; ekran/viewport karıştırılmaz. Merkez veya üst-sol başlangıç noktası ve eksen yönleri hesaba katılır. Yerel karşılaştırma için cihaz ölçeği ya da fiziksel ekran ofseti uygulanmaz; farklı çerçeveler arasında dönüştürme yapılmaz. Oyun dünyası/projeksiyon bilinmiyorsa sonuç belirsizdir.
- `inside_frame` bulgusu görünür veya tıklanabilir demek değildir; başka bir katmanın kapatıp kapatmadığı, DOM CSS, ağ, yükleme durumu, gerçek ekran ve komut sonucu ayrıca kanıt ister.

## Yerel bağlam oturumu örneği

Bir oturum sahibi, kendisine ayrı ayrılan bir `StructuralContextSession` nesnesi ile son örneği tutup önceki/yeni örnekleri karşılaştırabilir:

```ts
import { StructuralContextSession } from "../src/environment/context.js";

const context = new StructuralContextSession({
  adapterId: authorizedAdapterId,
  environmentId: authorizedEnvironmentId,
});

// Bu örnek gözlemleri toplamaz; mevcut yetkili gözlem yolundan alınmalıdır.
const first = context.accept(previous); // delta: null
const next = context.accept(current, [authorizedElementId]); // delta ve eleman teşhisi
// Erişim iptali, oturum kapanışı veya kullanıcı değişimi:
context.reset();
```

Oturum kodu sadece son minimal yapısal örneği bellekte tutar. Gözlemin etiketleri, özellikleri, ham olayları, ekran verisi, kanıt açıklamaları ve sayfa başlıkları kopyalanmaz. Bilinen köken değişikliğini saptamak için en fazla 2.048 karakterlik köken, iç örnekte tutulur ancak dış çıktıya yazılmaz. `reset()` iç örneği düşürür. Aynı adapter/ortam dışında girdi ve aynı anda en fazla 64 hedef eleman sınırı denetlenir. Geçersiz güncelleme son başarılı örneği değiştirmez. Bu yardımcı kullanıcılar arasında ortak/global önbellek olarak kullanılmamalıdır ve erişim yetkisi taşımaz.

## Gizlilik ve ilerideki bağlama

Fonksiyonlar gözlem izinlerinin ardından yerel kullanım için tasarlanmıştır. Gözlem kimlikleri, eleman kimlikleri, zaman ve değişen alan adları da bağlama ait bilgiler olabilir. Bu nedenle çıktıyı başka kullanıcıların cihazlarına, sunucuya veya ortak odaya otomatik gönderme; ayrı açık paylaşım izni, kapsam ve hassas veri incelemesi gerekir. Aynı kullanıcıya ait olmayan örnekleri karşılaştırma; adapter/environment kimlik denetimi tek başına kullanıcı yetkilendirme kontrolü değildir.

Mevcut kod bu SDK'yı otomatik polling, CDP event dinleyicisi, HTTP endpoint, Dashboard, oyuna özel adaptör veya eylem yürütücüye henüz bağlamıyor. Bu bir saf fonksiyon katmanıdır; canlı platform, Windows UIA ve oyun sınaması yapılmamıştır. Ancak gerçek Chromium CDP adaptörünün kodu, sahte CDP taşıma katmanı üzerinden iki örnek üreterek viewport daralması ve elemanın çerçeve dışına çıkması senaryosu ile entegre test edilmiştir. Bir üst olay/bağlam motoru, aynı kapsamda yetkilendirilmiş gözlemleri gerektiğinde alarak bu farkı kullanabilir. Sürekli gözlem ve sonuç iletimi ayrıca yetki, veri minimizasyonu ve iptal kurallarını uygulamalıdır.

Test: `node --import tsx --test src/tests/structural-context.test.ts`.

### Koordinat dönüşüm sözleşmesi
`/api/coordinates/convert` bağımsız bir geometrik dönüşümdür. Ekran dışındaki çerçevelerde gerçek ekran ofseti bilinmiyorsa otomatik (0,0) varsayılmaz; iki ofseti birlikte açıkça verin. Bilinmeyen ofset ve oyun dünya koordinatları fiziksel piksele dönüştürülemez. Geçersiz eksen, birim, başlangıç noktası, boş öğe ve sayısal taşma 400 hatası üretir. Merkez tabanlı ters eksenler ile negatif ekran/ofset değerleri desteklenir; oyun dünyası için ayrı kamera projeksiyonu gerekir.

## İsteğe bağlı seçili sayısal konumlar

`context.accept(current, diagnosisIds, geometryIds)` üçüncü parametrede en çok 64 benzersiz eleman kimliği verildiğinde `geometry` çıktısını ekler. Varsayılan önceki değişim/teşhis formatı değişmez. Her kimliğin gözlenip gözlenmediği ve ayrı `local2D` / `world3D` alanları vardır; bilinmeyen geometri null. 2B çerçeve boyutu, birimi, eksenleri, başlangıç, ölçek ve bilinen ekran ofseti, 3B dünya kutusu kendi çerçevesiyle aktarılır. Ham veriler veya etiketler yok; seçilmeyen elemanlar aktarılmaz. Bu sayılar sadece adaptörün bildirdiği örnektir; tıklanabilirlik, görünürlük ya da kamera projeksiyonu garantisi değildir. Yerel yetkili HTTP yolu da `geometryElementIds` kabul eder; fotoğraf/screenshot veya eylem çalıştırmaz.

### Aynı örnekte iki seçilmiş öğenin geometrik ilişkisi

`deriveStructuralRelationship` yetkili host tarafından **zaten alınmış tek** bir
`EnvironmentObservation` içinde açıkça seçilen iki opak ID'nin sayısal
dikdörtgen ilişkisini hesaplar. Yeni gözlem, host çağrısı, DOM sorgusu, ekran
görüntüsü, HTTP/MCP uç noktası, otomatik seçim veya eylem oluşturmaz.
Yerel kullanıcı/AI izin denetimi bu saf hesaplamadan önce host'tadır.

```ts
import { deriveStructuralRelationship } from "universal-ai-platform/environment-sdk";

const result = deriveStructuralRelationship(existingAuthorizedObservation, {
  adapterId: expectedAdapterId,
  environmentId: expectedEnvironmentId,
  referenceElementId: firstSelectedId,
  targetElementId: secondSelectedId,
  nowMs: Date.now(),
});
```

Kapsam birebir aynı olmalıdır. Örnek 5 saniyeden eski veya gelecek
zamanlıysa, güncel yapısal/API kanıtı yoksa, seçili ID yok/tekrarlıysa,
frame uyuşmuyorsa, boyut/koordinat geçersizse, dünya geometrisiyle
karıştırılıyorsa, alan sıfırsa veya dikdörtgen kısmen/tamamen yerel frame
dışındaysa sonuç `status: "unknown"` ve sayısal ilişki/evidenceRef null
olur. İki öğenin de aynı frame ID, birim, orijin, eksen, boyut, ölçek ve
ekran-ofset verisine sahip olması gerekir. Desteklenen yerel frame'ler:
viewport, window, application ve screen; dünya 2D/3D, document ve
özel frame'ler bu sürümde desteklenmez. Bu zaman kontrolü host'un verdiği
saat/örnek güvenine dayanır; ayrı OS doğrulaması veya replay deposu değildir.

Başarılı sonuç `status: "derived"`, `grade: "derived"`, kaynak örnek kimliği
ve yalnız seçilen geometrik değerlerden türetilmiş hash referansı içerir:

- `centerDelta`: **hedef - referans** merkezi. X pozitif sağ, Y pozitif aşağı;
  mevcut frame eksen yönleri/orijini normalleştirilir. Ölçek veya ekran
  ofseti fiziksel konuma dönüştürmek için uygulanmaz. Birimler frame'in kendi
  mantıksal birimleridir.
- `centerDistance`: iki merkezin Öklid uzaklığı.
- `axisGap`: eksenlerde imzalı dikdörtgen ayrımı (negatif sol/yukarı, pozitif
  sağ/aşağı, dokunma/örtüşmede sıfır). `horizontal` ve `vertical` tam
  aralıkların göreli yönünü veya eksen örtüşmesini açıkça belirtir.
- `rectangleDistance`: iki kapalı geometrik dikdörtgen arasındaki minimum
  ayrım; dokunma/örtüşme/içermede sıfır.
- `intersection`: ayrık, geometrik dokunma, örtüşme, referansın hedefi
  içermesi, hedefin referansı içermesi veya eşitlik. Bunlar yalnız raporlanan
  AABB'lerin sayısal karşılaştırmasıdır; şans tahmini veya gerçek nesne
  teması değildir.

Sonuç görünürlük, örtülme, tıklanabilirlik, siluet, gerçek fiziksel ekran
eşlemesi veya öğenin **olması gereken yer** hakkında iddia içermez. Aynı
anda raporlanan dikdörtgenler atomik görüntü garantisi de değildir. Etiket,
özel metin, ilgisiz öğe geometrisi, olay payload'ı veya ham ekran/veri
çıktısı okunmaz/aktarılmaz.

Gerçek disposable kabul fixture'larında Chromium CDP'nin 600→300 piksel
viewport değişiminde iki seçili öğenin merkez farkı (+290,0) ve 200 piksel
boşluk değerinden (-10,0) ve referansın hedefi içermesine geçiş doğrulandı.
Godot 4.8 headless gerçek 2D viewport helper'ında kamera 2× zoom ile aynı
dünya konumları korunurken merkez farkı (+50,+30)→(+100,+60) oldu; kısmen
ve tamamen dışarıdaki seçimler unknown döndü. Bunlar yalnız sahip olunan
sentetik fixture'lardır; gerçek kullanıcı sitesi/oyunu veya fiziksel
ekran görünürlüğü testi değildir.

### 30 Aralık gerçek Chromium ölçümü

`scripts/real-chromium-context-benchmark.mjs` ile yalnız sahip olunan
48 kontrollü yerel sentetik sayfada 3 seçili öğe, 3 tekrar ve 45 ölçüm
(Node 22.13 ile 24.24 ayrı) karşılaştırıldı. İki sürümde de 45/45
seçili geometri çifti birebir eşleşti. Tam bağlam ortalama 10.853,67
bayt, seçili bağlam 4.778,67 bayt: bu fixture'da yaklaşık **%55,97**
daha az JSON verisi.

| Node | Tam izdüşüm + JSON p95 | Seçili izdüşüm + JSON p95 | Gerçek gözlem alma p95 |
| --- | ---: | ---: | ---: |
| 24.24 | 0,882 ms | 0,499 ms | 151,095 ms |
| 22.13 | 1,047 ms | 0,640 ms | 155,189 ms |

Her iki sürümün ikinci tekrarında seçili hesaplamanın p95'i tam
hesaplamadan daha kötüydü. Gözlem alma süresi hesaplamadan çok daha
büyüktü. Bu deneyde kaynak event sayısı sıfırdı; event özeti boş
event dizisinden daha büyüktü. Sonuç yalnız bu yerel Chromium fixture
ve veri projeksiyonu içindir; gerçek AI yanıt süresi, fiziksel ekran,
başka oyun veya genel CPU hızlanması garantisi değildir.
