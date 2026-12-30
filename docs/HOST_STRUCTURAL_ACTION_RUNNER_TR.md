# Host içinde yapısal eylem doğrulama akışı

`src/environment/verified-action-runner.ts` yetkili yerel host için örnek bir orchestration katmanıdır; hiçbir gerçek fare/klavye/tarayıcı/uygulama eyleyicisini içermez. HTTP'de veya dış ağda yayınlanmaz. Otomatik testlerde sahte eyleyici ve gerçek yerel InMemory ActionPolicy kullanılır; ayrı isteğe bağlı sentetik host fixture gerçek Chromium CDP yapısal kanıtını doğrular.

## Sınırlar

- Host, güvenilir aktör kimliğini ve kendi kontrol ettiği adaptör/işlemi seçer. Dış istemciden gelen bir JavaScript callback, aktör kimliği, taklit gözlem veya izin kararı güvenilir değildir.
- `structuralActionResourceId(target)` adaptör, ortam, eleman ve beklenen yapısal koşulu deterministik SHA-256 kaynak kimliğiyle bağlar. `STRUCTURAL_ACTION_RESOURCE_TYPE = "structural_action"` ve host'a ait kesinlikli `operation` ile mevcut oda izin politikasında tanımlanır. İzin verilmesi başka bir işlemin otomatik yetkilendirildiği anlamına gelmez; genel wildcard izinler mevcut politikanın anlamını korur.
- `beginActionOnce` önce tekil eylem kaydını ayırır. Varsayılan ret, yanlış oda/ajan/aktör veya yeniden kullanılan idempotency key eyleyiciye ulaşmaz. Beklenen koşul değişirse aynı key ile farklı kaynak kimliği çakışır.
- İlk gözlem sadece kayıt RUNNING ise toplanır. Beklenen açık önceki durum yoksa (veya zaten sağlandıysa) işlem başlatılmaz.
- Yetki, önceki async gözlem tamamlandıktan sonra dispatch'in hemen öncesinde tekrar kontrol edilir. İlk gözlemden önce alınan süreç içi izin süreklilik parmak izi, ilgili grant geçmişi, oda rolü değişimi ve oturumun aktiflik sınıfını kapsar. Geçici deny/revoke veya viewer/yeniden editor geçişi ve failed/reconnect sonrası eski eylem yeni bir izinle canlanmaz. READY↔BUSY normal geçişi ve ilgisiz izin/üye değişiklikleri bunu bozmaz. Snapshot restore/SQLite rollback tüm bekleyen izin sürekliliğini güvenli biçimde geçersiz kılar. İptal, revocation ve süre sınırları dikkate alınır. Dispatch başladıktan sonraki exception, timeout veya iptal **UNVERIFIED**; tekrar dispatch yapılmaz. Eyleyici sinyali dikkate almazsa işlemin gerçekten durduğu söylenemez.
- Dispatch tamamlandığında yetki yeniden denetlenir; iptal edilmiş izinle ikinci gözlem alınmaz. İkinci gözlem toplanırken yetki kalkarsa sonuç ve referans yayınlanmaz.
- `verifyStructuralAction` yalnızca taze ve yapısal kanıta dayalı gözlem geçişini değerlendirir. SDK sonucu mevcut ActionPolicy kaydına `SUCCEEDED / FAILED / UNVERIFIED` ve yeterli kanıt varsa deterministik digest olarak yazılır. İşlemin gönderilmiş olması başarı değildir. Başka eşzamanlı süreçler de değişikliği oluşturabilir; nedensellik iddia edilmez.
- `world_position_changed_2d` ayrı kaynak kimliği gerektirir; yalnız açık 2B game-state SDK API örneği, doğrulanmış dünya kimliği, değişmemiş dünya çerçevesi ve artan tick ile değerlendirilir. Yanlış/karma veya ekran çerçevesi dispatch öncesi reddedilir.
- `world_position_changed` ayrı kaynak kimliği ile yetkilendirilir; 3B dünya kimliği ve kutu geçerli değilse dispatch yapılmaz. Bu koşulda açık host game-state-3d API gözlemi (artan gameTick) veya taze yapısal kanıt kabul edilir. Host yine gerçek eyleyiciyi sağlar; ürün motorlara kontrol komutu eklemez.
- Gözlem çağrısı `includeLabels: false, includePageTitle: false, includeVisualEvidence: false` ile yapılır. Önceki snapshot, adaptörün nesneleri sonradan değiştirmesine karşı gerekli minimal alanlara kopyalanır; kayıt ve loglarda ham gözlem metni, özel form değeri veya adaptör hata mesajı yoktur. Güvenilir host adaptörünün bu veri sınırlarına uyması gerekir.
- Terminal kaydı persiste edilemezse exception host'a döner; ikinci dispatch denenmez. SQLite başlangıçta kesintiye uğrayan RUNNING kayıtları UNVERIFIED olarak kurtarır (mevcut altyapı). Yerel doğrulama InMemory politikasıyla yapılır; gerçek dış eyleyici veya üretim ortamı garantisi değildir.

