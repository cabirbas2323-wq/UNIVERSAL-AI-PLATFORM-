# UAP birleşik geliştirme planı ve kabul durumu

UAP, kullanıcının kendi cihazında ve hesabında çalışan AI'yı, izinli gözlem ve işbirliği aracılığıyla destekler. Tasarım kaynağı [ürün vizyonu](PROJECT_VISION_TR.md).

## Öncelikler ve yapılan çalışma

| Alan | Bu sürümde doğrulanan | Sonraki kabul koşulu |
| --- | --- | --- |
| Birleşik taban | Doğrulanmış v1 ortak atası üzerinden bire bir Dot v3 ve Sol dalları üç yönlü birleşti. Dot’un ACP değişiklikleri ile Sol’un Bedrock ve diğer oyun SDK’ları korundu. | Ürünün açılış, taşıma ve yükseltme süreçlerini dağıtım ortamlarında doğrula. |
| Şirket, oda, BYO ACP | Sahip/oda/sağlayıcı/çalışma dizini denetimli session/load, açık CREATED yapılandırma başlatma ve taşıma, izinli yerel görev teklifi, kabul/ret, sonuç ve geri çekme. 50 eşzamanlı mock ACP; Windows synthetic npm shim ve bilinen Windows canlı parent/helper cleanup testleri. Oda/ajan izinleri çağrı sırasında yeniden denetleniyor. | Yerel hesap sahibiyle üç gerçek sağlayıcıyı doğrula. Sağlayıcı sürümü ve tarihli uyum matrisi oluştur. |
| P2P / sinyalleşme | Oda/davet/expiry/owner close. Gerçek yerel Chromium + Workerd SQLite DO ile üç bağımsız şifreli çift ve TLS relay-only; ayrıca opt-in browser peer SDK, gerçek selected host–host, mixed host–relay ve relay–relay TLS. UI'da host-only varsayılan, açık direct-preferred / relay-only TLS TURN + direct mode optional STUN, local-only credential saklama, temizlenmiş seçili ICE yolu tanısı ve oda sahibi için sabit grup ICE politikası. Worker mesaj/sonuç/credential taşımaz; kısa ömürlü sinyal. | 30 Aralık yerel gerçek Chromium + Workerd + coturn TLS ile normal çift/grup, seçilen gerçek relay yolu, açık UTC bitiş, doğrudan yol seçilmiş olsa bile yapılandırılmış TURN süresinde yerel kapanış sınandı. Sekiz gerçek yerel RTC ucu kapandı; mesajlar sinyalleşmeye gitmedi. İki ayrı fiziksel cihaz, gerçek NAT/WAN, canlı Cloudflare ve uzak TURN sağlayıcısı; doğrudan bağlantı gerçekten kaybedildikten sonraki otomatik fallback/reconnect ayrı kabul testi. Yerel proof dış servis veya üretim garantisi değildir. |
| MCP / hazır oda | Katalog/izin/açık oda onayı, tekrar çağrı engeli ve sınırlı öneriler. Bildirim kataloğu stale yapar; boşta tekrar keşif yapmaz. İstemcinin gözden geçirdiği katalog revizyonu geçersizse çalıştırmadan 409. Yedi oda şablonunun SQLite v2 ile scope ve TTL bounded yeniden başlatma retry. | Üretim eklenti dağıtımı, özel OS hizmet hesabı ve dış uygulamalara daha geniş SDK entegrasyonu. |
| Ortam ve doğrulama | Godot 2B/3B, Luanti, Minecraft, Unity ve Roblox SDK girdileri birleşti. Node tarafında koordinat/olay/izinli kanıt, sonuç doğrulama ve UAP bağlam regresyonları. | Gerçek native Windows UIA kendi kontrollü fixture penceresinde ve Godot 2D/3D/Luanti yerel sentetik dünyalarda doğrulandı. Sonraki adım gerçek kullanıcı Windows uygulamaları, macOS/Linux masaüstü ve canlı Minecraft/Unity/Roblox. Gerçek masaüstü katmanını tarayıcı ve motor testlerinden ayrı raporla. |
| Dashboard | ACP sürdürme ve görev devri, mevcut kimlik/oda/session sınırlarında. Canlı yerel tarayıcı ve HTTP akışlarının sonuçları teslim günlüğünde. | Ekran okuyucu, yüksek kontrast ve kapsam değişirken uzun etkileşimlere daha geniş regresyon. |
| Çalıştırma / veri | SQLite uygulama açılışında kanonik şema denetimi ve aynı dosyada ikinci UAP yazıcısını durduran yerel kilit, tekrar kullanılabilir snapshot ve geri yükleme araçları, tam Node matrisi ve Windows çalışma kılavuzu. Windows Node22/24 sentetik ACP/MCP yerel süreç testleri geçti. | Gerçek kullanıcı Windows/macOS masaüstü, hesabına bağlı sağlayıcı, backup restore tatbikatı, çoklu yazıcı ve üretim kimliği henüz ayrı kabul. |

