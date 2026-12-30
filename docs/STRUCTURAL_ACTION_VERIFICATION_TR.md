# Yapısal eylem sonucu doğrulama (yerel SDK)

Yeni `src/environment/action-verification.ts` modülü yalnızca **önce/sonra gözleminin beklenen yapısal değişimi gösterip göstermediğini** değerlendirir. Gerçek bir işlemi başlatmaz, yetki vermez, kullanıcı hesabına erişmez ve sonucu otomatik olarak ActionPolicy kaydına yazmaz.

## Kullanım

Yalnızca yetkili yerel runtime; işlemin öncesinde ve sonrasında mevcut read-only adaptörden iki yeni gözlem toplar. Görsel kanıt, etiketler, sayfa başlığı ve özel veriler gerekmez. Runtime eylem başlangıç/bitiş ve doğrulama saatlerini kendisi belirlemelidir.

```ts
const result = verifyStructuralAction(before, after, {
  kind: "visibility",
  elementId: "opaque-element-id",
  expected: true,
}, {
  actionId: localActionRecord.actionId,
  startedAtMs,
  completedAtMs,
  verifiedAtMs,
});
```

Alternatif koşullar:

- `kind: "enabled", expected: false`: erişilebilirlik gözleminde etkinlik durumunun açıkça değişmesi.
- `kind: "position_changed", minDistance: 5`: aynı doğrulanabilir yerel koordinat çerçevesinde elemanın dikdörtgen başlangıç noktasındaki Öklid uzaklığının en az beş yerel birim olması. Bu beş fiziksel ekran pikseli anlamına gelmez. Farklı ölçek/orijin/eksen/ekran ofseti ya da çözünürlükte sonuç doğrulanmaz.
- `kind: "world_position_changed_2d", minDistance: 5`: aynı dünya kimliği, değişmemiş açık 2B `game_world` çerçevesi (world birimi, sağa/aşağı eksenleri, ölçek 1, ekran ofseti yok) ve aynı AABB boyutlarında X/Y Öklid hareketi. Yalnız `game-state-2d` adaptörünün artan gameTick ile iki taze API örneği kabul edilir; viewport veya 3B geometriye dönüşüm yok.
- `kind: "world_position_changed", minDistance: 5`: aynı doğrulanabilir 3B dünya kimliği ve world frame içinde bildirilen AABB başlangıç noktasının X/Y/Z Öklid uzaklığı. Kutunun boyutları değişirse, dünya/çerçeve kimliği farklı veya bilinmiyorsa sonuç doğrulanamaz. Sağ-el Y-yukarı dünya birimidir; ekran pikseli, kamera projeksiyonu veya gerçek konumun bağımsız kanıtı değildir.

## Sonuçlar

- `succeeded`: beklenen geçiş gerçekten iki açık gözlemde görülür.
- `failed`: taze son gözlem açıkça beklenen koşula aykırıdır. Bu, işlem hiç gerçekleşmedi veya sonradan gerçekleşemez demek değildir.
- `unverified`: görünürlük veya etkinlik önceden zaten istenen değerdeyse; eleman yoksa/kimliği belirsizse; zaman, kaynak, kapsam, çerçeve veya veri yetersizse.

Elemanın gözlemde bulunmaması, silindiğini veya gizlendiğini kanıtlamaz. Yapısal durum adaptörün raporladığı değerdir; gerçek piksel görünürlüğü, odak veya tıklanabilirlik iddiası değildir.

Başlangıç ve bitişten önce/sonra farklı gözlem kimlikleri, aynı adaptör ve ortam, aynı eleman kimliği/rolü, yapısal kanıtın gözlem saatine eşit olması ve 60 saniyelik sınırlı tazelik aralıkları gerekir. İşlemin başlangıcı ve bitişiyle aynı milisaniyedeki gözlemler, sıralaması kesinleşmediğinden doğrulanmaz. Bilinen sayfa origin değişikliği veya origin bilgisinin kaybolması da doğrulamayı engeller. Aynı origin bile navigasyon veya kimlik tekrar kullanımını dışlamaz; adaptör kimlik sürekliliğini sağlamalıdır.

3B dünya koşulu için güvenilir host seçtiğinde mevcut `game-state-3d` adaptörünün API kanıtı da kabul edilir; açık 3d boyut, aynı dünya kimliği ve kesin artan gameTick ile iki taze gözlem gerekir. 2B dünya koşulu yalnız açık `game-state-2d` API kanıtını kabul eder. Görünürlük, etkinlik ve ekran konum koşullarında yapısal kanıt şartı değişmez. İki örnekte yalnız bildirilen AABB hareketi doğrulanır; dış oyun komutu veya neden-sonuç garantisi yoktur.

Çıktı yalnızca durum, sabit bir gerekçe kodu ve başarılı/başarısız doğrulama için SHA-256 parmak izi içerir. Etiketler, özel form verisi, başlıklar, ham metadata/olay içeriği veya keyfi güven yüzdesi aktarmaz. Parmak izi eylem kimliği, zaman penceresi, kapsam, gözlem kimlikleri ve ilgili minimal yapısal gerçekleri bağlar. Bu bir **imza veya kalıcı kanıt deposu değildir**.

