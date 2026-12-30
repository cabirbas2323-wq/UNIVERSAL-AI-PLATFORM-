# Bağlı AI için yerel TypeScript oda istemcisi

`LocalRoomClient`, Node.js üzerinde hazır oda kataloğunu, kullanıcının erişebildiği oda özetini ve oturumuna ait görev aktarımı sayfalarını okur. `instantiate` ve `moveCreatedSession` açıkça çağrıldıklarında birer POST isteği gönderir. Katalog okumak, istemciyi oluşturmak veya oda özetine bakmak bir POST tetiklemez.

İstemci yalnızca `http://127.0.0.1[:port]` veya `http://[::1][:port]` biçiminde doğrudan bir yerel dinleyiciye bağlanır. Kimliği açıkça seçin. Yerel bearer kipinde yalnızca `Authorization` başlığı, yalıtılmış geliştirme kipinde yalnızca `x-actor-user-id` gönderilir. Sunucu yetkiyi her istekte değerlendirir.

```ts
import { randomUUID } from "node:crypto";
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

## Açık yerel mesaj gönderimi ve geçmişi

`sendMessage` yalnız doğrudan çağrıldığında tek bir `POST /api/rooms/:roomId/messages` isteği gönderir. Gönderen oturum, alıcı oturum ve beklenen oda kimliği çağrıda açıkça belirtilir; sunucu seçilen oda kimliğini mesaj kaydedilmeden önce kesin olarak eşleştirir ve mevcut oturum sahipliği, aynı oda, iki oturumun mesajlaşma izni ve etkin durum kurallarını uygulamaya devam eder. Eski sunucularda kapsamlı uç yoktur; SDK eski, kapsamı belirsiz uca geri dönmez. Mesaj API'sinde idempotency anahtarı yoktur. İstemci otomatik tekrar denemez; yalnız tam olarak `201` ve istenen oda/oturum/peer/gövde ile eşleşen yanıtı başarı sayar. Zaman aşımı veya başka belirsiz sonuç sonrası yeniden gönderim yapmayın.

```ts
const message = await rooms.sendMessage({
  roomId: "room_from_authorized_overview",
  senderSessionId: "my_owned_session",
  recipientSessionId: "peer_session_in_same_room",
  body: "Kullanıcının açıkça seçtiği mesaj",
});

const latest = await rooms.listMessages("my_owned_session", { limit: 50 });
if (latest.nextBefore !== null) {
  const older = await rooms.listMessages("my_owned_session", {
    limit: 50,
    before: latest.nextBefore,
  });
}
```

Geçmiş yalnız belirtilen oturum sahibine açıktır. Sayfa boyutu 1–100 arasındadır; `before` imleci aynı oturumun geçmişinden alınmalıdır. Gelen sayfalarda her mesajın belirtilen oturuma ait olduğu, önceki imlecin dahil edilmediği ve kimliklerin yinelenmediği doğrulanır. Çakışan JSON alanları, beklenmedik HTTP durumları ve istemcinin kimlik anahtarı/özetiyle eşleşen içerik reddedilir. Çağıran taraf yetkili kaynaktan biliyorsa `expectedRoomId` ve `peerSessionId` de vererek sayfa yanıtını bu odaya ve eşe karşı sınırlandırabilir. Bu işlemler UAP içindeki yerel oturumlar arasındadır; insan kullanıcılarının P2P mesajlaşma özelliği ve Cloudflare aktarımıyla bağlantılı değildir. Mesaj gövdesini, alıcıyı ve göndereni uygulama/planner seçmez; çağıran taraf kullanıcı tarafından açıkça seçilmiş değerleri iletmelidir.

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

const selectedBody = "Onaylı medya listesini incele.";
const task = await rooms.offerHandoff("sender_session", {
  recipientSessionId: "recipient_session", body: selectedBody, idempotencyKey: "media-review-1",
});

// Alıcı oturum sahibi teklifi inceledikten ve ayrı olarak kabul ettikten sonra.
await peer.decideHandoff("recipient_session", task.taskId, { decision: "accept" });
// Bu ayrı çağrı, tam olarak seçilen içeriği alıcının ACP oturumuna gönderir.
// Aynı UUID ile yinelenen istek yeni bir ACP prompt başlatmaz.
const execution = await peer.runAcceptedHandoff("recipient_session", task.taskId, {
  expectedBody: selectedBody,
  clientRequestId: randomUUID(),
});
console.log(execution.taskId, execution.execution?.promptRunId, execution.result);
```