## ACP oturum sürdürme

Yerel dashboard’da kendi uygun oturumunuzu durdurup **Sağlayıcı oturumunu sürdür** düğmesini kullanabilirsiniz. Sağlayıcı ACP v1 `loadSession` yeteneğini açıkça bildirmeli ve oturum hazır/boşta iken temiz durdurulmuş olmalı. Hak 30 dakika için bu UAP sürecinde tutulur ve bir başlatma isteğinde tüketilir. Yeni yerel oturum yeni kimlik ve kapalı mesaj izniyle başlar. Kullanıcı yalnız önceki **UAP oturum kimliğini** verir.

```http
POST /api/acp/sessions
Content-Type: application/json

{"roomId":"<oda>","provider":"gemini","label":"İnceleme","resumeFromSessionId":"<önceki UAP oturumu>"}
```

Süreç yeniden başlatıldığında hak kaybolur. Devredilen upstream oturumun kalıcı tarihçesi sağlayıcıya aittir. Geniş kapsamlı sağlayıcı geçmişi içe aktarma API’si eklenmedi. Resmi sözleşme için [ACP v1 oturum yaşam döngüsü](https://agentclientprotocol.com/protocol/v1/session-setup).

## Yerel görev ve sonuç devri

İki oturum aynı odada, aktif, operatör rolünde ve mesajlaşmaya izin vermiş olmalı. Gönderen görevi önerir. Alıcı kendi oturumunda açıkça kabul eder veya reddeder. Sonucu yalnız kabul eden alıcı bildirebilir. Gönderen kapanmamış öneriyi geri çekebilir. Görev metni otomatik olarak modele gönderilmez. Sonuç, kullanıcının bildirdiği metindir. Doğrulanmış ortam eylemi sonucu için mevcut eylem doğrulama yolu kullanılır.

- `POST /api/sessions/:sessionId/handoffs` alanları `recipientSessionId`, `body`, isteğe bağlı `idempotencyKey` (en çok 128 karakter). Bir ağ yanıtı kaybolursa aynı anahtar ve aynı içerikle tekrar gönderin: ilk teklif 201, tekrar 200 ve aynı görevin güncel durumunu döndürür. Farklı içerik veya alıcıyla aynı anahtar 409. İzin iptal edilince görev kaldırılır; eski anahtarla tekrar teklif açılamaz (anahtar özgün 30 dakikalık süre boyunca geçerli). Yeni bir teklif için bilinçli olarak yeni anahtar kullanın. Anahtar alıcıya gönderilmez; bu yerel süreç içi mekanizmadır, sunucu yeniden başlarsa korunmaz.
- `GET /api/sessions/:sessionId/handoffs` oturum sahibinin izinli kapsamındaki görevleri döndürür. Teklif ve sonuç için iki oturumun kesintisiz oda rolü, aktifliği ve mesajlaşma onayı gerekir. Sağlayıcı FAILED olup yeniden bağlanırsa, onay kapatılıp açılırsa veya store snapshot geri yüklenirse önceki görev/sonuç yeniden görünmez; eski anahtar 30 dakikalık süresi içinde yeniden oluşturamaz. READY↔BUSY ve ilgisiz oturum değişiklikleri görevi bozmaz. Bu yalnızca geçici yerel kuyruk içindir; daha önce indirilmiş veya paylaşılmış veriyi geri alamaz.
- `POST /api/sessions/:sessionId/handoffs/:taskId/decision` için `decision` değeri `accept`, `decline`, `withdraw` veya `complete`. Son karar `result` gerektirir.
- Yalnız alıcı oturum sahibi kabul ettikten sonra `POST /api/sessions/:sessionId/handoffs/:taskId/execute` çalıştırabilir. `expectedBody`, saklanan seçili handoff içeriğiyle birebir eşleşmeli; `clientRequestId` UUID v4 olmalı. Bu ayrı POST gerçek ACP stdio prompt'unu gönderir. Sonuç, aynı `taskId` altında `result` ve `execution` (`clientRequestId`, `promptRunId`, `stopReason`, durum) ile listelenir. Aynı UUID ile yarışan/tekrarlanan istek ikinci prompt başlatmaz; farklı UUID 409 alır. Başarısız veya belirsiz provider çağrısı `unverified` olarak kalır ve tekrar çalıştırılmaz. Uzun sonuç 4.000 karakterle sınırlıdır ve `resultTruncated` işaretlenir.
- Alıcı sahibi `POST /api/sessions/:sessionId/handoffs/:taskId/cancel-execution` ile yalnız bağlı aktif ACP prompt'unu iptal edebilir. 202 ve `verifiedCancelled: false` iptal isteği anlamına gelir; yalnız sağlayıcının `stopReason: "cancelled"` yanıtı görevi `cancelled` yapar. Mesaj izni/oda erişimi geri çekilince görev sonucu gizlenir ve mümkünse çalışan prompt'a iptal gönderilir; sağlayıcıya daha önce gönderilen içerik geri alınamaz.
- Yerel süreç en fazla 256 görev ve ayrıca 256 tekrar anahtarı kaydı tutar. Her iki kapasite için gönderen kullanıcı başına 64 (tüm oturum ve odaları dahil), oda başına 128 kayıt sınırı vardır. Alıcının gönderim kapasitesi tüketilmez. Sınır dolduğunda yeni teklif 429 alır; yetkili aynı anahtar tekrarları, mevcut kabul ve sonuç kayıtları silinmeden okunabilir. İptal edilmiş anahtar kayıtları özgün süreleri dolana kadar kendi kapsama dahil kalır. Her görev ve anahtar ilk oluşturulmasından 30 dakika sonra sona erer. Bu yerel kayıt limitleri 50 gerçek sağlayıcı oturumunun çalıştığına dair bir garanti değildir. Mesaj izni geri çekildiğinde, oturum durduğunda veya oda rolü düşürüldüğünde etkilenen görevler temizlenir. İşlem ve sonuçlar cihazlar arası sinyal katmanına veya SQLite’a yazılmaz.

## MCP revizyonu

`GET /api/rooms/:roomId/mcp/servers/:serverId/tools` yanıtında `catalogRevision` bulunur. İncelenen katalogdan araç çağırırken `expectedCatalogRevision` ve benzersiz `idempotencyKey` gönderin. Revizyon değiştiyse çağrı 409 ile durur. Yeni kataloğu ve izni tekrar inceleyip bilinçli bir yeni işlem oluşturun. Uyumlu eski istemciler revizyon göndermeden mevcut izin akışını kullanabilir. MCP sonucu dönmeden önce güncel oturum, oda rolü ve araç izni tekrar doğrulanır; bu aşamada izin yoksa içerik verilmez, işlem sonucu doğrulanamadı olarak kaydedilir. Gönderim anındaki ilgili izin geçmişinin parmak izi de karşılaştırılır: arada izin kaldırılıp tekrar verilmişse veya geçici deny eklenip kaldırılmışsa eski yanıt yine gizlenir. İlgisiz araç izinleri bunu etkilemez. Katalog beklerken ilk istekten dispatch'e kadar aynı izin sürekliliği gereklidir; geçici revoke/regrant daha sonra aracı tetiklemez. Kullanıcının aynı odadaki rolünün değişip geri dönmesi veya oturumun aktif sınıftan çıkıp tekrar READY/BUSY olması da önceki eylemi geçersiz kılar. Normal READY/BUSY geçişleri ve ilgisiz üyelik değişimleri geçerli izinleri bozmaz. Süreklilik süreç içindedir; snapshot restore/rollback bekleyen eylemleri muhafazakâr biçimde geçersiz kılar. Daha önce gönderilmiş araca iptal garantisi verilmez. Hangi revizyonun yalnız katalog keşfi olduğu ile gerçek araç iznini ayrı tutun.

Oda öneri API'si aynı katalog revizyonunu döndürür; `expectedCatalogRevision` ile eski incelemeyi 409 reddeder. Ayrı izin incelemesi gereken yetenek adayları listelenir; okuma benzeri ipucu güvenli veya doğrulanmış araç anlamına gelmez. Öneri hiçbir araç izni, oda veya oturum oluşturmaz.

## İsteğe bağlı TLS TURN

Tarayıcı hostu peer-sdk içinde host-only (varsayılan), direct-preferred veya relay-only açık ICE politikasını seçebilir; low-level BrowserRoomOptions.rtcConfig TURN içeriyorsa açık `relayExpiresAt` gerekir. Aşağıdaki adres ve değerler yer tutucudur. Üretimde operatör kullanıcıya kısa ömürlü kimlik bilgisi sağlar. Bilgiler URL’ye, davete, Cloudflare isteğine, HTML kaynağına veya loga girmez.

```js
import { capturePeerRtcConfig } from "universal-ai-platform/peer-sdk"; // ya da /peer-sdk/peer-ice-config.js

const {rtcConfig, relayExpiresAt} = capturePeerRtcConfig({mode: "relay-only", relays:[{
  url: "turns:relay.example.invalid:5349?transport=tcp",
  username: operatorIssuedUsername,
  credential: operatorIssuedCredential,
  expiresAt: operatorIssuedExpiryMs,
}]}); // trusted raw BrowserRoomOptions içine ikisini birlikte geçirin
```

SDK varsayılanında yapılandırılmış STUN/TURN yoktur. Bu yardımcı relay-only ICE seçer. directPreferredRtcConfig açıkça sağlanan kısa ömürlü TLS TURN ile hem direct hem relay adaylarına izin verir; tarayıcı seçer. Mesajlar uçtan uca şifreli WebRTC kanalı üzerinden kalır. 28 Aralık yerel gerçek Chromium/Workerd/Coturn deneylerinde direct-preferred host-host, mixed host-relay ve relay-only relay-relay seçimi gerçek ICE istatistiğiyle doğrulandı. Direct seçilse bile TURN allocation oluşabilir. Bunlar uzak hizmet, fiziksel WAN, otomatik bağlantı kaybı sonrası fallback veya maliyet garantisi değildir.

## Windows ve SQLite çalışma kılavuzu

1. Kendi Windows hesabınızda Node 22.13+ ve Python 3.10+ kurun. Doğrudan sürücü oturumuna bağlı gözlem için [Touchpoint kurulumu](DESKTOP_TOUCHPOINT_SETUP.md) koşullarını kullanın. UAP’yi yükseltilmiş yetkiyle başlatmayın.
2. Kendi checkout’unuzda `bun install --frozen-lockfile`, `npm run check`, `npm run build`, `npm test` çalıştırın. Uygulama için `npm start` kullanın.
3. Tarayıcı gözlemi için yalnız fixture/test profilini açın. Görsel kanıt açık izin ve kapsam gerektirir. Kişisel profil, oturum belirteçleri, üretim DB ve konuşmaları test paketine girmemeli.
4. Yerel bearer modunda ACP başlatma ve MCP süreç kaydı, varsayılan çalışma alanının host sahibi ile sınırlıdır. MCP için oda sahipliği de gerekir. Oda üyeliği host hesabının sağlayıcı kimliğini açmaz.
5. Bir SQLite dosyasını tek çalışma zamanı sürecine ayırın. `.uap-writer` yan dosyası, açık bir SQLite yazıcı kilidi taşır. Süreç durduğunda kilit bırakılır. Uygulama çalışırken bu dosyayı silmeyin. İkinci kopya için ayrı DB yolu kullanın. UAP açılışında beklenmeyen tablo, indeks veya trigger reddedilirse dosyayı koruyun. Manuel şema düzeltmesi yapmadan önce [SQLite snapshot kılavuzuna](SQLITE_SNAPSHOT_TR.md) bakın. Geri yüklemeyi önce yeni dosyaya yapıp doğrulayın.
6. ACP uzak HTTP veya bulut çalıştırma hizmeti değildir. Yerel eklenti/subprocess işletim sistemi kullanıcınızın dosya yetkilerine sahip olabilir. Güvenilmeyen eklentiyi kaydetmeyin. Ayrı OS hesabı ve erişim kısıtları daha geniş dağıtımın ön koşuludur.

Önce gerçek sağlayıcı, masaüstü ve iki cihazlı P2P akışlarını ürün kabul testine alın. Ardından process sınırı, yükseltme/migration ve üretim kimliği çalışmasını tamamlayın. Yük kapasitesi için 50 mock ACP ve sentetik oyun ölçümlerini gerçek servis/SLA ölçümünden ayrı tutun.
