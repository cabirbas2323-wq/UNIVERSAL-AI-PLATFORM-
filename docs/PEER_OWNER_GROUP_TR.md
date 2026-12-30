# Çoklu eş: deneysel owner-local SDK

`BrowserOwnerPeerGroup` (`src/collaboration/peer-owner-group.ts`) v1 iki kişilik WebRTC/WebCrypto oda sözleşmesini değiştirmeden aynı oda sahibinin birbirinden **bağımsız ve ayrı davet sırlı** 1–8 eş bağlantısını yönetir. Bu sınır insan cihazı bağlantıları içindir, 50 yerel ajan kapasitesiyle aynı metrik değildir. Her eş kendi cihazı ve AI hesabını kullanır. Sinyalleşme sağlayıcısı sadece görüşmeyi kurar/kapatır; mesaj ve sonuçlar sinyalleşme servisine gitmez.

Bu aşama tam ortak grup iletişimi/mesh değildir. Sahip, açıkça seçtiği birden çok hazır eşe kendi mesajını ayrı şifreli kanallardan gönderebilir. Misafirin mesajı yalnız bağlı sahibine gelir; otomatik misafir-misafir relay veya diğer misafirlere hesap, özel konuşma ya da mesaj açılması yok. Misafir kimliği owner-local eş bağlantısının opak adıyla bağlanır; mesajdaki iddia kimliği değiştirmez. Gerçek kullanıcı kimliği/kimlik doğrulama ve ileri gizlilik için ayrı inceleme gerekir.

## Kullanım (host tarafı)
```ts
const group = new BrowserOwnerPeerGroup({
  maxMembers: 3,
  roomOptions: { rtcConfig: { iceServers: [] } },
  onGuestMessage: ({memberId, text}) => {
    // Sadece yerel sahibin izinli ekranına iletin; otomatik relay yok.
  }
});
const invite = await group.invite("local-peer-a", signalingForPeerA);
// Daveti yalnız seçilmiş kişiye verin. group.list() gizli davetleri içermez.
// Her peer için yeni tek seferlik signaling create/provision çağrısı gerekir.
// Hazır üye için:
const results = await group.send(["local-peer-a"], "Merhaba");
// Yetki kaldırma:
await group.remove("local-peer-a");
// Sahip ayrılınca:
await group.close();
```

Her gönderim çağrısı açık, tekil hedef listesi ister; durumlar: transport_accepted (yerel taşıma kabulü, uzak teslim kanıtı değil), not_ready, busy, failed, closed. Kısmi sonucu saklamaz veya otomatik tekrar göndermez. Aynı eşte paralel şifreleme yoktur. Ayrılma/iptal yalnız seçilen eşin transport/mailbox'ını kapatır; sahip kapanınca tüm eşler geçersiz kılınır, gecikmiş davet sonuçları kapanır. Close hatası olursa yerel grup kapanmış kalır ve doğrulanamayan cleanup hatası döner. Kapalı veya bağlanmamış eşten yeni mesaj aktarılmaz. Kaldırılmış fakat henüz tamamlanmamış davet veya transport temizliği kapasiteyi tutmaya devam eder. Aynı yerel kimlik veya dolu kapasite ile yeni davet reddedilir; temizleme tamamlanınca tekrar denenebilir. Sağlayıcı yanıtı hiç dönmezse ilgili slot yeniden kullanılmaz (sınırsız bağlantı açılması yerine güvenli kapasite reddi).

## Gerçek yerel test (opsiyonel)
```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
UAP_RTC_LOOPBACK=1 node scripts/peer-owner-group-live-smoke.mjs
```
Sadece izole loopback test ortamında, güvenilir Chromium (sandbox açık) ve sentetik medya aygıtıyla (gerçek medya yok): 4 ayrı tarayıcı bağlamı, 3 bağımsız RTCDataChannel/WebCrypto çifti, owner fanout, guest-private mesaj, tek eş yetki kaldırma, sahibin tamamını kapatması, yalnız SDP sinyalleşmesi. WAN, NAT, TURN, ayrı fiziksel cihazlar, Cloudflare canlı deployment, grup mesh/üyelik kriptosu ve dashboard yönetimi henüz doğrulanmadı. Normal proje bağımlılığına Chromium eklenmedi.