Görev teklifi hiçbir ajanı çağırmaz. Alıcı oturum sahibi kabul verdikten sonra yalnızca ayrı `runAcceptedHandoff` çağrısı, `expectedBody` ile birebir doğrulanan metni alıcının ACP oturumuna gönderir. Sonuç aynı `taskId` altında `result`, `execution.clientRequestId`, `execution.promptRunId` ve sağlayıcı `stopReason` ile saklanır. Belirsiz/başarısız provider çağrısı `unverified` olur ve otomatik tekrar çalıştırılmaz. Uzun sonuç 4.000 karakterde sınırlandırılır ve `resultTruncated` ile işaretlenir.

Devam eden işi alıcı sahibi `cancelHandoffExecution(sessionId, taskId)` ile iptal isteyebilir. Dönüşteki `verifiedCancelled: false` yalnız isteğin kuyruğa alındığını belirtir. Handoff ancak sağlayıcının prompt yanıtı `stopReason: "cancelled"` verirse `cancelled` olarak kaydedilir. Handoff veya izin iptali devam eden iş için ACP iptalini best-effort dener ve handoff sonucunu görünmez yapar; sağlayıcıya daha önce gönderilmiş içeriği geri alamaz. ACP stop çağrısı yerel sağlayıcı sürecinin kapanmasını bekler. Bu akış bir UAP planlayıcısı veya kullanıcı onayı olmadan prompt oluşturmaz.

`setMessaging`, görev teklifi ve karar ayrı çağrılardır. İki taraf da mesajlaşmaya izin vermelidir. Kullanıcının erişimi ya da onayı eksikse `error.status === 403` durumunu ele alın. Revizyon değiştiğinde, karar mevcut durumla uyuşmadığında veya tekrar anahtarı çakıştığında `error.status === 409` durumunda güncel kaydı inceleyin. İstemci beklenmeyen yanıt alanlarını, istekle uyuşmayan dönüş kimliklerini ve bearer anahtarını yansıtan yanıtları reddeder. MCP öneri yanıtı oda ve sunucu kimliğini tekrar etmez. Kapsamı istek yolu ve sunucunun erişim denetimi belirler.

## Yerel MCP sunucusunu açıkça kaydetmek

`registerMcpServer(roomId, input)` yalnızca kullanıcı güvenilir, önceden yerelde kurulmuş bir MCP stdio çalıştırıcısını seçip gerçek yerel süreç başlatmayı kabul ettiğinde çağrılır. Bu işlem yalnızca keşif değildir: yerel süreç başlatır, MCP bağlantısını kurar ve ilk araç kataloğunu okur. Oda sahibi ve mevcut yerel süreç operatörü yetkilendirmesi sunucuda değişmeden uygulanır.

```ts
const registration = await rooms.registerMcpServer("user_selected_room", {
  confirmLocalProcessStart: true,
  name: "Yerel araç",
  command: trustedAbsoluteExecutablePath,
  args: userApprovedArguments,
  envKeys: ["USER_APPROVED_ENV_NAME"],
});
```

Mutlak, bu işletim sistemine uygun çalıştırıcı yolu ve varsa çalışma alanına göreli dizin açıkça kullanıcı tarafından seçilir. SDK kurulum yapmaz, kimlik bilgisi değerlerini göndermez, izin vermez veya araç çağırmaz. `envKeys` yalnız değişken adlarıdır; komut, ad veya argümanlara sır yazmayın. Yerel süreç işletim sistemi hesabının yetkileriyle çalışır; bu bir işletim sistemi sandbox'ı değildir.

