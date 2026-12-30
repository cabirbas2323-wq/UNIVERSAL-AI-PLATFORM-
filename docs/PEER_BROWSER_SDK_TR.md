# Tarayıcı uyumlu P2P SDK — deneysel v1

Bu yeni SDK, `PEER_ROOM_HOST_API_TR.md` belgesindeki Node köprüsü/WebCrypto portu eksikliğinin **WebCrypto portu** bölümünü tamamlar. Node tabanlı API ayrıca kullanılabilir. Gerçek tarayıcı veya internet bağlantısı henüz test edilmiş değildir; HTTP/Cloudflare sinyal sağlayıcısının canlı dağıtımı yapılmamıştır.

## Neler var?

- `peer-webcrypto.ts`: Node v1 ile aynı davet (`uap1.`), HMAC-SHA256 hello kanıtı, HKDF-SHA256 yön anahtarı, 12 bayt GCM nonce (artan sıra numarası), AES-256-GCM, şifreli mesaj/kontrol çerçevesi. Yalnız standart Web Crypto API'sini kullanır; çalışma zamanında Node modülü içermez. Anahtarlar extractable değil. Tarayıcı ve Node uçları iki rolde de karşılıklı uyumluluk testinden geçmiştir.
- `peer-browser-session.ts`: asenkron Web Crypto ile güvenilir, sıralı `RTCDataChannel` uyumlu mesaj oturumu. Hello ve şifreli key-confirmation olmadan `ready` olmaz. Gelen kayıtları sıralı işler, en çok 32 kayıt/256 KiB bekleyen iş sınırı ve 34 KB wire frame sınırı vardır. Gönderici aynı anda iki şifreleme başlatamaz; alıcı aynı anda iki çözme yapamaz. GCM şifreleme hatası anahtarı emekliye ayırır; nonce tekrar kullanılmaz. Backpressure nedeniyle başlamamış gönderim numara tüketmez. Kapanma devam eden mesaj işlemlerini geçersiz kılar, yeni mesajı reddeder, transport ve anahtar referanslarını temizler.
- `peer-browser-room.ts`: tarayıcı host'u için `createBrowserOwnerPeerRoom` ve `joinBrowserGuestPeerRoom`. Mevcut `peer-negotiation.ts` ile sinyal sağlayıcısı ve RTC bağlantısı oluşturur. Her özel davet sinyal bağlantı kimliğine bağlıdır; tek kullanımlık konuk bileti durumunda yalnız `connectionId` ve `ticket` sinyal servisine iletilir. Özel davet sırrı veya kullanıcı mesajı servise verilmez.

## Host kullanım sözleşmesi

Tarayıcı ortamı güvenli bağlamda standart `crypto.subtle` ve `RTCPeerConnection` sunmalıdır. Sinyal sağlayıcısının bir browser uyumlu gerçekleştirimini host verir. Aşağıdaki örnek API kullanımını gösterir; gerçek ağ üzerinde çalıştırılmış demo değildir.

```ts
import { createBrowserOwnerPeerRoom, joinBrowserGuestPeerRoom } from "./collaboration/peer-browser-room.js";
import type { SignalingProvider } from "./collaboration/signaling.js";

declare const signaling: SignalingProvider;
declare const renderAsText: (text: string) => void;

// Owner cihazında:
const owner = await createBrowserOwnerPeerRoom({
  signaling, onMessage: m => renderAsText(m.text),
  // Varsayılan rtcFactory gerçek tarayıcı RTCPeerConnection kullanır.
  // Varsayılan harici STUN/TURN sunucusu yoktur.
});
// owner.invite paketini özel olarak (örneğin davet kodu UI'sıyla) paylaş.
// Odaya ait AI hesabını/anahtarını ya da davet paketini loglama.

// Guest cihazında (owner.invite özel kanaldan alınır):
const guest = await joinBrowserGuestPeerRoom(owner.invite, {
  signaling, onMessage: m => renderAsText(m.text),
});
await owner.ready;
await guest.ready;
await owner.send("Merhaba"); // her send işlemini await et
await guest.send("Selam");
await owner.close(); // diğer uç da bağlantı kapanınca kapanır
```