Aynı smoke testi ayrıca gerçek yerel Miniflare/workerd ve SQLite Durable Object sinyal katmanına bağlanabilir:

```sh
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
MINIFLARE_MODULE=/mutlak/miniflare/dist/src/index.js \
UAP_RTC_LOOPBACK=1 UAP_LOCAL_WORKER=1 node scripts/peer-owner-group-live-smoke.mjs
```

28 Aralık yerel testinde hem bellek içi sağlayıcı hem workerd modu geçti. Her mod 4 ayrı Chromium bağlamında 3 benzersiz şifreli RTC çifti oluşturur; varsayılan adaptif polling kullanılır. Yerel sinyal kapatma yanıtı ile üç mailbox'ın **uygulama mesajından önce** temizlendiği doğrulanır; eski sahip/misafir yetkileri ve davet biletleri reddedilir (workerd modunda eski poll yetkilerine gerçek 403). Buna rağmen tüm yerel bağlantılar hazır kalır. Yalnız C'ye gönderilen mesaj A/B'ye gitmez; açık fanout çalışır, B'nin özel mesajını yalnız sahip alır. B kaldırılınca artık mesaj alamaz; sahip kapanınca A/C de kapanır. Workerd HTTP gövdelerinde yalnız signaling alanları vardır; uygulama mesajları, davet sırrı, bilet veya yetki token'ları gövdeye aktarılmaz. Testler gerçek loopback Chromium RTC ve gerçek **yerel** workerd içindir, kullanıcı hesabı veya canlı Cloudflare DNS/TLS/WAN değildir. Bu senaryo genişletilmiş doğrulama listesine de eklenmiştir.



## Sahip için çoklu misafir arayüzü (27 Aralık akşam turu)

Derlenmiş yerel sunucuda `/peer-group` ve ana ekrandan açılan `/messages-group` akışı host-only default, direct-preferred (STUN/TLS TURN) ve relay-only ICE seçeneklerini aynı grup boyunca sabit tutar. Owner her yeni misafir için ayrı `uapg1_…` kısa ömürlü create grant'i girer; public UI global Worker operator secret'ını kabul etmez veya depolamaz. Bu kodlar invite/signaling JSON'a kopyalanmaz ve bir başarılı create'te tüketilir. Her misafir kendi cihazında ayrı TURN credentials girebilir. STUN sağlayıcısı public IP adayını görebilir. Üçlü deneysel akış için iki ayrı grant gerekir. Operator grant kimlik doğrulaması değildir; gerçek RTC/WAN ve live Worker deployment bu dalda doğrulanmadı.

Sahip açık checkbox ile alıcıları seçer. Yalnız hazır ve seçilmiş alıcılara mesaj gönderilir; misafir mesajı otomatik relaye edilmez. Gönderim sonucu yerel taşıma kabulü/başarısızlık belirtir, karşı tarafın aldığı veya okuduğu iddiası değildir. Mesajlar düz metin olarak gösterilir; no-store, izole CSP, exact asset/module allowlist. Yerel geçmiş ve gönderim sonuçları yalnız sayfa belleğinde sınırlıdır (100 satır/100.000 karakter); ilgili misafir kaldırılınca onun yerel geçmişi ve davet silinir, sahip kapanınca tüm grup temizlenir. Ağdaki cleanup doğrulanamazsa yerel durum kapanır ve uyarı verilir. Tarayıcı kapatıldığında pagehide temizleme denenir; fiziksel ağ kaybında anlık uzak kapanış garanti değildir.

### Gerçek yerel browser + native workerd fixture