## Örnek (yalnızca yetkili host)

```ts
const target = {
  adapterId: "local-adapter",
  environmentId: "opaque-env",
  operation: "activate",
  expectation: { kind: "visibility", elementId: "opaque-node", expected: true },
} as const;

// Owner'ın var olan izin akışı structural_action için tam resourceId ve operation verir.
const resourceId = structuralActionResourceId(target);
const result = await runVerifiedStructuralAction(policy, trustedHostAdapter, {
  ...target,
  roomId, actorUserId, principalType, principalId,
  idempotencyKey: stableRequestKey,
  timeoutMs: 10_000,
  signal: cancellationSignal,
});
```

Host eyleyicisi iki yöntem sağlar: `observe(request, signal)` (yapısal read-only gözlem) ve `dispatch(target, signal)` (host tarafından izin verilen işlemin çağrısı). Bu modül kendi eylem tanımı, UI otomasyonu, ağ, komut satırı veya native işlem gerçekleştirmez; timeout JS event loop'unu bloke eden bir adaptörü kesemez. `dispatchAttempted` yalnızca host callback'inin çağrıldığını belirtir.

## Generic HTTP güvenlik sınırı

Mevcut generic HTTP action-authorize ve action-begin yolları `structural_action` kaynak türünü reddeder; action-finish ise istemci tarafından bu türün kayıtlarını tamamlamayı reddeder (MCP kaynak türü rezervasyonuna benzer). Sahip, ayrı izin uç noktasıyla yetki verebilir, ancak generic HTTP üzerinden host eylemi veya sahte sonuç üretemez. Host yalnızca kendi ürettiği doğrulama sonucunu kaydetmelidir. Bu kısıtlar gerçek yerel HTTP entegrasyon testinde doğrulanmıştır. Orchestrator hâlâ HTTP üzerinden çağrılamaz; genel başka kaynak türlerinin istemci bildirimli davranışı değişmedi. Native adaptörler, canlı tarayıcı, gerçek Windows/oyun işlemleri, üretim authentication/sandbox ve kalıcı kanıt deposu ayrı işlerdir.

## İsteğe bağlı gerçek Chromium yapısal doğrulama fixture'ı

`scripts/verified-action-browser-smoke.mjs` yalnız host'un kendi sentetik
loopback sayfasındaki tek düğme için ayrı izin verilen, sabit test callback'i
kullanır. Callback Playwright'ın gerçek Chromium mouse input'u ile düğmeye
tıklar; düğmenin kendi sabit yerel click handler'ı görünür konumu değiştirir
veya son durumda düğmeyi kaldırır. Callback doğrudan DOM stilini/varlığını
değiştirmez. Kullanıcıdan veya API'den JS, selector, hedef URL ya da komut
almaz; normal platforma genel bir eyleyici eklemez. Geometri bilgisi
gerçek Chromium'un read-only CDP adaptöründen, callback öncesi/sonrası
taze örneklerle gelir. Otomatik unit testler sahte eyleyici kullanmaya
devam eder; bu isteğe bağlı smoke ayrı bir sentetik gerçek CDP kanıtıdır.

