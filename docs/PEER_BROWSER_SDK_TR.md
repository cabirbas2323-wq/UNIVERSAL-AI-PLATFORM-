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