`node scripts/peer-group-ui-live-smoke.mjs` güvenilir Chromium, Playwright ve Miniflare mutlak modül yolları ile `UAP_RTC_LOOPBACK=1` gerektirir (bkz. LOCAL_VERIFICATION_TR.md). Gerçek 320px sahibi sayfasından iki farklı Chromium misafir sayfası davet edildi. Gerçek RTC/WebCrypto, yalnız seçilen misafire gönderim, iki alıcı, misafir özel mesajı düz metin, bir üyeyi çıkarma ve sahibi kapatma doğrulandı. Playwright sentetik .invalid HTTPS isteklerini **yerel** workerd/SQLite DO'ya yönlendirir; gerçek DNS, TLS, canlı Workers, fiziksel WAN/TURN veya kullanıcı hesabı değildir. Sinyal gövdesine mesaj veya davet sırrı gitmediği test edilir. Tam guest↔guest mesh, grup anahtarı ve untrusted same-host üretim güvenliği henüz yok.

### Yerel TLS TURN yedek taşıma doğrulaması (28 Aralık)

İzole Linux fixture'ı için güvenilir kurulu coturn, openssl, certutil, Chromium,
Playwright ve Miniflare gerekir. Test otomatik indirme veya sistem kurulumu yapmaz.
TLS TURN endpoint'i, kullanıcı ve geçici parola fixture tarafından üretilir;
gerçek TURN hesabı/alan adı girilmez. Komut:

```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
MINIFLARE_MODULE=/mutlak/miniflare/dist/src/index.js \
UAP_TURN_SERVER=/mutlak/turnserver \
UAP_RTC_LOOPBACK=1 UAP_LOCAL_WORKER=1 UAP_LOCAL_TURN=1 \
node scripts/peer-owner-group-live-smoke.mjs
```

Coturn izole bir dizine çıkarılmışsa güvenilir kütüphane yolunu
`UAP_TURN_LIBRARY_PATH=/mutlak/yerel/lib` ile verin. Test, rastgele yerel
yüksek portlar ve 127.0.0.1 listener/relay kullanır; düz UDP/TCP ve DTLS
client listener, uzak peer, CLI ve TCP relay uçları kapalıdır. Geçici sertifika
yalnız disposable browser NSS veritabanında güvenilirdir; OpenSSL IP/sertifika
doğrulaması başarılı olmalıdır. Tarayıcı sandbox'ı açık tutulur; sertifika
hatası yok sayılmaz. Fake media permission ve loopback ICE opt-in'i yalnız
bu izole teste aittir. Sertifika, özel anahtar, süreç, DB ve profil temizlenir.

Node 24 ile yerel gerçek coturn 4.6.1, Chromium 158 ve
Miniflare/workerd SQLite DO üzerinde 4 bağlam/3 ayrı WebRTC+WebCrypto çiftinin
tamamı relay-only çalıştı. Altı canlı peer bağlantısının seçili ICE pair
istatistiği (succeeded, local=relay, remote=relay, relayProtocol=tls) doğrulandı;
yalnız SDP adayları değil, gerçekten seçilmiş taşıma kontrol edildi. Üç
sinyal mailbox'ı uygulama mesajlarından önce temizlendi. Seçili alıcı,
fanout, özel guest mesajı, iptal ve owner close başarılı; sinyal gövdelerinde
uygulama içeriği, TURN parolası veya diğer gizli davet/yetki bilgileri yoktu.
Genişletilmiş doğrulamada `UAP_TURN_SERVER` verilirse bu senaryo da koşar.

Bu, doğrudan bağlantı yerine açıkça seçilen **relay-only** yerel testtir;
fiziksel WAN/NAT veya otomatik WAN fallback algoritması doğrulaması değildir.
Gerçek TURN sağlayıcısı maliyeti, uzak sertifikası, erişimi, log/retention
politikası ve canlı Cloudflare dağıtımı hâlâ ayrı değerlendirme gerektirir.

### Bağlantı yolu etiketi, iletişim yetkisinden ayrıdır (29 Aralık)

