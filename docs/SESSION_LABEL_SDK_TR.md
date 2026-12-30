# Typed SDK ile başlatılmamış oturum adını düzenleme

Mevcut yerel `LocalRoomClient` istemcisinde iki açık yöntem vardır. Bunlar kullanıcı adına bir AI sağlayıcısı çağırmaz ve oturumun durumunu, mesajlaşma iznini, hesabını veya diğer üyelerin kaynaklarını değiştirmez. Sunucu, yalnızca kendi başlatılmamış (`created`) oturum kaydına ve oda/çalışma alanında owner/editor olan üyeye izin verir.

```ts
import type { LocalRoomClient, SessionLabel, LocalSessionLabelUpdateReceipt } from "universal-ai-platform/sdk";

async function rename(
  client: LocalRoomClient, roomId: string, sessionId: string, newName: string,
): Promise<LocalSessionLabelUpdateReceipt> {
  // Kullanıcı tarafından seçilen kesin oda ve oturum.
  const current: SessionLabel = await client.getSessionLabel(roomId, sessionId);
  return client.updateSessionLabel(roomId, sessionId, {
    expectedLabel: current.label,
    expectedUpdatedAt: current.updatedAt,
    label: newName,
  });
}
```

- `getSessionLabel(roomId, sessionId): Promise<SessionLabel>` tam kayıt kapsamını, kanonik ad ve zaman bilgisini doğrular.
- `updateSessionLabel(roomId, sessionId, input: SessionLabelUpdate)` seçilen önceki görünümü yeniden okur; ad veya zaman değişmişse hiçbir PATCH göndermeden `LocalRoomClientError("session_label_conflict")` verir. Sonra yalnızca bir açık PATCH yapar. Gerçek ad değişikliğinde yanıt zamanı önceki zamandan ileri olmalıdır; aynı ad değişikliği için bütün kayıt aynı kalmalıdır. Geçerli PATCH yanıtını bağımsız ikinci GET ile tüm alanlar aynı olacak şekilde doğrular.
- Yanıt `LocalSessionLabelUpdateReceipt`: `{roomId,sessionId,status:"verified",record:SessionLabel}` veya `{roomId,sessionId,status:"unknown",record:null}`.

`verified` yalnızca yerel metadata kaydının bağımsız GET ile doğrulandığını gösterir. `unknown` değişiklik başarısız oldu demek değildir; PATCH gerçekleşmiş olabilir. SDK otomatik retry, tahmin veya eski unscoped API'ye fallback yapmaz. Yeniden okumak ve kullanıcının yeni, açık işlemini beklemek gerekir. Kayıt doğrulanmış olsa bile başka cihazlara veya AI sağlayıcısına aktarıldığı anlamına gelmez.

İstemci ön okumadan önce tüm alanları, güvenli kimlikleri, kanonik ISO zamanı ve 120 UTF-16 birimlik başlık sınırını doğrular; çağıranın sonradan değiştirdiği nesne kullanılamaz. Bilinmeyen/gizli alanlar, getter, proxy, yinelenen JSON yanıt anahtarları, yanlış kapsam ve mevcut yerel Bearer/fingerprint yankısı reddedilir. Açık HTTP reddi (ör. 403, 404, 409) `LocalRoomClientError("http",status)` olarak bildirilir; sunucu hata metni veya kimlik bilgileri SDK'dan geçirilmez. Önceki okuma ağ hatası doğrudan bildirilir, belirsiz yazma/son okuma `unknown` döndürür.

Backend sözleşmesi için `SESSION_LABEL_TR.md` belgesine bakın.
