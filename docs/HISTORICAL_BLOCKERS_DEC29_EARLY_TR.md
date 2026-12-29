# BLOCKERS (29 Aralık 2026)

## Ürün güvenliği ve kullanıcı kurulumu

- Mevcut room-create API'si `SIGNALING_OPERATOR_TOKEN` bekliyor. Bu Worker runtime secret aynı kaldığı sürece tekrar kullanılabilir; UI alanını temizlemesi yalnızca istemci form state'ini kaldırır. API tarafında kısa ömürlü, oda kapsamlı, tek kullanımlı/replay'e dayanıklı owner grants veya güvenilir kimlik doğrulama broker'ı yok.
- Sıradan oda sahibi/misafirin Cloudflare/Termux kurması ya da paylaşılan operatör secret'ı bilmesi ürün hedefi değildir. Güvenli owner provisioning için önce kimlik/owner kanıtı, scoped grant minting, süre sonu, tek kullanımlılık/replay koruması, iptal ve abuse/rate limiting tasarlanıp test edilmelidir. Anonim create açmak bu blocker'ı çözmez ve uygulanmamalıdır.
- Kullanıcı ayrı sohbetinde mevcut pilotun kurulduğunu ve anonim create'in `403` döndürdüğünü bildirdi. Bu dal canlı pilotu incelemedi, bağımsız doğrulamadı, ayarlarını veya secret'larını okumadı/değiştirmedi ve deploy yapmadı.

## Gerçek ağ / tarayıcı kanıtı

- UI, gerçek paylaşılan Chromium'da açıldı; güvenli varsayılan ve ICE seçeneği/alanları görüldü. Bu, başarılı RTC bağlantısı kanıtı değildir.
- Headless gerçek Chromium RTC smoke, mevcut `/usr/lib/chromium/chrome-sandbox` owner/mode güvenlik kontrolünde abort oldu. Sandbox devre dışı bırakılmadı. Dolayısıyla yeni ICE UI'sı için yerel gerçek iki bağımsız context + Workerd + TURN relay e2e kanıtı yok.
- Bu ortamda Workerd/Miniflare, coturn ve Bun CLI bulunmadı; Node 22 bulunmadı. Kontrol/build/testler yalnız Node 24.22.3'te yapılabildi. Gerçek WAN, başka platform/Windows ve harici STUN/TURN provider davranışı doğrulanmadı.
- Cloudflare ücretsiz kota veya canlı pilot davranışı varsayılmadı; hiçbir harici servis testi ya da deployment yapılmadı.

## Sonraki güvenli adım

Önce owner kimliği doğrulayan güvenilir bir provisioning broker'ı ve kısa ömürlü oda-kapsamlı grant protokolünü tasarla; server-side replay/revoke/rate-limit kontrolleriyle yerel test et. Ardından iki ayrı Chromium context, lokal Workerd/SQLite DO ve kontrollü TLS TURN ile doğrudan bağlantı başarısızlığı, relay-only, close/revoke/replay ve oda izolasyonunu çalıştır. Gerçek WAN/Cloudflare pilotunu ayrıca, açıkça yetkilendirilmiş ve secret'ları koruyan bir test penceresinde doğrula.