Şifreli eş hazır olduğunda mesajlaşma yetkisi doğrulanmış olabilir, ancak Chromium'un
seçili ICE çiftinin istatistiği henüz kararlı olmayabilir. Gerçek yerel fixture'da
iki uç `connected/connected` ve grup üyesi hazır iken ilk seçili host/host çift
`in-progress`, sonraki okuma ise `succeeded` döndü. Tek seferlik önceki tanı
bu yüzden kalıcı olarak “Bağlantı yolu doğrulanamadı” gösteriyordu.

Grup arayüzü bağlantı hazır olduğunda yalnız tamamlanmış fakat boş tanıyı en çok
üç kez, 0/150/300 ms aralıklarıyla okur; her okuma en çok 1 saniye bekler (süre
aşımında daha fazla okuma başlatılmaz). Yalnız mevcut, hazır üyeye ait gerçekten
seçili ve başarılı çift doğrudan/relay etiketi alabilir. Belirsizliğin devamı
“doğrulanamadı” kalır, gönderim izni değişmez. Ayrılmış üye veya kapanmış/yenilenmiş
grup geç sonuçları görmez; eski zamanlayıcı yeni sorgu yapamaz. Sürekli ağ izlemesi,
otomatik WAN fallback veya yolun hiç değişmeyeceği iddiası değildir.

`scripts/messages-live-smoke.mjs` içindeki doğrudan yol doğrulaması gevşetilmedi.
Ayrı `UAP_GROUP_PATH_DIAGNOSTICS=1` seçeneği, yalnız yerel sentetik fixture'da
hata anında üye hazır durumu, RTC durum geçişleri ve seçili çiftin aday türü/durumunu
raporlar; adres, SDP, aday kimliği, davet veya token değerleri raporlanmaz.

### Geçici eş bağlantı kesintisi (grup)

Her grup üyesinin durumu ayrı takip edilir: `connecting` el sıkışma henüz
tamamlanmadı; `ready` şifreli eş ve taşıma kullanılabilir; `reconnecting`
el sıkışma tamamlanmış fakat bu eşin taşıması geçici olarak kullanılamıyor;
`closed` eş sona erdi. ICE bağlantısının iyileşmesi tek başına kimlik
doğrulaması değildir. Grup üyeleri için yeni `reconnecting` durumunda alıcı
seçimi ve yeni gönderim mümkün değildir; SDK bu hedefe `not_ready` döndürür.
Diğer hazır eşler çalışmaya devam eder. Mevcut şifreli kanaldan ulaşmış
doğrulanmış bekleyen gelen mesajlar sahibin kendi ekranında kalabilir; diğer
misafirlere aktarılmaz.

Geçici kesintide önceki seçili ICE yol etiketi artık geçerli kabul edilmez.
Aynı bağlam geri döndüğünde eski istatistik yanıtları geçersiz sayılır, yeni
sınırlı tanı okuması yapılır. Bu süreç yeni davet/kod, signaling mailbox
ya da otomatik yeniden gönderim oluşturmaz. Daha önce gerçekten yerel
transport'a kabul edilen mesaj yalnız bu kabul durumuyla gösterilir,
karşı taraf teslimi iddia edilmez. Kesinti mevcut grace süresini aşarsa yalnız
ilgili eş kapanır ve onun yerel geçmiş/davet/tanı kayıtları temizlenir.

İzole gerçek yerel Workerd ve Chromium fixture'ında bu geçişi ayrıca sınamak
için önceki smoke komutuna `UAP_GROUP_OUTAGE_REGRESSION=1` eklenebilir.
Test gerçek loopback WebRTC kanalı üzerinde **sentetik tarayıcı bağlantı durumu**
bildirimi uygular: bir eş geçici kullanılamaz, diğer eş açık kalır, aynı kanal
geri gelir ve yeni signaling olmadan açık gönderim denenir. Sonraki kalıcı
sentetik kesinti gerçek grace zamanlayıcısına bırakılır; yalnız etkilenen eş
kapanır. Test, fiziksel ağ/WAN/NAT/TURN failover veya canlı Worker doğrulaması
değildir. `UAP_ISOLATED_CHROMIUM=1` yalnız ayrı test ortamında tarayıcı
sandbox'ı çalışamıyorsa açık fixture seçeneğidir; kişisel profil ya da canlı
servis kullanmayın.

