# İki eşli oda — yerel host API (deneysel)

Bu belge önceki `PEER_MESSAGES.md` prototipindeki **gelecek iş** olarak listelenen host/transport katmanının bir bölümünü tamamlar. Üretime hazır değildir. Cloudflare, TURN, gerçek cihazlar arası bağlantı, kullanıcı hesabı kimliği, dashboard ve ana platform oda sistemi entegrasyonu henüz yoktur.

## Mimari ve sınırlar

- `signaling.ts`: bellekteki, en çok 64 bağlantı ve 5 dakikalık TTL ile sınırlandırılmış yerel sinyalleşme referansı. Odayı oluşturanın yetki anahtarı host içinde kalır; misafir tek kullanımlık ayrı bir bilet alır. Yalnız bir tamamlanmış teklif/yanıt (SDP) ile değişim yapılır. Mesaj, sonuç, AI hesabı/anahtarı, dosya ya da şifreleme davet sırrı bu servise verilmez.
- `peer-sdp.ts`: browser ve Node için ortak, veri kanalı dışındaki medya bölümlerini reddeden sınırlı SDP denetimi. 16 KiB toplam, 256 satır, 1 KiB/satır, 32 ICE adayı; aday sayı/port/component/transport ve kimlik doğrulama öznitelik denetimleri. Tam SDP ayrıştırıcısı veya veri sızıntısı önleme (DLP) değildir: izin verilen SDP alanlarına kötü niyetli veri yine gizlenebilir.
- `peer-negotiation.ts`: host'un sağladığı bir `RTCPeerConnection` fabrikası veya tarayıcının yerleşik API'si üzerinden owner/guest, non-trickle teklif/yanıt oluşturur. ICE toplamanın tamamlanmasını bekler; konuk bileti yalnız bir kez kullanılır. İkinci/veri dışı kanal kabul edilmez. İptal, zaman aşımı ve kapanış yerel peer connection ile geçici sinyal yetkisini temizler. STUN/TURN varsayılan olarak kullanılmaz; gerekiyorsa host açıkça ICE yapılandırması sağlar. **Açık bir RTCDataChannel tek başına güvenilir kimlik veya şifreli mesaj oturumu anlamına gelmez.**
- `peer-data-channel.ts`: güvenilir, sıralı, kayıpsız `RTCDataChannel` uyumlu host transport adaptörü. Davet HMAC kanıtı + yeni nonce'lardan türetilmiş AES-GCM anahtarları + şifreli çift yönlü key-confirmation sonrasında *ready* durumuna geçer. Tek yönlü/replay edilmiş hello oturumu hazır göstermez. Metin ve iki sınırlı dahili yaşam döngüsü kaydı (`confirm`, `close`) şifreli ve kimlik doğrulamalıdır. Kontrol kaydı araç çalıştırmaz, prompt veya işlem çağrısı taşımaz. 34 KB wire frame ve 256 KiB tampon sınırı; aşırı büyük, ikili, sırasız, hatalı veya tekrarlı veri oturumu kapatır. Başarısız gönderim tekrar kullanılamayacak şekilde kapatır; backpressure nedeniyle başlamamış gönderim sıra numarası tüketmez.
- `peer-room.ts`: yukarıdaki katmanları birleştiren host API'si. Davet sırrı sinyal bağlantı kimliğine bağlıdır. Misafir davet paketi içindeki yalnızca `{connectionId,ticket}` bilgisi sinyal servisine gönderilir. Oda **ready** ancak şifreli key-confirmation'dan sonra açılır. Owner veya guest ayrıldığında iki eşli oda kapanır; tekrar bağlanmak için yeni davet gerekir. Kapanma/transport hatası/timeout anahtarları en iyi çaba ile sıfırlar ve geçici sinyal yuvasını kapatır. Uzakta kapanma kaydının ulaştırılamadığı durumda transport kapanışı veya arıza olayı gerekir; ağ kesintisinde algılama anlık olmayabilir.

## Host'tan kullanım

Node kriptografi modülü kullanıldığı için `PeerDataSession` doğrudan sıradan browser sayfasında çalışmaz. Bu API, güvenli Node/desktop host'ta uygun RTCDataChannel implementasyonu veya dikkatlice yetkilendirilmiş bir yerel köprü ile kullanılmak içindir. Bu Node host yolunun tarayıcıya taşınması için köprü hâlâ yoktur; daha sonraki saf WebCrypto/browser SDK uyarlaması ayrı olarak [PEER_BROWSER_SDK_TR.md](PEER_BROWSER_SDK_TR.md) ve yerel [P2P arayüzünde](PEER_ROOM_UI_TR.md) açıklanır. Aşağıdaki örnek host sözleşmesini gösterir, gerçek iki cihaz bağlantı demosu değildir:

```ts
import { createOwnerPeerRoom, joinGuestPeerRoom } from "./collaboration/peer-room.js";
import type { SignalingProvider } from "./collaboration/signaling.js";

// Ayrı host'lar için bu sağlayıcılar aynı geçici mailbox'ı erişilebilir
// kılmalıdır. Bellekteki referans yalnız aynı süreçteki testlere uygundur.
declare const ownerSignaling: SignalingProvider;
declare const guestSignaling: SignalingProvider;
declare const ownerRtcFactory: (config: RTCConfiguration) => RTCPeerConnection;
declare const guestRtcFactory: (config: RTCConfiguration) => RTCPeerConnection;

const owner = await createOwnerPeerRoom({
  signaling: ownerSignaling,
  rtcFactory: ownerRtcFactory,
  onMessage: ({text}) => showAsText(text), // HTML olarak yorumlama
});

// owner.invite paketini (guest bileti + özel davet sırrı) özel bir
// kanal üzerinden misafire ver; loglama / URL'ye koyma / sunucuya yazma.
const guest = await joinGuestPeerRoom(owner.invite, {
  signaling: guestSignaling,
  rtcFactory: guestRtcFactory,
  onMessage: ({text}) => showAsText(text),
});
await Promise.all([owner.ready, guest.ready]);
owner.send("Merhaba");
guest.send("Sonuç yalnız bu eşe ulaştı.");
await owner.close(); // guest odası da kapanır
```

`ready` tek kullanımlık hazır olma anını ifade eder; sonraki işlemler için `state` kontrol edilir. OnMessage callback'i uzak metni yalnız kullanıcı arayüzünde gösterir; metni otomatik olarak AI'ya iletmek veya araç çağrısı olarak işlemek yasaktır.

## Doğrulama

```sh
npm run check
npm run build
node --import tsx --test src/tests/peer*.test.ts src/tests/signaling.test.ts
node --import tsx --test src/tests/*.test.ts
```

Testler: sıralı EventTarget tabanlı RTCDataChannel ve RTCPeerConnection doubles, gerçek Node kriptografi ve in-process MessagePort, gerçek bellek içi sinyal mailbox'ı. Tamamlanan ICE toplamadan önce yayın yapılmadığını, yalnız SDP geldiğini, davet biletinin rol ayrımını, private invite bağını, şifreli hazır olmayı, mesajların inert kaldığını, owner kapanışını, kötü SDP ve ekstra kanal reddini, timeout/abort ve hata temizliğini sınar. Chrome/Chromium çalıştırılabilir dosyası mevcut değil (wrapper var, gerçek binary yok); Playwright browser dosyaları, Node RTCPeerConnection/wrtc ve Python aiortc da mevcut değil. Gerçek ICE/DTLS/SCTP ağ testi yapılamadı. mDNS, TCP, IPv6 ve gizlilik amaçlı ilişkili port 0 içeren temsili modern SDP fixture sentetiktir, canlı tarayıcı kaydı değildir.

## Kalan işler / riskler

1. Gerçek WebRTC host köprüsü veya test edilmiş WebCrypto adaptasyonu; iki farklı cihaz ve NAT/TURN testi.
2. Cloudflare'ı yalnız kısa ömürlü sinyalleşmeye bağlayan atomik, rate-limit'li, kimlik/yetki doğrulamalı ağ servisi; gerçek quota/maliyet ve gizlilik incelemesi.
3. Gerçek kullanıcı hesabı kimliği ve güvenilir oda sahibi doğrulaması, davet revocation, kötüye kullanım koruması ve çoklu katılımcı üyeliği. Mevcut özel davet yalnız sırrın elde bulunduğunu kanıtlar; sızarsa diğer sahipleri de rol taklidi yapabilir. Şifreleme PSK prototipidir ve ileri gizlilik/üretim güvenliği iddiası yoktur.
4. Ana room/dashboard entegrasyonu, açık insan onayı ile AI'ya mesaj iletme, gerçek kullanıcılar ve ağ yük testi.
5. Sunucu mesaj/sonuç saklamayacak; TURN gerekiyorsa yalnız şifreli trafik relay'i olacaktır. Ağ sinyal sağlayıcısı ayrıca SDP'ye gizlenmiş veri riskine karşı bağımsız inceleme gerektirir.