`ready` yalnızca başlangıçtaki kriptografik onay anını ifade eder, canlılık garantisi değildir. Gönderim sırasında `state` kontrol edilir. Gelen içerik görüntülenen inert metindir; HTML, araç komutu, dosya isteği veya AI yetkilendirmesi olarak değerlendirilmez. Kapanmış odada yeniden bağlantı için yeni davet gerekir. İki uçtan biri kapanınca bağlantı/oda kapanır; ağ kopmasında uzak tespit gecikebilir.

## Doğrulama ve sınırlamalar

```sh
npm run check
npm run build
node --import tsx --test src/tests/peer-webcrypto.test.ts src/tests/peer-browser-session.test.ts src/tests/peer-browser-room.test.ts
node --import tsx --test src/tests/*.test.ts
```

14 tarayıcı SDK testi: Node'un gerçek standarda uygun WebCrypto API'si ile gerçek Node kripto v1 karşılıklı uyumluluk; iki rol ve iki davet üreticisi; şifreli kontrol/metin ayrımı; bozuk/tekrar/sırasız paket, aynı yönde yarışlar, kapatma sırasında asenkron işlem; bounded queue ve backpressure; EventTarget tabanlı sahte RTCDataChannel ve RTCPeerConnection ile oda açma, mesaj ve kapanma. Sinyal sağlayıcısı gerçek yerel bellek içi referanstır, ağ servisi veya Cloudflare değildir.

Gerçek Chromium/Playwright browser binary'si ortamda yoktu; browser üzerinde gerçek Web Crypto ve ICE/DTLS/SCTP bağlantı testi yapılmadı. Derlenmiş browser modüllerindeki Node importları type-only olduğundan çalışma zamanında yerel Node kripto köprüsüne ihtiyaç yoktur, ancak gerçek tarayıcı güvenli bağlamı, CORS ve dağıtım testi açık kalır.

Bu hâlâ iki eşli PSK prototipi; davet sırrının sızması rol taklidine izin verebilir. Gerçek hesap kimliği, üretim kimlik doğrulama/yetkilendirme, ileri gizlilik, grup üyeliği, davet iptali, ağ kötüye kullanım koruması, gerçek cihaz/TURN testi ve bağımsız güvenlik incelemesi yapılmamıştır. Oda/dashboard'a entegrasyon yoktur. Sinyal servisi mesaj gövdesini ve sonucu asla saklamamalıdır.

### Bağlantı kaybı ve gerçek tarayıcı doğrulama (gece turu 3)
`disconnectGraceMs` varsayılanı 10 saniye (1–60.000 ms). Peer veya ICE `disconnected` durumu bildirdiğinde yeni uygulama mesajları reddedilir, kuyruklanmaz. Kurulmuş bağlantı doğrudan `checking`/`connecting` veya başka bir bağlı-olmayan duruma geçse de aynı koruma ve süre geçerlidir; peer ve ICE birlikte bağlı olmadıkça gönderim açılmaz. RTC oluşturma sırasında iptal oluşursa sinyal yuvası/bileti kullanılmadan yerel transport kapatılır. Aynı bağlantı süre dolmadan gerçekten toparlanırsa yeniden gönderilebilir. Tekrarlanan disconnected/checking durumu süreyi uzatmaz; `failed`/`closed` anında, kalıcı kopukluk süre sonunda yerel oda, data channel ve sinyal yetkisini kapatır. Tarayıcı async şifreleme sırasında bağlantı kesilirse nonce/sequence atlamamak için oturum kapatılır. `onTransportAvailability` yalnız yerel boolean olay sağlar; bağlantı onarımı yeni oda/yeniden davet olmadan sunucuya sonuç taşımaz. Ağ kopuşunun saptanması tarayıcının ICE durumuna bağlıdır; bu bir heartbeat veya fiziksel cihazlar arası garanti değildir.