### Grup arayüzünde geçici bağlantı kaybı

Normal Mesajlaşma → Grup Odası ve eski deneysel grup ekranında şifreli bir
misafirin geçici taşıma bağlantı kaybı **Bağlantı toparlanıyor** olarak
gösterilir; bu misafir gönderim alıcısı olarak seçilemez, eski ICE yolu
gösterilmez. Diğer bağımsız eşler etkilenmeden devam edebilir.
Seçilmiş alıcılardan biri geçici olarak kaybolursa gönderilmemiş taslak
korunabilir, ancak **tüm alıcı seçimi kaldırılır**; kalan alt kümeye
gönderim kendiliğinden yapılmaz. Kullanıcı alıcıları yeniden açıkça seçer
ve taslağın yönünü onaylar. Başarısız/belirsiz gönderim otomatik tekrarlanmaz.
Terminal kaldırma/kapatma ilgili geçmişi ve korunan taslağı temizler.
Bu yerel gerçek Chromium/WebRTC ve Workerd fixture'ında sentetik tarayıcı
durum olayı ile sınanır; fiziksel WAN/NAT yeniden bağlantısı değildir.

### Onaylı cihazdan her misafir için ayrı davet kodu

Normal grup mesajlaşmasında önce **Sinyal adresi ayarla** üzerinden güvenilir
origin'i ayrı doğrulayın. Aynı tarayıcı daha önce deneysel staging operatörü
tarafından onaylanmışsa, **Onaylı cihazdan kısa kod al** yalnız bir kısa
create grant ister. Sonra ayrı **Davet oluştur** eylemiyle o misafir için
bağımsız bağlantı kurarsınız. Yeni misafir için yeni grant gerekir; hiçbir
grant kendiliğinden alınmaz, paylaşılmaz veya tekrar kullanılmaz. Aktif grup
origin'i ve ICE ayarı sabittir; tarayıcının güvenilir origin tercihi başka
sekmede değiştirilirse açık kod/istek temizlenir, aktif grubun adresi
değişmez ve farklı origin'e onaylı kod isteği açılmaz. Belirsiz grant
yanıtında tekrar engeli; belirsiz create yanıtında olası tüketim/sona erme
süresi sonuna kadar cihaz kodu tekrar istenmez. Manuel operatör tarafından
verilmiş ayrı tek kullanımlık kod hâlâ açık seçenek olarak kalır.

Gerçek yerel Workerd/SQLite ve Chromium, iki bağımsız sentetik misafirin
ayrı grant+create ve kayıp yanıt davranışını doğrular. Operatör anahtarı ve
mesaj içeriği browser signaling gövdelerine gitmez; canlı Worker veya
gerçek internet bağlantısı doğrulanmadı.

Gerçek izole Chromium renderer çökme fixture'ı, normal kapatma düğmesi
ve pagehide çalışmadan sahibi sonlandırdı. Bir çift oda ve iki misafirli
grupta native bağlantı kaybı olayından yaklaşık 10 saniye sonra misafirler
terminal kapandı; çökmeden toplam gözlenen süre yaklaşık 15,6–17,7 saniye.
Misafir taslak, davet, pin ve geçmiş alanı temizlendi ve gönderim kapanmıştı.
Bu yerel test koşulunda başarılı olan mevcut davranıştır; gerçek ağda
native kayıp algılama süresi değişebilir. Canlı Worker/WAN kanıtı değildir.

### Kendi AI'nıza isteğe bağlı, seçilmiş tek eşe mesaj gönderme aracı (SDK)