`verified`, 201 yanıtındaki yeni sunucu kimliği ve bağlı yapılandırmanın aynı oda kayıtlarında ayrıca okunarak doğrulandığını belirtir. Çalışma dizininin sunucuda gerçek çözümü ve işletim sistemi izinleri sunucuya aittir; bu doğrulama dış hizmet, kimlik bilgisi veya araç sonucu garantisi değildir. Makbuz yalnızca oda/sunucu kimliği, durum ve araç sayısı içerir; ham yollar, komut, argümanlar, ortam değişkenleri ve sunucu bilgileri makbuza aktarılmaz. 401/403 yetki reddidir. Başlatma veya sonraki okuma belirsiz kaldığında `unknown` döner; süreç çalışıyor olabilir. Önce oda kayıtlarını açıkça inceleyin; hiçbir durumda otomatik yeniden kayıt göndermeyin.

## Kayıtlı MCP araçları için açık çağrı

`listMcpServers(roomId)` erişebildiğiniz odadaki sunucuların kısa özetini verir. Sunucu sahibi için API yanıtında bulunabilen çalıştırma komutu, argümanlar, çalışma dizini ve ortam değişkeni adları istemci sonucuna geçirilmez. `readMcpCatalog(roomId, serverId)` kayıtlı sunucudan araç adlarını ve katalog revizyonunu okur. Araç açıklamaları ve ham şemalar özet dışında kalır. Argüman sözleşmesini önceden onaylanmış araç tanımından alın.

```ts
const servers = await rooms.listMcpServers("room_from_overview");
const serverId = "user_selected_registered_server";
const catalog = await rooms.readMcpCatalog("room_from_overview", serverId);

// Yalnızca kullanıcı bu aracı ve argümanları seçip çağrıyı onayladığında.
const outcome = await rooms.callMcpTool("room_from_overview", serverId, "approved_tool", {
  sessionId: "authorized_session",
  expectedCatalogRevision: catalog.catalogRevision,
  idempotencyKey: "unique-key-for-this-intent",
  arguments: { text: "onaylanmış girdi" },
});
```

Çağrı, kayıtlı ve bağlı bir sunucu ile o odadaki çağırana ait yetkili bir oturum gerektirir. Tek başına araç çağrısı sunucu kaydetmez, süreç başlatmaz veya izin vermez. Argüman sınırı sunucuyla uyumlu olarak 64.000 bayttır. Araç sonucu için üst sınır 128.000 bayttır ve ham çıktı loglanmaz.

HTTP 200, işlemin doğrulandığı anlamına gelmez. İstemci, erişim denetiminden geçen çıktıyı `outcome: "unverified"` ve `verified: false` ile sunar. Aracın kendi hata sonucu `outcome: "failed"` döner. 403 durumunda izinleri inceleyin. 409 durumunda katalog revizyonu değişmiş veya tekrar anahtarı kullanılmış olabilir. Yeniden çağrı göndermeden önce katalog ve işlemin durumunu inceleyin. SDK otomatik yeniden deneme yapmaz. Katalog API'si oda ve sunucu kimliğini yanıtta tekrarlamaz; kapsam mevcut yetkilendirilmiş istek yoluyla belirlenir.

## Kullanıcının yerel ACP oturumu

`listAcpProviders()` yerel sunucunun tanıdığı profil kimliklerini gösterir. Bir profilin listelenmesi, CLI'nin kurulu veya hesabın oturum açmış olduğunu doğrulamaz. Kullanıcı oda, sağlayıcı ve etiketi açıkça seçtikten sonra `startAcpSession(roomId, provider, label)` çağrılır. Sunucuya kurulum, çalışma dizini ve kimlik bilgisi devri talebi gönderilmez. SDK, süreç kimliğini, başlatma komutunu, çalışma yolunu ve sağlayıcı oturum kimliğini sonuç dışında bırakır. Daha önce oluşturulmuş veya başka odaya taşınmış CREATED yapılandırmayı açıkça başlatmak için `startExistingAcpSession(sessionId)` kullanılır. Yalnız o anki oturum sahibi/oda operatörü ve yerel süreç yetkisiyle yeni sağlayıcı oturumu açılır; eski STOPPED/FAILED kimliği, eski bağlamı veya izinleri yeniden canlandırılmaz.