Opsiyonel gerçek tarayıcı testi (Linux/Windows geliştirici ortamında kurulu güvenilir Playwright ve Chromium gerekir; repo bağımlılığına eklenmedi): önce `npm run build`; `PLAYWRIGHT_MODULE` değişkeninde kurulu Playwright `index.mjs` tam yolu ile `node scripts/peer-browser-live-smoke.mjs`. İki ayrı tarayıcı bağlamı ve loopback HTTP, varsayılan uzak ICE yok, gerçek RTC/WebCrypto, iki yön mesaj ve owner close doğrulaması hedeflenir. Tarayıcı sandbox açık tutulur. İlk gece turunda Chromium indirme engeli vardı; 28 Aralıkta pinli izole Chromium 158 ve Playwright ile gerçek yerel tarayıcı senaryoları geçti. Fiziksel cihazlar arası ağ testi değildir.

### İzole Linux CI'de gerçek WebRTC smoke (isteğe bağlı)

`scripts/peer-browser-live-smoke.mjs` ile iki bağımsız Chromium bağlamı arasında gerçek RTCDataChannel ve WebCrypto testi yapılabilir. Bu senaryo internet veya gerçek cihazlar arası bağlantı testi değildir. Güvenilir yerel Playwright modülünün mutlak yolunu `PLAYWRIGHT_MODULE` değişkenine verin. Varsayılan Chromium yerine güvenilir kurulu yürütülebilir dosyayı kullanmak için mutlak `CHROMIUM_EXECUTABLE_PATH` belirtilebilir.

27 Aralık 2026 doğrulamasında Playwright 1.62.1 ve npm'deki MIT lisanslı `@sparticuz/chromium@158.0.1` dağıtımı (Chromium 158.0.8127.0) ayrı geçici dizine kuruldu; normal proje bağımlılıklarına eklenmedi. Chromium sandbox açık tutuldu. Yalnız loopback ağı olan izole test makinesinde `UAP_RTC_LOOPBACK=1` kullanılarak sentetik medya aygıtı ile geçici test bağlamlarının mikrofon izni tanımlanır; medya akışı istenmez, gerçek mikrofon/hesap kullanılmaz. Bu mod iki SDP'de yalnız loopback ICE adayları olduğunu da doğrular, üretimde açılmamalıdır.

```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/yol/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/yol/chromium \
UAP_RTC_LOOPBACK=1 node scripts/peer-browser-live-smoke.mjs
```

Başarılı senaryo: iki yönlü şifreli sentetik mesajlar, yalnız offer/answer sinyalleşmesi, davet ve test metninin sinyalleşme payload'ında bulunmaması, oda sahibi kapanınca misafirin bağlantısının kapanması. İki cihaz, NAT, uzak STUN/TURN, Cloudflare dağıtımı ve üretim güvenlik denetimi hâlâ gerçek ortamda doğrulanmalıdır.

## Tipli tarayıcı taşıma girişi

Derleme sonrası TypeScript'te `universal-ai-platform/peer-sdk` ve stok
yerel sunucuda aynı kökenli `/peer-sdk/peer-sdk.js` girişleri kullanılabilir.
Bu girişin çalışma zamanı bağımlılıkları tarayıcı modülleridir. Yerel
Authorization, açık sinyalleşme sağlayıcısı ve davet paylaşımı host'a
aittir. Ortam, uygulama veya AI hesabı otomatik keşfedilmez.

| ICE modu | Tarayıcı ayarı | Sonuç |
| --- | --- | --- |
| `host-only` | Boş ICE sunucusu listesi | Varsayılan. Uzak STUN/TURN seçilmez. Doğrudan bağlantı her ağda mümkün olmayabilir. |
| `direct-preferred` | `iceTransportPolicy: "all"` | Doğrudan ve host'un verdiği TLS TURN adayları kullanılabilir. Aday önceliğini ve seçimi tarayıcının ICE uygulaması yönetir. |
| `relay-only` | `iceTransportPolicy: "relay"` | Yalnız TLS TURN üzerinden relay adayları kullanılır. |