`src/collaboration/peer-text-send-tool.ts` (derlenmiş
`dist/collaboration/peer-text-send-tool.js`) güvenilir yerel host kodunda
**isteğe bağlı ve tek gönderim denemelik** bir generic function-tool fabrikasıdır.
Mevcut gerçek şifreli eş bağlantısını kullanır. Yeni kullanıcı, oda, key,
signaling, HTTP/MCP endpoint, AI oturumu, uzak komut, otomatik relay veya
sunucuda mesaj/geçmiş depolaması yaratmaz. Normal Mesajlaşma ekranına ya da
bağlı AI sağlayıcılarına kendiliğinden kaydedilmez; kendi güvenilir host
uygulamanızda/bundle'ınızda açıkça bağlarsınız.

Host, actor kimliğini ve alıcıyı kendi doğrulanmış yerel seçiminden sabitlemeli;
bunları AI'nın ürettiği argümanlardan almamalı. Bir grup sahibinde örnek:

```ts
import { createPeerTextSendTool } from "./dist/collaboration/peer-text-send-tool.js";

// group: güvenilir host'un zaten kurup doğruladığı BrowserOwnerPeerGroup.
// ownerActorId/selectedMemberId: host'un açık yerel kullanıcı/alıcı seçimi.
const tool = createPeerTextSendTool({
  kind: "group-member",
  group,
  actorId: ownerActorId,
  recipientId: selectedMemberId,
  authorize: (binding, text, phase) =>
    hostPolicy.hasCurrentExplicitMessageApproval(binding, text, phase) === true,
});

// Generic definition'ı kendi yerel function-tool host'una tanımlayın.
// invoke yalnız {text: string} biçiminde ayrıştırılmış argümanı kabul eder.
// HostPolicy örnek bir yerel politika sözleşmesidir; otomatik izin/API değildir.
const receipt = await tool.invoke({ text: "Test planı hazır." });
tool.close(); // Yalnız bu aracı devre dışı bırakır, eş bağlantısını kapatmaz.
```

İki kişilik gerçek bağlantıda `kind: "pair", room: existingBrowserPeerRoom`
kullanılır. `recipientId`, host'un açıkça seçtiği o eşe verdiği yerel opak
kimliktir; wire üzerinde doğrulanmış gerçek kişi kimliği değildir. Actor
kimliği de host bağlamını sabitler; bu araç yerel çalışma odası RBAC izni,
P2P karşı tarafın kimliğinin bağımsız doğrulanması, MCP izni veya Cloudflare
operatör yetkisi sağlamaz. Grup üyesi aynı kimlikle çıkarılıp yeniden
katılsa bile eski araç yeni bağlantıya yönlenmez. Eş değişince host yeni
seçim ve yeni izinle yeni araç oluşturur.

Host politika callback'i senkron olarak **tam olarak true** döndürmeli;
başka tür/exception reddedilir. Her çağrıda sabit actor/alıcı ve **aynı
mesaj metni** için güncel, ayrı yetkiyi gönderimden hemen önce kontrol eder;
gönderim sonucu dönünce tekrar kontrol eder. Host modelin her metnini
kendiliğinden onaylayan bir callback kullanmamalı; açık kullanıcı rızasını,
hedef seçimini, mevcut kimliği ve geri alınan izinleri kendisi uygulamalı.
Argümanlarda alıcı listesi, room/actor, URL, araç çağrısı veya ek veri
bulunamaz. Boş/4000 UTF-16 biriminden uzun, kontrol karakterli, bozuk Unicode
ve bazı tanınabilir Bearer/invitation/grant/uzun token biçimleri reddedilir.
Bu son filtre **genel gizli bilgi sızıntısı/DLP koruması değildir**; host metnin
özel veri, kişisel dosya, hesap anahtarı veya başka kişinin konuşması
içermediğini de denetlemelidir. Araç bu kaynakları okumaz.

