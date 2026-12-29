# Grup P2P bağlantı yolu tanısı

**Taban:** `99535b6ab973bf90de5553fbc2862f26ddcf7a72` (`dot/dec29-1200`)

## Amaç

Grup ekranında her bağımsız owner↔guest bağlantısı için seçili ICE candidate-pair'in adres içermeyen özetini göster. Bu, bağlantı tanısıdır; WAN/TURN hizmetinin erişilebilirliğini, uçtan uca teslimi veya trio grubunun mesh/E2E olduğunu kanıtlamaz.

## Davranış ve güvenlik sınırı

- ICE stats sadece peer `ready` olduktan sonra ve o üyelik/connection hâlâ geçerliyken okunur. Her istek 1 saniyeyle sınırlı; timeout/reject/eksik stats sonucu `Bağlantı yolu doğrulanamadı` olur ve messaging readiness'i değiştirmez.
- UI yalnız `Doğrudan P2P`, `TURN rölesi (TLS/TCP/UDP)` veya doğrulanamadı gösterir. IP, candidate address, port, relay URL, TURN user/credential, invite veya message UI tanısına eklenmez.
- Member revoke/remove, room close ve yeni generation geç gelen stats sonucunu atar.
- ICE varsayılanı host-only kalır. Grup ve trio signaling/provisioning sözleşmesi, private metin akışı ve grant tüketimi değişmez.

## Doğrulama sınırı

Sentetik `RTCPeerConnection.getStats` fixture'ları selected-pair sınıflandırmasını, stale state'i ve hanging stats davranışını sınar. Gerçek iki cihaz, TURN server, WAN ve Cloudflare pilotu bu testlerden kanıtlanmaz. Stage 8 dosya transferi contract'ı ve root-owned Workerd/Chromium smoke scripts değişmez.
