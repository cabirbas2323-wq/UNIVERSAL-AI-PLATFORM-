# Bağlı AI için yerel TypeScript oda istemcisi

`LocalRoomClient`, Node.js üzerinde hazır oda kataloğunu, kullanıcının erişebildiği oda özetini ve oturumuna ait görev aktarımı sayfalarını okur. `instantiate` ve `moveCreatedSession` açıkça çağrıldıklarında birer POST isteği gönderir. Katalog okumak, istemciyi oluşturmak veya oda özetine bakmak bir POST tetiklemez.

İstemci yalnızca `http://127.0.0.1[:port]` veya `http://[::1][:port]` biçiminde doğrudan bir yerel dinleyiciye bağlanır. Kimliği açıkça seçin. Yerel bearer kipinde yalnızca `Authorization` başlığı, yalıtılmış geliştirme kipinde yalnızca `x-actor-user-id` gönderilir. Sunucu yetkiyi her istekte değerlendirir.

```ts
import { LocalRoomClient } from "./dist/sdk/local-room-client.js";

const token = process.env.UAP_LOCAL_ROOM_TOKEN;
if (!token) throw new Error("Yerel bearer anahtarı gerekli.");
const rooms = new LocalRoomClient({
  baseUrl: "http://127.0.0.1:3000",
  auth: { mode: "bearer", token },
  timeoutMs: 5_000,
});

// Okuma. Oda anahtarlarını katalogdan, mevcut ID'leri yetkili özetten alın.
const catalog = await rooms.listTemplates();
const overview = await rooms.roomOverview("ws_default");

// Kullanıcı seçili odaların oluşturulmasını açıkça istediğinde çağırın.
await rooms.instantiate("ws_default", "video-editing@1", {
  roomKeys: ["assets", "review"],
  idempotencyKey: "duzenleme-oturumu-1",
});

// Kullanıcı belirli CREATED oturumunu taşımayı açıkça istediğinde çağırın.
await rooms.moveCreatedSession("session_from_overview", "room_from_overview");

// Oturum sahibinin gelen görev tekliflerini sayfalayın.
const filter = { direction: "received", state: "offered", limit: 10 } as const;
const page = await rooms.listHandoffs("session_from_overview", filter);
if (page.nextOffset !== null) {
  await rooms.listHandoffs("session_from_overview", { ...filter, offset: page.nextOffset });
}
```

Örneği kendi oda ve oturum kimliklerinizle uyarlayın. İlk iki okuma yeni oda veya oturum oluşturmaz. Oda oluşturma yetki vermez, ajan başlatmaz ve kaynak bağlamaz. Taşıma, kaynak CREATED oturumunu kapatıp yeni kimlikle hedefte başlatılmamış bir oturum kaydı oluşturur. Önce yetkili özette sonucu kontrol edin, özellikle POST zaman aşımına uğradıysa ilk isteğin sunucuda tamamlanmış olması mümkündür. İstemci otomatik tekrar deneme yapmaz.

Yanıt gövdesi en fazla 2 MiB olabilir. Bağlantı ve gövde okuması aynı zaman aşımına tabidir. Yönlendirmeler ve geçersiz yanıtlar reddedilir. `LocalRoomClientError` sabit bir `code` ve varsa HTTP `status` değeri sunar. Kimlik bilgisi, sunucu hata gövdesi ve yönlendirme adresi hata metnine eklenmez. Özet yerel oturum durumunu gösterir. Canlı sağlayıcı sağlığı ayrıca doğrulanmalıdır.

## Öneriden görev aktarımına

`recommendTemplates(workspaceId, { tools, resources })` kullanıcının beyan ettiği yetenekleri katalogla eşleştirir. `recommendMcpTemplates(roomId, serverId, { declarations, resources, expectedCatalogRevision })` yetkili odadaki kayıtlı MCP kataloğunu inceler. Dönen `catalogRevision` daha sonraki incelemeyi aynı revizyona sabitlemek için kullanılabilir. `permissionReview` ayrı izin değerlendirmesi gerektiren tahminleri gösterir. Bir izin verildiğini veya bir aracın çalıştırıldığını bildirmez.

```ts
const suggestions = await rooms.recommendTemplates("ws_default", {
  tools: [{ toolId: "editor", capabilities: ["media.read"] }],
});

const review = await rooms.recommendMcpTemplates("catalog_room", "registered_server", {
  declarations: [{ toolName: "inspect_media", capabilities: ["media.inspect"] }],
});

// Önerileri kullanıcı inceleyip oda ve oturumları hazırladıktan sonra.
// rooms ve peer, ayrı oturum sahiplerinin kimlikleriyle kurulmuş istemcilerdir.
await rooms.setMessaging("sender_session", true);
await peer.setMessaging("recipient_session", true);

const task = await rooms.offerHandoff("sender_session", {
  recipientSessionId: "recipient_session", body: "Onaylı medya listesini incele.", idempotencyKey: "media-review-1",
});

// Alıcı, görevi inceleyip açıkça kabul ettikten sonra.
await peer.decideHandoff("recipient_session", task.taskId, { decision: "accept" });
// Sonuç hazır olduğunda.
await peer.decideHandoff("recipient_session", task.taskId, { decision: "complete", result: "Liste incelendi." });
```

`setMessaging`, görev teklifi ve karar ayrı çağrılardır. İki taraf da mesajlaşmaya izin vermelidir. Kullanıcının erişimi ya da onayı eksikse `error.status === 403` durumunu ele alın. Revizyon değiştiğinde, karar mevcut durumla uyuşmadığında veya tekrar anahtarı çakıştığında `error.status === 409` durumunda güncel kaydı inceleyin. İstemci beklenmeyen yanıt alanlarını, istekle uyuşmayan dönüş kimliklerini ve bearer anahtarını yansıtan yanıtları reddeder. MCP öneri yanıtı oda ve sunucu kimliğini tekrar etmez. Kapsamı istek yolu ve sunucunun erişim denetimi belirler.