Güvenilir ve yerel olarak kurulu Playwright ile Chromium ikilisini kullanın;
script çalıştırılan sürümleri rapora yazar. Depo kökünden çalıştırın:

~~~sh
npm run build
export PLAYWRIGHT_MODULE=/trusted/path/playwright/index.mjs
export CHROMIUM_EXECUTABLE_PATH=/trusted/path/chromium
node scripts/verified-action-browser-smoke.mjs
~~~

Varsayılan çalıştırma Chromium sandbox'ını zorunlu tutar. Yalnız ayrı ve
atılabilir test bilgisayarında, sistem Chromium sandbox yardımcısı düzgün
root sahipliğiyle kurulmamışsa açık `UAP_ISOLATED_CHROMIUM=1` opt-in'iyle
sandbox dışı sentetik fixture çalıştırılabilir; başarı çıktısı bu seçimi
`isolatedDisposableOptIn` alanında raporlar. Script araçları kendisi
indirmez, kişisel tarayıcı profilini açmaz ve sandbox hatasında otomatik
olarak sandbox dışına düşmez. Uygulama istekleri yalnız kendi
127.0.0.1 HTTP fixture ve loopback CDP portuna gider. Context sayfa
istekleri bu fixture dışında engellenir. Screenshot, görsel veri,
özel label ve title istenmez. Normal tarayıcı/host işletim sistemi
için ağ izolasyonu veya üretim yetkilendirme kanıtı değildir.

Kontrol edilen koşullar:

- Varsayılan ret ve beklenen minimum mesafesi farklı grant: sıfır gözlem,
  sıfır dispatch ve sıfır mouse input.
- Tam ayrı izin: tek Chromium mouse click'i sonrası gerçek CDP öncesi/sonrası
  düğme 170 CSS piksel yer değiştirir (beklenen en az 100); SUCCEEDED ve kanıt digest.
- Aynı idempotency key tekrarında ek callback veya gözlem yok.
- Host yalnız 10 piksel hareket ettirir, beklenen en az 100: FAILED
  ve gözlenmiş başarısız koşul digest.
- Callback sonrası izin kaldırılır: ikinci gözlem yok, UNVERIFIED,
  digest yok.
- Host kendi fixture düğmesini kaldırır: taze ikinci CDP örneğinde
  hedef bulunmaz; UNVERIFIED, digest yok.

Başarı çıktısı yalnız sentetik koşul adlarını, gözlem/callback
sayılarını, ölçülen sentetik CSS mesafesini ve digest var/yok bilgisini
içerir. Ham gözlem, URL, hedef/actor kimliği, özel label, gerçek kullanıcı
uygulaması veya ekran görüntüsü yazılmaz. Hata/engelde yalnız sabit
aşama kodu çıkar; başarılı yapısal kanıt iddia edilmez.

Bu yalnız sahip olunan sentetik fixture kanıtıdır.

29 Aralık birleşik yerel doğrulaması: Node 22.13.0 ve 24.24.0 üzerinde
gerçek Chromium click ve CDP önce/sonra kanıtı iki runtime içinde geçti.
Varsayılan ret ve yanlış grant 0 girdi/0 gözlem; izinli 170 CSS piksel
hareketinin digest sonucu succeeded; aynı idempotency key 0 ek girdi,
10 piksel yetersiz hareket failed; izin iptali ve hedef kaybı unverified.
Ayrı atılabilir cloud test bilgisayarında açık sandbox dışı opt-in kullanıldı,
normal sandbox varsayılanı değiştirilmedi. Fixture kaynakları kapatıldı.
Genel kullanıcı tarayıcısı, üretim eyleyici veya nedensellik garantisi değildir.