## Güvenlik sınırı ve kalan işler

SDK bir HTTP doğrulama servisi değildir. Uygulama geliştiricisi, mevcut oda/ajan izin denetimini ve ActionPolicy'yi ayrıca kullanmalıdır; eylem başladığında izin, bitişte gerçek adaptör gözlemi ve sonuç kaydı birlikte yetkili runtime tarafından yürütülmelidir. Kullanıcı tarafından gönderilmiş JSON gözlemi, eylem zamanı ya da rastgele evidenceRef güvenilir sayılmaz. Bu modül mevcut genel HTTP action-finish uç noktasını değiştirmez; MCP işlemlerine gerçek doğrulama eklemez.

Gözlemlenen değişim, eylemin nedensellik kanıtı değildir. Başka kullanıcı/process aynı zamanda değişiklik yapabilir. Gerçek tarayıcı ve masaüstü üzerinde canlı aksiyon, dış oyun kontrolü, ekran görüntüsü, arka plan olayları ve production yetkilendirme test edilmemiştir. Yerel Godot 4.8 fixture kendi hareketinin başlangıç/bitişini kaydeder; gerçek motorun 6 birimlik bildirilen hem 2B hem 3B AABB hareketi 5 eşiğinde başarılı ve 7 eşiğinde başarısız doğrulanmıştır. Tek gözleme bağlı geçici durumun daha sonra korunacağına dair iddia yoktur.

Test: `node --import tsx --test src/tests/action-verification.test.ts` ve tüm proje testleri. Testler sentetik yapısal gözlemlerle güvenlik sınırlarını denetler; gerçek eylem gerçekleştirmez.

### Açık host-application API koşulları

`application_visibility`, `application_enabled` ve `application_position_changed` ayrı izin kaynaklarıdır. Güvenilir host tarafından bağlanan `HostApplicationAdapter` API örneklerinde opak uygulama elemanı kimliği, aynı belge/görünüm ve paylaşım kapsamı, iki farklı revizyon kanıt referansı ve taze önce/sonra zaman penceresi gerekir. Yer değiştirme yalnız aynı uygulama-yerel frame, ölçek ve AABB boyutlarıyla ölçülür; ekran veya dünya projeksiyonu değildir. Referans hash'i imza değildir, host tarafından bildirilen durumu bağlar. Uygulama içinde gerçek eylemi yalnız açıkça yetkilendirilmiş host eyleyici sağlar; ürün kendi uygulama komutunu keşfetmez. Host fixture testi görünürlük ve konum değişimini doğrular, dış uygulama üzerinde otomasyon veya nedensellik kanıtı değildir.

## Chromium işaret kutusu / anahtar sonucu
`browser_checked` beklentisi, sadece mevcut Chromium CDP adaptörünün taze
AX (erişilebilirlik) gözlemlerindeki açık `checked` durumunu doğrular:

```ts
const check = verifyStructuralAction(before, after, {
  kind: "browser_checked",
  elementId: selectedCheckboxId,
  expected: true, // false: işaretin kaldırılması
}, hostOwnedActionWindow);
```

- `checkbox`, `switch`, `radio`, `menuitemcheckbox` ve
  `menuitemradio` dışındaki roller kabul edilmez.
- Aynı hedef, aynı tanımlı HTTP(S) origin ve belge kimliği, aynı opak
  `cdp:` öğe kimliği, aynı rol, iki taze ve hedefe referans veren
  yapısal gözlem gerekir. `checked` açıkça true/false olmalıdır;
  yalnızca checkbox türlerinde `mixed` geçerli üçüncü durumdur.
- `mixed` bir false varsayımı değildir; açık true/false geçişinin
  başlangıcı olabilir, ancak beklenen boolean sonuca eşit sayılmaz.
- Tekrarlı/çelişkili AX özellikleri, sayı/değer/metin benzeri checked
  alanları, kayıp öğe veya belirsiz kimlik başarı kanıtı oluşturmaz.
  Beklenen durum zaten sağlanmışsa `already_satisfied`, son durum
  açıkça aykırıysa `postcondition_not_met`, durum eksikse
  `state_unreported` döner.
- Host tarafından gözlemlenen AX durumu bağımsız imza veya nedensellik
  garantisi değildir. Etiket, form metni, screenshot veya ham içerik
  sonuçta bulunmaz. Başarılı/başarısız gözlem sonucu sadece digest
  biçiminde kanıt referansı taşır.

## Hedef düzeyinde Chromium visual viewport boyutu

Bir boş sayfada dahi AI kullanıcısının açıkça seçtiği tarayıcı hedefinin
`projectBrowserViewportSize(observation)` ile güncel visual viewport
boyutları okunabilir. İki taze yapı örneği ile exact boyut postcondition'ı
`verifyBrowserViewportSize` kontrol eder; hedef bir öğe olmak zorunda
değildir. Her ikisi de yerel environment SDK'dan dışa aktarılır.

