# 29 Aralık 2026 · 12.00 TRT teslim planı

## Başlangıç ve kapsam

- Hedef: `dot/dec29-1200`; kaynak commit `63289207267b8a366b0c44a0be5f7e99cf2f53b5`, tree `a7cf1ed20460899f4b6874bd990952f67a22d56b`.
- Ana checkout ve geçmiş teslimler değişmeden ayrı worktree'de çalışılır. Cloudflare hesabı, secret, ücretli servis, WAN veya deploy kullanılmaz.
- Ölçüt: yalnız test/kanıt üreten dar değişiklikler; deneysel ve güvenlik sınırları kullanıcıya açıkça görünür.

## Öncelikli aşamalar

1. **P0 — Kaynak ve kanıt denetimi (şimdi).** Başlangıç SHA/tree/working tree'yi doğrula; P2P UI, SDK ICE, signaling, grup sahipliği, izinler, mevcut regresyon ve canlı fixture testlerini incele. Varsayılan host-only politikasını ve nelerin kanıtlanmadığını kaydet.
2. **P0 — Bağlanabilirlik ve güvenli kullanım (uygulanabilir küçük dilim).** Host ve misafir için isteğe bağlı, sayfa belleğinde kalan TLS TURN yapılandırmasını ve açık doğrudan/relay-only seçimini sun; konfigürasyon/secrets paylaşılmasın, davet ve signaling protokolü aynı kalsın. Origin/URL/host doğrulaması ve varsayılan kapalı davranış korunur. Failures için kısa, dürüst, sonraki adımı söyleyen tanı metni ekle.
3. **P0 — Regresyon ve iki uçlu pilot.** Geçersiz/expired secret, yanlış origin, farklı iki ayrı peer ayarı, eski davet biçimi, signaling payload gizliliği, revoke/close/replay/oda izolasyonu, host-only varsayılanı ve relay-only seçimi test edilir. Fixture verileri sahte olarak etiketlenir. Yerel iki cihaz benzetimi için bağımsız browser context + Workerd/SQLite varsa çalıştır; kontrollü yerel TURN sağlanıyorsa yalnız loopback TLS relay kanıtı ekle. Gerçek WAN/Cloudflare iddiası yok.
4. **P0 — Türkçe kurulum ve teşhis.** Oda sahibi ile misafir gereksinimleri, Worker runtime secret ile owner provisioning input'unun aynı secret olduğunun ve form temizliğinin server-side one-time yetki sağlamadığının açıklanması, yerel/uzak pilot adımları, owner-mediated trio sınırı, Windows/provider/WAN kapsamı ve yaygın hata yönlendirmeleri.
5. **P1 — Doğrulama ve kalıcı teslim.** Bun frozen, check/build/tam test, mevcutsa Node 22 ve 24, browser fixture. 11.30 TRT'de yeni kapsamı kapat; 11.45 TRT'ye kadar kaynak ZIP, cumulative patch, SHA-256 manifest, test logları, Türkçe rapor ve `BLOCKERS.md` üretip Library'ye sakla. Kesin 12.00 TRT'de son commit/tree/diff özeti.

## Kabul ve durdurma koşulları

- Her aşama güvenli varsayılan, başarısızlık davranışı ve test ile bitmeden “tamamlandı” sayılmaz.
- Eski checkout, main ve diğer branch/PR/deploy değişmez. Yalnız bu yeni branch'e doğrulanmış normal push yapılabilir; başarısız/eksik GitHub erişiminde yerel teslim tutulur.
- Zaman veya araç engeli varsa eldeki doğrulanmış kaynak ve kayıtlar saklanır, blokaj ve sonraki mantıklı adım açık yazılır.

## 29 Aralık ara durum

- **1. aşama tamamlandı:** temiz çalışma ağacı ve istenen SHA/tree doğrulandı; worktree'de `dot/dec29-1200` açıldı. İlk checkpoint `fe2d9c6`.
- **2. aşama tamamlandı:** iki uç ve trio owner UI'sı açık host-only/direct-preferred/relay-only seçeneği sunuyor; direct mode'da opsiyonel STUN, TURN için yalnız TLS/TCP. TURN credentials sayfa belleğinde kalıyor, form submit ile siliniyor, davet/signaling'e aktarılmıyor. Grup politikası group close'a kadar sabit; uç kendi credentials'ını yerel girer.
- **3. aşama kısmi:** host-only/STUN/relay validation, policy transfer, redaction, request/secret isolation, room/group revoke+close, old invite replay ve server allowlist regressions tests passed. Gerçek UI sayfaları shared Chromium'da yüklendi; relay seçimi alanları görüldü. Headless Playwright RTC smoke launch, mevcut `/usr/bin/chromium` sandbox helper yapılandırması nedeniyle abort oldu. Bu nedenle bu turun UI değişikliğinin gerçek RTC/Workerd/Coturn e2e doğrulaması yok.
- **4. aşama tamamlandı:** [güvenli P2P kurulum ve tanı](PEER_SAFE_SETUP_TR.md) eklendi; signaling Worker token ile misafir provisioning token farkı, direct/relay seçimi, owner-mediated trio ve WAN/Windows/provider sınırları açık.
- **Yeni doğruluk düzeltmesi:** `SIGNALING_OPERATOR_TOKEN` Worker secret'ı tekrar kullanılabilir; UI formunun temizlenmesi server-side one-time yetki değildir. Kullanıcının ayrı sohbetten bildirdiği pilot/anonim-create `403` sonucu ayrıca kaydedildi; bu branch canlı ayarı bağımsız doğrulamadı ve değiştirmedi.
- **Owner provisioning kararı:** sıradan kullanıcının Cloudflare/Termux/paylaşılan operator secret gereksinimi ürün hedefi olarak kaydedildi. Güvenli owner identity/auth broker ve scoped short-lived grants/replay/revoke/rate-limit katmanı mevcut olmadığından anonim create açılmadı; açık blocker ve sonraki adım [BLOCKERS.md](../BLOCKERS.md) içinde.
- **Son doğrulama:** Node 24.22.3 altında check/build ve tüm test paketi başarılı (517/517); offline smoke tamamlandı. Node 22/Bun, browser RTC+Workerd+TURN gerçek e2e ve WAN bu ortamda doğrulanmadı; ayrıntı [BLOCKERS.md](../BLOCKERS.md).
- Şu ana kadarki tam Node suite bir koşuda **516/516** geçti (Node 24.22.3). Güvenli bağlanma tanı metninin son revizyonu hedefli suite'te 19/19 geçti; son tam suite tekrar koşulacak.