TURN modlarında host, 1–4 adet geçerli `turns:…?transport=tcp` adresini,
kullanıcı adını, credential'ı ve epoch-milisaniye son kullanma zamanını
açıkça verir. SDK biçimi ve en çok bir saatlik kalan geçerliliği bağlantı
kurulmadan önce denetler. TLS sertifikasını tarayıcı doğrular. SDK, yapılandırılan en erken yerel bitiş anında yeni işlem ve geç gelen mesajları reddeder; seçili ICE yolu doğrudan olsa bile taşıma kapanır. Grup bütün bağlantıları kapatır. Eski low-level `rtcConfig` TURN içeriyorsa gerçek `relayExpiresAt` alanı da zorunludur (`capturePeerRtcConfig` ikisini birlikte verir). Doğrulanmış sağlayıcı süreleri ve TURN allocation politikası hâlâ host'un verdiği hizmet tarafından uygulanmalıdır. Askıda kalan tarayıcıda timer gecikebilir; hiçbir zaman otomatik yenileme veya geri dönüş yapılmaz. Uzak STUN ya da TURN sağlayıcısı varsayılan
olarak yoktur. Aday havuzu her modda kapalıdır.

```ts
import { createBrowserOwnerPeerRoom, type SignalingProvider,
  type TemporaryTurnRelay } from "universal-ai-platform/peer-sdk";

export async function openOwner(signaling: SignalingProvider, relay: TemporaryTurnRelay) {
  return createBrowserOwnerPeerRoom({
    signaling,
    ice: { mode: "direct-preferred", relays: [relay] },
    onMessage: ({ text, sender }) => displayPrivateMessage(text, sender),
  });
}
```

`displayPrivateMessage` host'un işlevidir. Host, `room.invite` değerini
yalnız seçilmiş alıcıya özel bir kanaldan aktarır. Alıcı, kendi host'unun
verdiği ICE ayarıyla `joinBrowserGuestPeerRoom(invite, options)` çağırır.
`await room.ready` ardından `await room.getSelectedIcePath()` çağrısı
tarayıcının gerçekten seçtiği aday çiftinin tiplerini verir. Seçim
bildirilmediyse sonuç `null` olur. IP, port, SDP, TURN URL'si ve
credential bu tanıda yer almaz. Tarayıcı direct adayını seçse bile TURN
allocation oluşabilir ve operatör maliyeti doğabilir.

Sinyalleşme yalnız kısa ömürlü WebRTC teklif/yanıtı ve yetkilendirme için
kullanılan sinyalleşme yeteneklerini işler. SDP bağlantı için gereken ICE
bilgilerini içerebilir. Mesajlar, AI sonuçları, AI hesap anahtarları, TURN
credential'ı ve özel uçtan uca oda daveti sinyalleşme içeriğine eklenmez.
Sinyalleşme posta kutusu emekli edildikten sonra sürekli veri akışı
şifreli peer kanalındadır. TURN seçilirse röle şifreli paketleri taşır.
SDK varsayılan olarak ICE restart veya kesinti sonrası yeni relay
denemesi başlatmaz.

### Ağ kesintisi ve toparlanma davranışı

Kurulmuş bir bağlantıda ICE veya peer durumu bağlantı dışına çıkarsa SDK
`onTransportAvailability(false)` çağırır ve gönderimi durdurur; mesajları
yerel kuyrukta tutmaz. Tarayıcı aynı WebRTC bağlantısını varsayılan 10 saniyelik
`disconnectGraceMs` içinde yeniden kurarsa gönderim devam eder ve callback
`true` ile çağrılır. Bu süre 1–60 saniye arasında ayarlanabilir. ICE `failed`
veya peer `failed/closed` olursa SDK hemen kapatır; süre dolup bağlantı
dönmezse de oda ve karşı uç kapatılır.

