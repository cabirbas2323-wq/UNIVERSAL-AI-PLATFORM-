# Universal AI Platform — 29 Aralık ara/son teslim raporu

## Kapsam

Başlangıç SHA `63289207267b8a366b0c44a0be5f7e99cf2f53b5` ve tree `a7cf1ed20460899f4b6874bd990952f67a22d56b` doğrulandı; çalışma `/workspace/uap-dec29-1200` izole worktree'sindeki `dot/dec29-1200` dalında yapıldı. Son commit `6074a399a13ed157a81d8c74ee473d955274fad4`, tree `c084894e8a802ac1d65e0d18af6d69244da9fc40`; tabandan 20 izlenen dosya değişti. Ayrı remote dalı bu SHA'da doğrulandı. Başlangıç çalışma ağacı korunmuştur. Bu dalda host-only (varsayılan), opsiyonel STUN/TLS TURN direct-preferred ve TURN-only relay ICE seçenekleri, güvenli URL/credential doğrulamaları, yalnız UI'da yerel ayar ve sanitized ICE path tanısı; ikili ve owner-mediated grup akışı için güncellendi. STUN sağlayıcısının public IP ICE adayını görebileceği açıklanır. Üçlü sohbet direct mesh/E2E grubu olarak tanıtılmıyor.

## Son doğrulama

- Node `v24.22.3`: `npm run check` başarılı.
- `npm run build` başarılı.
- `npm test`: 517 passed, 0 failed.
- `npm run smoke`: mock ACP ile offline MVP smoke başarılı; gerçek hesap/provider/cloud kullanmaz.
- Gerçek UI, paylaşılan Chromium'da açıldı ve bağlantı seçenekleri kontrol edildi. Bu, başarılı gerçek RTC bağlantısı kanıtı değildir.
- Gerçek headless Chromium RTC denemesi sistemin mevcut sandbox helper owner/mode kontrolünde durdu. Sandbox devre dışı bırakılmadı. Workerd/Miniflare, coturn, Node 22 ve Bun bu ortamda yoktu. Canlı Cloudflare, WAN, uzak STUN/TURN, Windows doğrulanmadı.

## Cloudflare provisioning

`SIGNALING_OPERATOR_TOKEN`, Worker secret binding'inde tutulması gereken ve create endpoint'te sunucu tarafında tekrar kullanılabilen bir operatör secret'ıdır. Form alanını temizlemek secret'ı server-side one-time yapmaz. Kullanıcı ayrı sohbetinde canlı pilot kurulumunu ve anonim create için 403 gördüğünü bildirdi; bu dal canlı servise bağlanmadı, bağımsız doğrulamadı veya ayarlarını değiştirmedi. Normal kullanıcıya shared secret/Cloudflare/Termux yüklememek ürün hedefidir. Anonim create açılmadı. Güvenli user/owner kimliği, scoped kısa ömürlü grant, replay/revoke ve abuse-limit çözümü kapsam dışında kaldı; açık blocker ve önerilen sonraki adım `BLOCKERS.md` içindedir.

## Teslim durumu

Tam test logları `test-logs/` altında; başarısız sandbox RTC denemesinin kaydı da eklenmiştir. Kaynak arşivi, kümülatif patch ve SHA-256 manifest teslim paketinde ayrıca üretilir. Dal yalnızca test edilmiş ve kapsamı dar değişiklikler için kullanılmıştır; ana dala merge/push, deploy veya canlı secret/config değişikliği yapılmamıştır.