```ts
import { randomUUID } from "node:crypto";

const profiles = await rooms.listAcpProviders();
// Kullanıcı bu oda ve profili seçtikten sonra.
const session = await rooms.startAcpSession("authorized_room", "gemini", "Yerel inceleme");

// Kullanıcı istemi açıkça gönderdiğinde.
const requestId = randomUUID();
const pending = rooms.promptAcpSession(session.sessionId, {
  text: "Onaylanan yerel girdiyi incele.",
  clientRequestId: requestId,
  timeoutMs: 120_000,
});

// Ayrı, açık bir kullanıcı iptal eyleminde.
const active = await rooms.activeAcpPrompt(session.sessionId, requestId);
if (active) await rooms.cancelAcpPrompt(session.sessionId, active.promptRunId);
const result = await pending;

// Ayrı, açık bir kullanıcı sonlandırma eyleminde.
await rooms.stopAcpSession(session.sessionId);
```

İptal çağrısının kabul edilmesi, iptalin doğrulandığı anlamına gelmez. Son istem yanıtındaki `stopReason` değerini kontrol edin. İstem kimliği aktif çalışmayı eşleştirmek içindir. Tamamlanmış bir istemin tekrarını önleyen idempotency anahtarı değildir. Aynı oturum meşgulse veya iptal edilen istem artık etkin değilse sunucu 409 döndürür. İstem zaman aşımı, sağlayıcı işlemini otomatik iptal etmez.

`listAcpEvents(sessionId, sinceSequence)` son yerel olayların sırasını, zamanını ve türünü verir. Ham olay yükü döndürülmez. İmleç, saklanan en eski olaydan daha eskiyse arada olaylar atlanabilir. `listAcpPermissions(sessionId)` bekleyen seçenekleri yalnızca okur. Ham araç girdisi ve dosya yolları sonuca geçirilmez. Karar vermek için kullanıcının seçimini ayrı bir çağrıyla gönderin. Olaylar ve aktif istem yanıtları oturum ID'sini tekrarlamadığından, bu okumaların kapsamını istek yolu ve sunucunun oturum sahipliği denetimi belirler.

## ACP izin kararı ve oda denetimi

`listAcpPermissions(sessionId)` bekleyen istek ve tek seferlik seçenek kimliklerini gösterir. Kullanıcı görünür bir seçeneğe açıkça karar verdikten sonra aynı oturum ve izin isteği kimlikleriyle çağırın.

```ts
// Seçenek kimliğini kullanıcının az önce seçtiği bekleyen istekten alın.
const receipt = await rooms.decideAcpPermission(sessionId, permissionId, {
  decision: "allow-once",
  optionId: userSelectedOptionId,
});
// Kullanıcı reddederse "reject-once" ve seçilen ret seçeneğinin kimliği gönderilir.
// İsteği seçeneksiz kapatmak için { decision: "cancel" } kullanılır.
```

SDK seçeneğin tekil ve istenen türde olduğunu, isteğin o oturumda beklediğini ve aktif isteme erişimin sürdüğünü kontrol eder. Geçerli seçenek bulunamazsa yerel 409 dönebilir. İstek doğrulamadan sonra sona ererse sunucu 404 döndürebilir. Oda yetkisi kaybolduğunda 403 döner. `recorded` yalnızca kararın kaydedildiğini bildirir. Araç veya istem sonucu ayrı yanıtla gelir. Kalıcı izin seçeneği yoktur.

