# Universal AI Platform · Stage 2 raporu

**Tarih:** 29 Aralık 2026
**Dal:** `dot/dec29-1200`
**Temel:** `0350929fe24810fbec98e758d3375041c321ec54` (tree `9d15b8340e2cb58dd9fd028bbebf25d6973e11b7`)

## Sonuç

Ana ekrandan açılan pair, grup ve deneysel trio mesajlaşma akışlarına isteğe bağlı ICE ayarları eklendi. Host-only varsayılandır. Direct-preferred, isteğe bağlı STUN ve geçici TLS TURN kullanır; relay-only yalnız doğrulanmış geçici TLS TURN ile çalışır. TURN kimlik bilgileri yerel sayfa belleğinde kalır, davet veya signaling payload'ına eklenmez, form kapanırken temizlenir. Grup başladıktan sonra ICE politikası sabitlenir. Trio'da her cihaz kendi ağ yolunu seçer ve her bağımsız oda için ayrı create grant gerekir.

Ana sayfalar artık global `SIGNALING_OPERATOR_TOKEN` istemez. Yetkili operator aynı secret ile `/v1/signaling/grant` üzerinden beş dakika geçerli, tek başarılı create hakkı olan rastgele `uapg1_…` bearer grant üretir; `/revoke-grant` ile kullanılmamış grant'i iptal eder. Durable Object yalnız SHA-256 grant hash'ini tutar; room oluşturma ve grant tüketimi tek atomic transaction içindedir. Süre, replay ve revoke kontrolleri, dakikalık issue bütçesi, outstanding grant sınırı ve hash-only 24 saatlik son olay kaydı eklendi. Legacy SDK doğrudan operator-secret create API'si geriye uyumluluk için durur; public UI bunu reddeder. Bu grant kullanıcı kimliğini doğrulamaz: güvenli kanalla doğru oda sahibine verilmelidir.

## Doğrulama

- Node 22.13.0: `npm run check`, `npm run build`, bütün `src/tests/*.test.ts` (**521/521**), `npm run smoke` geçti.
- Node 24.22.3: aynı check/build/test/smoke zinciri geçti (**521/521**).
- Pair, group ve trio UI'ları yerel Chromium'da açıldı; dialog varsayılanları, grant girişleri ve ICE kontrolleri görüntülendi. Bu görsel/UI kontrolü gerçek peer bağlantısı kanıtı değildir.
- Smoke raporu mock ACP/provider süreçlerini kullanır; gerçek AI hesabı veya üretim kimlik doğrulaması değildir.
- Bu stage-2 kodu için gerçek Cloudflare Worker/SQLite DO deploy'u, kontrollü TURN relay veya gerçek WAN peer e2e çalıştırılmadı. Kullanıcının ayrı sohbetinde belirttiği pilot 403 durumu burada bağımsız doğrulanmadı.

## Güvenli sınırlar ve blocker'lar

- Bu branch deploy edilmedi; mevcut live Worker yeni `/grant` route'larını içermiyorsa UI'dan verilen `uapg1_…` kodunu kabul etmez. Canlı pilotu değiştirmek bu teslimin dışında kaldı.
- Owner login/identity broker, otomatik ve doğrulanabilir kullanıcı provisioning'i yok. Operator kime grant verdiğini kendi güvenilir kanalıyla doğrulamak zorunda; bearer'ı ilk alan kişi kullanabilir. Anonim oda oluşturma açılmadı.
- Public STUN/TURN sağlayıcıları üçüncü taraftır. Relay-only için kullanıcı kendi TLS TURN servisi ve kısa ömürlü credential sağlamalıdır. Cloudflare ücretsiz kullanım, WAN erişilebilirliği, Windows/provider desteği veya fatura limiti garanti edilmez.
- Grant issuance rate cap ve `SIGNAL_LIMIT` kötüye kullanım/WAF/DDoS veya maliyet garantisi değildir. Canlı deploy öncesi staging e2e, edge rate limit, provisioning/abuse politikası ve bağımsız güvenlik incelemesi gerekir.

## Sonraki adım

Yetkili release sahibi önce bu branch'i ayrı staging Worker'a deploy edip operator grant üretme/revoke, expiry/replay, iki bağımsız Chromium context ile çift cihaz ve TURN relay yolunu doğrulamalı. Sonra oda sahibi kimliğini doğrulayabilen provisioning broker ve abuse kontrolleri tasarlanmalı; güvenli kimlik katmanı olmadan public self-service create açılmamalı.

## Kayıtlar

Node 22 ve Node 24 komut çıktıları `test-logs/` altında; stage-2 için kapsam ve açık sınırlar `STAGE2_BLOCKERS.md` ile `docs/DEC29_1200_STAGE2_PLAN_TR.md` içindedir. Kesin commit/tree, değişen dosya sayısı ve arşiv SHA256 değerleri final teslim manifestindedir.
