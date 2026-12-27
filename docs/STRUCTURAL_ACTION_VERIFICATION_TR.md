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

## Sonuçlar

- `succeeded`: beklenen geçiş gerçekten iki açık gözlemde görülür.
- `failed`: taze son gözlem açıkça beklenen koşula aykırıdır. Bu, işlem hiç gerçekleşmedi veya sonradan gerçekleşemez demek değildir.
- `unverified`: görünürlük veya etkinlik önceden zaten istenen değerdeyse; eleman yoksa/kimliği belirsizse; zaman, kaynak, kapsam, çerçeve veya veri yetersizse.

Elemanın gözlemde bulunmaması, silindiğini veya gizlendiğini kanıtlamaz. Yapısal durum adaptörün raporladığı değerdir; gerçek piksel görünürlüğü, odak veya tıklanabilirlik iddiası değildir.

Başlangıç ve bitişten önce/sonra farklı gözlem kimlikleri, aynı adaptör ve ortam, aynı eleman kimliği/rolü, yapısal kanıtın gözlem saatine eşit olması ve 60 saniyelik sınırlı tazelik aralıkları gerekir. İşlemin başlangıcı ve bitişiyle aynı milisaniyedeki gözlemler, sıralaması kesinleşmediğinden doğrulanmaz. Bilinen sayfa origin değişikliği veya origin bilgisinin kaybolması da doğrulamayı engeller. Aynı origin bile navigasyon veya kimlik tekrar kullanımını dışlamaz; adaptör kimlik sürekliliğini sağlamalıdır.

Çıktı yalnızca durum, sabit bir gerekçe kodu ve başarılı/başarısız doğrulama için SHA-256 parmak izi içerir. Etiketler, özel form verisi, başlıklar, ham metadata/olay içeriği veya keyfi güven yüzdesi aktarmaz. Parmak izi eylem kimliği, zaman penceresi, kapsam, gözlem kimlikleri ve ilgili minimal yapısal gerçekleri bağlar. Bu bir **imza veya kalıcı kanıt deposu değildir**.

## Güvenlik sınırı ve kalan işler

SDK bir HTTP doğrulama servisi değildir. Uygulama geliştiricisi, mevcut oda/ajan izin denetimini ve ActionPolicy'yi ayrıca kullanmalıdır; eylem başladığında izin, bitişte gerçek adaptör gözlemi ve sonuç kaydı birlikte yetkili runtime tarafından yürütülmelidir. Kullanıcı tarafından gönderilmiş JSON gözlemi, eylem zamanı ya da rastgele evidenceRef güvenilir sayılmaz. Bu modül mevcut genel HTTP action-finish uç noktasını değiştirmez; MCP işlemlerine gerçek doğrulama eklemez.

Gözlemlenen değişim, eylemin nedensellik kanıtı değildir. Başka kullanıcı/process aynı zamanda değişiklik yapabilir. Gerçek tarayıcı ve masaüstü üzerinde canlı aksiyon, ekran görüntüsü, oyun/3B koordinatları, arka plan olayları ve production yetkilendirme test edilmemiştir. Tek gözleme bağlı geçici durumun daha sonra korunacağına dair iddia yoktur.

Test: `node --import tsx --test src/tests/action-verification.test.ts` ve tüm proje testleri. Testler sentetik yapısal gözlemlerle güvenlik sınırlarını denetler; gerçek eylem gerçekleştirmez.