```ts
const beforeSize = projectBrowserViewportSize(before);
const result = verifyBrowserViewportSize(before, after, {
  width: 900,
  height: 700,
}, hostOwnedActionWindow);
```

- Gözlem Chromium CDP'den gelmeli, `cssVisualViewport` türü ve açık
  ölçek raporu bulunmalı, tek `viewport:<environmentId>` çerçevesi
  sağ/aşağı eksenli CSS piksel, top-left ve ekran ofsetsiz olmalı.
  Layout viewport fallback ya da bilinmeyen scale başarı olarak sunulmaz.
- İki örneğin hedef, adaptör, canonical HTTP(S) origin ve belge kimliği
  aynı; visual viewport scale aynı; taze structural kanıt aynı hedefe
  referans vermeli. Yeniden kullanılan veya geçersiz zaman pencereli
  gözlemler, çapraz belge, farklı ölçek, farklı koordinat çerçevesi,
  çelişkili/eksik geometri veya kanıt reddedilir.
- Son boyut tam beklenen değer ve ilk boyut farklıysa `succeeded`;
  ilk ve son zaten aynı beklenen boyuttaysa `already_satisfied`, son
  boyut açıkça farklı ise `postcondition_not_met`.
- Sonuç CSS visual viewport boyutunu doğrular; fiziksel pencerenin
  yeniden boyutlandırıldığını, DPI veya browser zoom düzeyinin aynı
  kaldığını veya eylemin değişikliğe neden olduğunu kanıtlamaz.
  CDP visual viewport scale, cihaz piksel oranı değil.
- Saf readback yardımcılarıdır. Gözlem başlatmaz, izin vermez, işlem
  çalıştırmaz, dosya/ekran görüntüsü/metin okumaz ve ActionPolicy kaydını
  kendiliğinden tamamlamaz. Host gerekiyorsa ayrı, önceden izin verilmiş
  işlem için kendi doğrulama penceresini oluşturur; önce/sonra gözlemleri
  ayrı toplar. Geometri kutularının toplanması gerekmez
  (`geometryTargetIds: []`).
- Gerçek Chromium fixture'ı yalnız ayrı sentetik boş loopback sayfasını
  kullanır. Emulated visual viewport 800×600→900×700; yanlış beklenen
  değer başarısız, aynı boyut zaten sağlanmış, aynı-origin reload ise
  belge sınırını aştığından doğrulanamaz; fiziksel Windows pencere testi değil.

```sh
npm run build
UAP_VIEWPORT_SIZE_FIXTURE=1 CHROMIUM_EXECUTABLE_PATH=/trusted/path/chromium \
  node scripts/verified-viewport-browser-smoke.mjs
```

Yalnız açık atılabilir test bilgisayarı opt-in'iyle
`UAP_ISOLATED_CHROMIUM=1` sandbox dışı fixture çalıştırılabilir.

## Yerel oyun pause/resume postcondition'ı

Trusted host SDK `verifyGamePauseState(before, after, expectedPaused,
hostOwnedActionWindow)` açık pause boolean geçişini aynı yetkili world
API kanıtı üzerinden değerlendirir. Host producer tick ilerlemediyse yeni
işlem başarısı iddia edilmez; pause halinde aynı tick'in tekrar
okunabilmesi normaldir ve observation sample ID tek başına revision
geçişi değildir. Zaten beklenen durumdaysa unverified/already_satisfied.
Scope/world değişikliği, stale/ref/revision çelişkisi ve eksik bilgi için
unverified; yeni tick'li açıkça ters son durum failed. Başarı gözlenen
durum geçişidir, fiziksel doğrulama/eylemin neden olduğu geçiş imzası
değildir. Host-only saf helper; yeni game action control veya HTTP yok.
Kullanım ve gerçek disposable SceneTree fixture kanıtı:
[GAME_STATE_SDK_TR.md](GAME_STATE_SDK_TR.md).

## Oyun world destination postcondition'ı

Trusted-host SDK `verifyGameWorldDestination(before,after,expectation,
hostOwnedActionWindow)` farklı bir kontrol sunar: same-world 2D/3D
AABB minimum köşesi veya center anchor'ı, açık world coordinates ve
0–1000 world-unit finite Euclidean tolerance. Yeni ve sıralı game API
sample revision/kanıtı, aynı world/frame/entity/role/extent,
before tolerance dışında→after içinde ise başarı. Ters yönde hareket
veya tolerance dışı overshoot, displacement miktarı yeterli olsa da
failed. Already-at-target unverified, duplicate/stale tick veya evidence
unverified. Generic `world_position_changed[_2d]` aynen devam eder.
Yeni game executor/UI/HTTP yok; tam kullanım ve gerçek disposable
Godot destination fixture'ı için [GAME_STATE_SDK_TR.md](GAME_STATE_SDK_TR.md).
