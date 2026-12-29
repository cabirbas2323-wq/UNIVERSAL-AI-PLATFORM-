# Standalone P2P oda prototipi (yerel UI)

Bu deneysel sayfa ana dashboard veya ajan yönetimiyle birleşmez; yalnızca iki eş arasında yerel metin gösterir. Ağ servisi yoksa çalışmaz. Gerçek Cloudflare deployment yapılmamış, iki gerçek cihaz/Chrome/TURN doğrulanmamıştır.

## Kullanım

1. Operatör, daha sonra dağıtılacak HTTPS sinyalleşme servisinin güvenilir origin'ini ve oda açma anahtarını sağlar. Bu anahtar AI hesabı parolası/API anahtarı değildir.
2. Her iki kişi aynı HTTPS sinyal origin'ini girer. Oda sahibi yalnız oda açarken geçici operatör anahtarını girer. Misafir bu anahtara ihtiyaç duymaz.
3. Oda sahibi oluşturulan özel daveti, güvendiği misafire ayrı güvenli kanaldan iletir. Davet tek kullanımlık bilet ve şifreleme sırrını içerir. Mesaj servisine tam davet yollanmaz. UI daveti kanonik HTTPS origin + ham v1 özel davet zarfı taşır; kullanıcı misafir tarafında origin'i ayrıca açıkça girer, eşleşmezse provider çağrısı yapılmaz. Ham SDK davetleri UI tarafından kabul edilmez. SDK wire formatı değişmez.
4. Her uç varsayılan host-only ICE'i kullanabilir veya kendi cihazında kullanıcı/operatörce sağlanan STUN ve kısa ömürlü TLS TURN ayarını açıkça seçebilir. STUN sunucusu uç public IP adayını görebilir. `direct-preferred` doğrudan + açıkça girilmiş STUN/TURN adaylarına izin verir; `relay-only` sadece TURN'dür ve hata halinde host-only/direct fallback yapmaz. STUN/TURN ayarları form submit sırasında silinir, davet/sinyal payload'ında bulunmaz.
5. Misafir daveti yapıştırır. Durum yalnız kriptografik key-confirmation ile **Şifreli oturum hazır** olur. Metin dışında eylem, dosya erişimi veya AI komutu yoktur.
5. Oda sahibi/guest ayrılırsa oda kapanır; yerel geçmiş, form içeriği ve davet temizlenir. Sistem clipboard'una kullanıcının açık tıklamasıyla kopyalanan davetin ayrıca kullanıcı tarafından temizlenmesi gerekir.

Operatör anahtarı JS paketinde gömülü değildir; parola alanı submit anında temizlenir. Controller yalnız create için geçici token'lı provider oluşturur ve token referansını ilk kullanım/iptal anında bırakır. Sonraki işlemler token'sız provider üzerinden hesap kapsamı olmayan ilgili owner/guest sinyal capability ile gider. Geçici anahtarın JS veya ağ kütüphanesi belleğinde mutlak sıfırlanması garanti değildir. Sadece güvendiğiniz operatör ve origin ile kullanın.

## Dosyalar

- public/peer-room.html, peer-room.css, peer-room-ui.js: bağımsız sayfa, responsive ve klavye/etiket destekli. DOM insert yalnız textContent; hiçbir mesaj HTML/komut olarak işlenmez.
- src/collaboration/peer-room-controller.ts: DOM'suz dependency-injected controller. SDK, provider ve render callbacks inject edilir. Abort + generation guard eski async sonuçları yok sayıp kapatır. Gönderim çakışması engellenir; transcript en fazla 100 kayıt/100.000 UTF-16 karakter, mesaj başına en fazla 4000 karakter. Bellek dışında storage/cookie/IndexedDB/URL/log kullanılmaz.
- src/tests/peer-room-controller.test.ts: sahte SDK/provider ile owner/guest, token tek kullanım, kapatma/temizleme, hazır olma koşulu, stale callback/sonuç, send çakışması, sınırlar, hata mesajı gizliliği doğrulanır.

## Entegrasyon planı (root/server)

Sayfa mevcut loopback-only dev sunucuda GET /peer-room (kaynak ve derlenmiş entry point) rotasına bağlandı. npm run build sonrasında aşağıdaki **tam dosya allowlist'i** /peer-sdk/<dosya> yolundan sunulur; tüm dist ağacı açılmaz. Başka dosya adları, query, slash, traversal ve cross-origin erişimi reddedilir. Dev tsx akışı için de önce build gerekli; SDK modülleri yoksa 503 döner.

- public/peer-room.html (örn. GET /peer-room), public/peer-room.css, public/peer-room-ui.js
- dist/collaboration/peer-room-controller.js
- dist/collaboration/peer-browser-room.js
- dist/collaboration/peer-browser-session.js
- dist/collaboration/peer-webcrypto.js
- dist/collaboration/peer-negotiation.js
- dist/collaboration/peer-sdp.js
- dist/collaboration/http-signaling.js
- dist/collaboration/http-signaling-protocol.js

UI'nın runtime importları ilk iki SDK modülü ve HTTP sağlayıcıdır. Diğerleri transitive closure. Node crypto, hesap yönetimi, sqlite, ACP/MCP, server dosyaları bu rotada yayınlanmamalı. HTTP sağlayıcı birleştirildi; HttpSignalingProvider({endpoint, provisionToken}) ve tam browser ESM import closure kaynak/derlenmiş server HTTP testlerinde doğrulandı. Sayfanın served JS başlangıç aşaması DOM contract harness'ta hiçbir fetch başlatmadı.

HTML yanıtı için önerilen CSP:

    default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://<izinli-sinyal-origin>; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'

Operatör origin'i önceden sabitse yalnız o connect-src origin'ini açın. Geliştirme sırasında UI'da kullanıcıya serbest HTTPS origin girdirmek gerekiyorsa daha geniş connect-src https: gerekir; bunu üretime açmayın. HTTPS fetch ve cross-origin CORS preflight izinleri sinyal servisi tarafında açıkça ayarlanmalıdır. WebRTC ICE ağ erişimini yalnız CSP ile kontrol ettiğinizi varsaymayın. Diğer öneriler: Cache-Control: no-store, Referrer-Policy: no-referrer, X-Content-Type-Options: nosniff, Permissions-Policy: camera=(), microphone=(), geolocation=(). Inline script/stil veya harici CDN gerekmez. Mevcut Host/Origin, loopback ve yerel auth kısıtları gevşetilmemelidir.

## Doğrulama / kalan işler

    npm run check
    npm run build
    node --check public/peer-room-ui.js
    node --import tsx --test src/tests/peer-room-controller.test.ts
    node --import tsx --test src/tests/*.test.ts

Controller testleri gerçek browser DOM/screen reader veya canlı WebRTC testi değildir. UI'nın gerçek tarayıcı smoke testi, canlı HTTP provider bağlantısı, gerçek Cloudflare deployment ve NAT/TURN doğrulaması açık kalır. Server rota allowlist/CSP ve cross-origin reddi iki entry point için doğrulanmıştır. Gerçek kullanıcı/hesap kimliği, doğrulanmış oda sahibinin kimliği, güvenlik denetimi ve ana dashboard entegrasyonu yapılmamıştır. Ayrıntılı güvenli kurulum için [PEER_SAFE_SETUP_TR.md](PEER_SAFE_SETUP_TR.md) bakın.