Oda sahibi `readRoomAudit(roomId, limit)` ile son 1–100 olayı okuyabilir. `observedActions`, bu penceredeki işlem kimlikleri için gözlenen son durumu gösterir. Bağımsız ve eksiksiz işlem listesi API'si bulunmadığından pencere dışında kalan işlemler bu özette görünmeyebilir. Aktör kimlikleri, ham ayrıntılar, kaynak ve kanıt yolları ile tekrar anahtarları sonuca dahil edilmez.


### MCP katalog güncelliği

Kayıtlı MCP sunucusu ilk bağlandığında araç kataloğu okunur. Sonraki
tools/list_changed bildirimi katalog revizyonunu hemen geçersiz kılar fakat
boşta otomatik tools/list isteği üretmez. listMcpServers çıktısında
catalogStale: true varsa toolCount son doğrulanan sayıdır, güncel araç
listesi değildir. readMcpCatalog veya araç çağrısının yetkili ön kontrolü
gerekli olduğunda yeniler; eşzamanlı okumalar tek bounded keşfi paylaşır.
Yeni revizyon, eski revizyona bağlı çağrıları dispatch öncesi reddeder.
Bu davranış araç erişimi veya izin vermez; uygulanan işlemin sonucunu
doğrulamaz. Bir sunucu sürekli katalog bildirimi yaparsa, aktif keşif de
sınırlı deneme sonrası güvenli şekilde başarısız olur.

## Çalışma alanı ve başlatılmamış ajanları hazırlama

```ts
import { LocalRoomClient } from "universal-ai-platform/sdk";

const token = process.env.UAP_LOCAL_ROOM_TOKEN;
if (!token) throw new Error("Yerel bearer anahtarı gerekli.");
const rooms = new LocalRoomClient({
  baseUrl: "http://127.0.0.1:3000",
  auth: { mode: "bearer", token },
});

// Kullanıcının açıkça seçtiği kurulum.
const workspace = await rooms.createWorkspace("Film incelemesi");
const custom = await rooms.createRoom(workspace.workspaceId, "İnceleme");
const templated = await rooms.instantiate(workspace.workspaceId, "video-editing@1", {
  roomKeys: ["assets"], idempotencyKey: "film-varliklari-1",
});

const reviewer = await rooms.createSessionConfiguration(custom.roomId, "gemini", "İnceleyen");
await rooms.createSessionConfiguration(custom.roomId, "codex", "Bağımsız kontrol");
await rooms.createSessionConfiguration(templated.rooms[0].roomId, "gemini", "Varlık incelemesi");

// Kullanıcı belirli bir CREATED kaydını başlatmayı ayrıca seçtiğinde.
await rooms.startExistingAcpSession(reviewer.sessionId);
```

`listWorkspaces()`, `listRooms(workspaceId)` ve `listRoomSessions(roomId)` yalnızca erişilebilen kayıtları gösterir. Çalışma alanı veya oda listesi kendi rolünüzü gösterir. Oturum özeti kimlik, oda, sağlayıcı, etiket ve kayıtlı durum alanlarıyla sınırlıdır. Liste başına 1.000 kayıt ve tüm SDK yanıtları için 2 MiB sınırı uygulanır. Büyük oda listelerinde sayfalı `roomOverview` kullanılabilir. Her görünür oda satırında `taskCount` ve `completedTaskCount` yalnız yerel manuel kontrol listesi sayımlarıdır (0–100, tamamlanan ≤ toplam); başlık, kişisel not, AI görevi veya proje ilerlemesi açıklanmaz. Arayüz, tüm görünür oda sayfaları doğrulanmamışsa oran göstermez. Oturum örneğinin kesilmesi, tam oda kapsamındaki manuel görev sayımını geçersiz kılmaz. Bu genişletilmiş sözleşme aynı sürüm yerel sunucu gerektirir.