Bu sınır, ICE restart değildir: v1 sinyalleşme posta kutusu tek teklif/yanıt
değişiminden sonra emekli olur. Bu nedenle uygulama kapanmış odayı yeni bir oda
oluşturarak toparlamalı, gerekirse geçerli TURN ayarını iki uçta da yeni ICE
kurulumu sırasında vermeli ve yeni daveti yeniden özel kanaldan paylaşmalıdır.
`direct-preferred` doğrudan ve verilen TURN adaylarına ilk bağlantı
kurulumunda izin verir; `relay-only` TURN'ü zorunlu kılar. Var olan
`host-only` veya direct bağlantının sonradan otomatik relay'e geçeceği garanti
edilmez. Her yeni odanın daveti ve katılım bileti yenidir; eski tek kullanımlık
daveti tekrar denemek reddedilir. Ayrı odaların mailbox ve yetkileri birbirine
karışmaz.

Örnek: `closed` durumundan sonra owner SDK'sının açık `recover()` eylemini
çağırın. Eylem yeni bir oda/kapability/davet döndürür; yeni daveti seçilmiş
misafire iletin. `recoveryState`, önce `required`, işlem sırasında `recovering`,
başarılı olunca `invite-issued` değerini verir. Bu değer yeni invite üretildiğini
gösterir; yeni peer kanalının `ready` olduğu anlamına gelmez. Misafir odası
kapandığında `recoveryState` değeri `new-invite-required` olur; eski misafir
daveti yeniden kullanamaz. Aynı owner üzerindeki eşzamanlı `recover()` çağrıları
aynı yeni odayı alır; açık odada `BrowserPeerRecoveryError` nedeni
`room-still-open` ile reddedilir. Yeni oda oluşturulamazsa neden
`new-room-create-failed` olur ve güvenli yeni denemeye izin verilir. İptal
sinyali yeni oda kurulurken gelirse kurulum başarısız sayılır; gecikmiş
signaling capability alınırsa hemen kapatılır.

```ts
const room = await createBrowserOwnerPeerRoom({
  signaling,
  ice: { mode: "direct-preferred", relays: [relay] },
  onMessage: ({ text, sender }) => displayPrivateMessage(text, sender),
  onTransportAvailability: available => updateConnectionIndicator(available),
});
// onState "closed" olduğunda host/orkestrasyon recovery'yi başlatır.
const freshRoom = await room.recover({
  signaling,
  ice: { mode: "direct-preferred", relays: [freshRelayCredentials] },
  onMessage: ({ text, sender }) => displayPrivateMessage(text, sender),
});
sharePrivately(freshRoom.invite);
```

SDK kendiliğinden recovery başlatmaz veya davet yayınlamaz; callback yalnızca
host'un açık eylemi tetiklemesi için uygundur. Recovery oda geçmişini, mesajları
ve eski anahtarları taşımaz. Bu davranış uygulama seviyesinde otomatik
yeniden katılma ya da veri kurtarma garantisi vermez.

### İzole Chromium ve TLS TURN deneyleri

`npm run build` sonrasında, sadece loopback erişimli test ortamında
aşağıdaki betiği kullanın. Sandbox etkin Chromium, Playwright, coturn,
OpenSSL ve certutil kurulu olmalıdır. Workerd deneyi için mevcut worker
fixture'ının yerel bağımlılıklarını da hazırlayın.

```sh
UAP_RTC_LOOPBACK=1 \
PLAYWRIGHT_MODULE=/absolute/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/chromium \
UAP_TURN_SERVER=/absolute/turnserver \
UAP_PEER_ICE_EXPERIMENT=direct \
node scripts/peer-browser-live-smoke.mjs
```

- `direct` modunda iki taraf direct-preferred kullanır. Sahibin SDP teklifinde
  hem host hem relay adayı bulunduğu ve buna rağmen seçili çiftin host–host
  olduğu gerçek istatistikten doğrulanır. Misafirin SDP yanıtında host adayı
  gerekir; doğrudan yol hızlı kurulduğunda Chromium yanıtı yalnız host adayıyla
  tamamlayabildiğinden iki tarafın da relay adayı yayımlaması garanti edilmez.
