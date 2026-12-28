# Host içinde yapısal eylem doğrulama akışı

`src/environment/verified-action-runner.ts` yetkili yerel host için örnek bir orchestration katmanıdır; hiçbir gerçek fare/klavye/tarayıcı/uygulama eyleyicisini içermez. HTTP'de veya dış ağda yayınlanmaz. Testlerde yalnızca sahte eyleyici ve gerçek yerel InMemory ActionPolicy kullanılır.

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
- Terminal kaydı persiste edilemezse exception host'a döner; ikinci dispatch denenmez. SQLite başlangıçta kesintiye uğrayan RUNNING kayıtları UNVERIFIED olarak kurtarır (mevcut altyapı). Bu tur yalnızca gerçek InMemory politikayı ve sahte adapter'ı çalıştırmıştır.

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