Sabit sonucu yalnız `schemaVersion:1`, `status`, `deliveryConfirmed:false`
alanlarıyla döner; metin, kimlik, ham hata, davet veya token döndürmez.
`transport_accepted` yalnız yerel şifreli taşımanın kabul ettiği ve son
yerel izin kontrolünün geçtiği anlamına gelir; karşı tarafın teslim aldığı,
okuduğu veya görevi uyguladığı anlamına gelmez. `invalid_input`, `denied`,
`not_ready` daha dispatch edilmeden engellenebilir. İlk yetkili dispatch
denemesi tek kullanımlık aracı tüketir (`consumed`); tekrar/otomatik deneme
yoktur. Bir gönderim başlatıldıktan sonra izin geri çekilirse, eş kapanırsa,
taşıma/sonuç belirsizleşirse veya en çok 5s bekleme dolarsa
`outcome_unknown` döner. Başlamış bir gönderimi geri almayı veya karşı tarafın
almadığını garanti etmek mümkün değildir; sonuç belirsizken tekrar
göndermeyin. `close()` aracı emekliye ayırır, gelecek çağrı `closed` döner;
başlamış işlemi geri almaz, başka kullanıcının cihazına erişmez.

İzole gerçek Chromium ve yerel Workerd fixture'ı iki seçilmiş şifreli grup
eşini, misafirin yalnız sahibine pair gönderimini, aynı ID'li yeni eşe eski
yetkinin taşınmamasını, gönderim sonrası yerel iptalde belirsiz sonucu
(karşı tarafın gerçekte bir kez almış olması dahil), sunucu sinyalinde
uygulama mesajı olmamasını doğrular. Gerçek AI hesabı, fiziksel WAN/TURN,
canlı Worker, üretim RBAC veya dashboard bağlantısı doğrulaması değildir.

```sh
UAP_RTC_LOOPBACK=1 PLAYWRIGHT_MODULE=<trusted-absolute-playwright-core-module> \
CHROMIUM_EXECUTABLE_PATH=<trusted-absolute-chromium-executable> \
MINIFLARE_MODULE=<trusted-absolute-miniflare-module> \
node scripts/peer-text-send-tool-live-smoke.mjs
```

Bu komut yalnız ayrı sentetik test ortamında çalıştırılmalıdır; kişisel
tarayıcı profili veya canlı hizmet kullanılmaz. Gerekirse yalnız izole
ortamda `UAP_ISOLATED_CHROMIUM=1` seçeneği kullanılır.

### Kısmi veya belirsiz grup gönderimi

Normal Mesajlaşma → Grup Odası ve eski deneysel grup ekranında gönderim
sonucu alıcı başına ayrı gösterilir. **Yerel taşıma kabul etti** ifadesi
teslim veya okundu onayı değildir. Hata, eksik/çift/geçersiz sonuç ya da
belirsiz taşıma yanıtı kesin gönderilmedi anlamına gelmez. Geçerli, tekil yerel
kabulü olmayan alıcı için gönderilmiş mesaj geçmişe eklenmez; hata veya
belirsizlik ayrı gösterilir. Tüm seçilen alıcılar için doğrulanmış yerel kabul
varsa taslak temizlenir.

Kısmi veya belirsiz sonuçta aynı grup ve önceki alıcı bağlantıları hâlâ
mevcutsa gönderilmemiş/tekrar kullanılabilecek metin taslak olarak kalır,
**tüm alıcı seçimleri kaldırılır**. Sonuçları inceleyip alıcıyı yeniden açıkça
seçmek gerekir. Aynı mesajı tekrar göndermek mükerrer teslim oluşturabilir;
arayüz bu riski seçim onayında belirtir, otomatik tekrar göndermez. Önceki
alıcılardan biri terminal olarak kapanır/kaldırılırsa veya grup kapanırsa
korunan taslak temizlenir; gecikmiş gönderim sonucu onu geri getirmez.
Geçici bağlantı toparlanması tek başına önceki alıcıya otomatik gönderim
yetkisi vermez.

İzole gerçek Chromium/WebRTC ve yerel Workerd fixture'ında bir eş için
kontrollü send-buffer doluluğu, gerçek gönderim sonrası sentetik eksik
sonuç, ve bekleyen WebCrypto işlemi sırasında terminal kapatma sınandı.
Bunlar yerel hata/geri dönüş davranışını doğrular; fiziksel WAN, canlı Worker
veya uzaktaki teslim onayı değildir.