- `mixed` modunda owner direct-preferred, guest relay-only kullanır.
  Guest doğrudan aday sunamaz. Test, seçili yolda guest'in TLS relay
  adayını kullandığını istatistikten doğrular.
- `relay-only` modunda her iki taraf TLS relay seçer.
- `UAP_LOCAL_WORKER=1` ile aynı deney, mevcut yerel Workerd fixture'ının
  HTTP sinyalleşmesini kullanır. Aksi halde yerel bellek içi fixture kullanılır.

Test hostları ve TURN hizmeti loopback'tedir. Karma politika deneyi fiziksel
WAN/NAT testi veya bağlantı kesilmesinden sonra otomatik fallback kanıtı
sağlamaz.


28 Aralık doğrulamasında Node 24, sandbox açık Chromium 158, yerel coturn
4.6.1 ve gerçek yerel workerd/SQLite DO ile üç mod geçti: direct modunda
sahip host+relay teklif etti, misafir host yanıtladı ve iki yön host–host
seçildi; mixed modunda sahibin host adayına karşı misafirin seçili yerel
TLS relay adayı doğrulandı (host–relay); relay-only modunda iki tarafın
seçili yerel relay protokolü TLS idi. Testler geçici NSS sertifika güveni
kullandı, TLS bypass yoktu. Mailbox yerel kapatma yanıtı sonrası eski iki
yetkiye 403 döndü; şifreli mesajlaşma devam etti, mesajlar/TURN parolası
ve davet/yetki token'ları sinyalleşme gövdesine gitmedi. Son olarak owner
close misafiri kapattı. Bu, gerçek yerel seçili yol doğrulamasıdır; fiziksel
WAN veya ağ değişimi sonrası otomatik ICE restart/fallback kanıtı değildir.


### Aynı yerel sinyal hizmetinde iki bağımsız TLS TURN odası

```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
MINIFLARE_MODULE=/mutlak/miniflare/dist/src/index.js \
UAP_TURN_SERVER=/mutlak/turnserver \
UAP_RTC_LOOPBACK=1 node scripts/peer-multiroom-turn-live-smoke.mjs
```

`UAP_TURN_LIBRARY_PATH` isteğe bağlı, güvenilir izole coturn kütüphane
dizini içindir. Aynı **yerel** Workerd/SQLite DO ve coturn sürecine bağlı
dört sandbox'lı Chromium bağlamı kullanıldı. İki ayrı sahip odası misafir
katılmadan önce eşzamanlı açıldı; bir odanın sahip token'ı veya davet bileti
öbür oda için 403 aldı. Her iki bağlantı hazır olunca iki mailbox
temizlendi ve eski sahip/misafir yetkileri ile davet biletleri 403 aldı.
Dört gerçek seçili ICE yolu relay–relay ve yerel relay protokolü TLS idi.

A ve B odalarının her iki yönünde aynı anda farklı sentetik mesajlar
gönderildi; diğer odaya sızıntı olmadan ve sinyal HTTP istek sayısını
artırmadan ulaştı. A sahibi ayrılınca sadece A misafiri kapandı; B odası
hazır ve TLS relay yolunda kaldı, yeni mesaj aldı, ardından B de kapandı.
Sinyal istekleri yalnız izinli signaling alanlarını içerdi; uygulama
mesajları, davet sırları, bilet, yetki ve TURN parolaları gövdelere gitmedi.
Geçici tarayıcı, coturn ve worker fixture temizliği tamamlandı. Node 24.24.0
ve Node 22.19.0 ile gerçek yerel test geçti; genişletilmiş runner'da `UAP_TURN_SERVER`
verildiğinde ayrı senaryo olarak çalışır. Bu kontrollü iki oda testidir,
fiziksel cihazlar arası WAN/NAT, genel multi-tenant servis izolasyonu
veya saldırgan host ortamı güvenliği iddiası değildir.