Yeni oluşturma yöntemleri sunucunun `201` yanıtını, seçilen kapsamı ve oluşturulan kaydın kimliğini doğrular. SDK yeni oluşturma isteğini otomatik tekrar göndermez. Bağlantı kesilirse tekrar oluşturmadan önce ilgili listeyi kontrol edin. Yeni oturum yapılandırması `CREATED` durumunda ve mesajlaşma kapalı olarak kaydedilir. Kurulum araç izni vermez ve sağlayıcı süreci başlatmaz. Açık başlatma çağrısı mevcut sunucu kurallarına tabidir. Yerel bearer kipinde süreç başlatmak için platform sahibi ve ilgili odada yetkili oturum sahibi olmak gerekir.


Oda oturum listesi oda üyelerine yalnız yapılandırma kimliği, sağlayıcı,
durum ve kendi kaydı olup olmadığı (ownedBySelf) bilgisini verir. Etiket
yalnız çağıranın kendi oturumunda döndürülür. Başka sahibin etiketi,
hesap kimliği, prompt geçmişi ve kimlik bilgileri SDK projeksiyonunda
gösterilmez. SDK yeni /api/rooms/:roomId/session-summaries rotasını kullanır; güvenli projeksiyon HTTP yanıtından önce yapılır. Mevcut eski /sessions listesi yerel dashboard uyumluluğu için değişmedi.

## Bir MCP aracına süreli, kesin oturum izni

Oda sahibi kayıtlı sunucunun kataloğunu ve revizyonunu inceler. Seçilen izin yalnızca belirtilen oda, oturum, MCP sunucusu ve araç için `call` işlemini kapsar.

```ts
const scope = { roomId, serverId, toolName: "approved_tool", sessionId };
const catalog = await rooms.readMcpCatalog(roomId, serverId);
const current = await rooms.listMcpPermissions(scope);

// Kullanıcı etkiyi ve süreyi açıkça seçtiğinde.
const receipt = await rooms.decideMcpPermission(scope, {
  effect: "allow", // Kullanıcı reddetmeyi seçerse "deny".
  expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  expectedCatalogRevision: catalog.catalogRevision,
});

// Kullanıcı bu kesin kaydı kaldırmayı seçtiğinde.
await rooms.revokeMcpPermission(scope, receipt.grant.grantId);
```

İzin seçimi en fazla 24 saat için geçerlidir. Sunucu katalog revizyonunu ve oda yetkisini kayıt yazılmadan hemen önce kontrol eder. Revizyon eskiyse veya aynı etki için farklı süreli bir kayıt hâlâ etkinse 409 döner. Liste son 100 kesin kapsam kaydını gösterir. Sunucu kaldırılmış olsa bile geçmiş izinler listelenebilir ve kaldırılabilir. Oda sahibi dışındaki kullanıcılar bu izin yönetimi yöntemlerini kullanamaz.

İzin kararı ayrı bir işlemdir. Aracı başlatmak için oturum sahibinin açık `callMcpTool` çağrısı ve yürütme anında geçerli izin gerekir. İzin kaydı, aracın veya çıktının doğrulandığı anlamına gelmez. İzin yazılırken revizyon denetlenir. Yazılan kayıt süre dolana veya kaldırılana kadar kesin araç adına bağlıdır. Sonraki revizyon değişikliğinde kataloğu ve mevcut izni yeniden inceleyin.


Exact MCP izin yazımı, katalog beklerken oda sahibi veya hedef oturumun
rol/aktiflik sürekliliği değişirse (geçici düşürme ve tekrar verme dahil)
reddedilir. FAILED/STOPPED oturumlar için yeni izin kararı yazılmaz; eski
exact kayıtları inceleme ve kaldırma mevcut yetkiyle yapılabilir. Yeni
karar, katalog değişirse otomatik iptal edilmez; yeni çağrı öncesi katalog
ve izni yeniden inceleyin.

### Yerel oda üyesini tamamen kaldırma