## Chromium işaretleme durumu
Host, aynı izin modeliyle `expectation: { kind: "browser_checked",
elementId, expected: true }` kullanabilir; boolean false için ayrı
kaynak/grant gerekir. Runner yalnızca Chromium adaptörünü kabul eder,
katalogdan seçilen opak öğe kimliği ve açık önkoşul gerekir; already
satisfied durumunda dispatch olmaz. Gözlemde kutu geometrisi istenmez,
etiketler/screenshot istenmez ve yalnız ilgili `checked` state
projeksiyonu işlenir. Eylem izin fencing'i, idempotency ve iptal
kontrolleri korunur. Yeni bir browser eyleyicisi veya HTTP API yoktur.

İsteğe bağlı `scripts/verified-checked-browser-smoke.mjs` kendi
atılabilir Chromium profili ve sentetik loopback checkbox üzerinde
sabit gerçek CDP mouse input'u kullanır (DOM/script değişikliği yok).
Sandbox varsayılan açık kalır; sadece ayrı atılabilir test bilgisayarında
izinli `UAP_ISOLATED_CHROMIUM=1` ile kapatılabilir.

```sh
npm run build
UAP_CHECKED_FIXTURE=1 CHROMIUM_EXECUTABLE_PATH=/trusted/path/chromium \
  node scripts/verified-checked-browser-smoke.mjs
```

Fixture; ayrı izin, gerçek false→true geçiş, tekrarda işlem yapılmaması,
already-satisfied iptali, ikinci gerçek tıklama sonrası izin iptalinin
sonuç kanıtını engellemesi ve özel veri aktarımının olmamasını doğrular.
Gerçek harici kullanıcı sayfası, Windows veya üretim hesabı değildir.

## Host oyun hedef koordinatı

Yerel güvenilen çalışma zamanı, yalnız açık izin verilmiş oyun adaptörü ve
önceden gözlenen opak oyuncu/nesne kimliği için mevcut runner'a şu
beklentiyi verebilir:

```ts
const expectation = {
  kind: "game_world_destination", dimension: "3d",
  elementId: selectedElementId, anchor: "aabb_center",
  x: 5, y: 3, z: 14, tolerance: 0.25,
} as const;
// Grant kaynağı yalnız aynı adaptör, ortam, öğe, boyut, anchor,
// x/y/z ve tolerans için structuralActionResourceId(target).
// operation mevcut ActionPolicy tarafından ayrıca eşleştirilir.
const result = await runVerifiedStructuralAction(policy, trustedHostAdapter, {
  ...authorizedActionInput, expectation,
});
```

2D için `dimension:"2d"` ve yalnız x/y kullanılır; z alanı kabul edilmez.
AABB min veya center ve 0–1000 dünya birimi tolerans açıkça belirtilir;
ekran/viewport koordinatı değildir. Varış hedefi veya tolerans değiştiğinde
ayrı grant gerekir; eski displacement grant kimlikleri değişmez.
Saf doğrulayıcı ile aynı katı oyun API sample/evidence, frame ve tick
kuralları kullanılır. Hedef zaten tolerans içindeyse hiç dispatch yapılmaz.
Aynı idempotency key tekrarında ikinci dispatch yoktur. İzin değişimi
önceki veya sonraki örnek sırasında gerçekleşirse sonuç güvenli biçimde
iptal edilir veya doğrulanamadı olarak kalır. Taze zaman aralığı kesin
değilse başarı sayılmaz; yanlış yön/overshoot başarısız gözlenen koşuldur.
Sonuç digest'i gözlenen varışı bağlar, nedensellik, güvenli yol veya fizik
motoru garantisi değildir.

Bu entegrasyon istemciye/game control API'si, komut, fiziksel oyun
eyleyicisi veya HTTP/MCP endpoint'i eklemez. Host kendi mevcut, ayrı
izinli güvenilen callback'ini verir; yalnız disposable GameStateAdapter
fixture ile runner lifecycle doğrulanmıştır. Fiziksel kullanıcı oyunu
ve gerçek AI hesabı test edilmemiştir.