`await rooms.removeRoomMember(roomId, actorId)` yalnız odanın sahibi tarafından seçilmiş yerel oda üyesi için açık bir DELETE isteğidir. Çalışma alanı üyeliğini, hesabı, başka odaları veya önceden paylaşılmış özel geçmişi silmez; oda sahibi kendini kaldıramaz. SQLite v2'de üyelik satırının silinmesi, hedef oturumların mesaj onayının geri alınması ve o oda/üye ile eski oturumlarına ait mevcut eylem izinlerinin iptali aynı transaction içindedir. Henüz çalıştırılmamış CREATED yapılandırmaları da aynı committe terminal STOPPED yapılır; süreç temizliği öncesinde runtime çökse bile eski kimlik yeniden başlatılamaz. Canlı süreçlerin durumu yalnız doğrulanmış runtime kapanışıyla tamamlanır. Geçici kaldırıp yeniden ekleme, eski izinleri, handoff verisini, bekleyen eylem sonucunu veya ACP resume yetkisini canlandırmaz.

Gerçek üyelik silmesinde oda sahibinin erişebildiği `room.member_removed` denetim olayı aynı transaction içinde kaydedilir. Yalnız seçili yerel üye kimliği, işlemi yapan aktör ve zaman vardır; tekrar temizlik veya rollback yeni silme olayı oluşturmaz, olay süreç temizliğinin doğrulandığını iddia etmez. Runtime yalnız eski hedef oturumları durdurur. `verified` sonucu yerel üyeliğin yokluğunun ve runtime durdurma işlemlerinin doğrulandığını belirtir. `cleanup_unverified` sonucunda üyelik kaldırılmış olabilir fakat süreç kapatması doğrulanmamıştır; sahibi aynı üyeyi açıkça kaldırmayı tekrar isteyebilir (otomatik retry yok). Bekleyen yerel cleanup süresince yeniden ekleme engellenir. Yeniden eklenen kullanıcı yeni görev için ayrı olarak izin alır. Eski özel mesaj geçmişi yalnız eski oturum sahibince okunmaya devam eder; daha önce paylaşılan verilerin geri alınması, dış eylemlerin geri çevrilmesi, çöken runtime tarafından yetim bırakılmış harici süreçlerin veya Cloudflare/P2P üyeliğinin silinmesi garanti edilmez.

### Boş oda şablonu kopyalama

`cloneEmptyRoom(workspaceId, sourceRoomId, name, { operationId? })` seçilen kaynak odayı ve çalışma alanını açıkça ister. İstemci önce çalışma alanı yazma rolünü, kaynak oda sahipliğini ve kaynak türünün katalogdaki sürümlü kimliğini okur. Sunucu yetkiyi yeniden denetler. İşlem kimliği verilmezse istemci `room_` önekli UUID kimliği üretir; verilirse yalnız tam biçim `room_<32 küçük hex karakter>` kabul edilir.

Önceden kullanılmış işlem/oda kimliği yeni kopya sayılmaz ve açık 409 verir. Tek POST yapılır. Herhangi bir belirsiz yanıt sonrası aynı isteği yeniden göndermek yerine, aynı kimlik için yalnız yetkili çalışma alanı oda listesi okunur. Başarı ancak yeni oda kimliği/işlem kimliği, kaynak çalışma alanı, istemci sahibi, ad ve katalogda doğrulanan tür tam eşleşirse ve kaynak/workspace yetkisi hâlâ geçerliyse bildirilir. Eşleşme veya güncel yetki doğrulanamazsa `{ status: "unverified", room: null }` döner. Açık HTTP yetki/istek reddi `LocalRoomClientError` olarak iletilir.

Bu akış yalnız boş oda oluşturur. Oturum, hesap, profil/talimat, repo, eklenti, üye, izin veya diğer oda verileri istemciye taşınmaz. Başlatıcı, scheduler veya oda koordinatörü değildir.

```ts
const clone = await rooms.cloneEmptyRoom("ws_selected", "room_selected", "Yeni boş oda");
if (clone.status === "verified") console.log(clone.room.roomId);
```
