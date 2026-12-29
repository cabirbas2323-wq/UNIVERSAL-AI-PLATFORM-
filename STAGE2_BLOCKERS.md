# Aşama 2 — kalan blocker'lar (29 Aralık 2026)

## Operatör ve owner identity sınırı

- Bu branch `grant`/`revoke-grant` API'sini ve public UI'da yalnız scoped create grant kabulünü ekler. Üretimdeki Worker için bu branch dışında, ayrıca yetkili deploy gerekir; bu task canlı Cloudflare'a dokunmadı. Eski Worker `/grant` bilmez ve UI'dan gelen `uapg1_…` token'ı reddeder.
- Owner identity, login, user-to-owner binding veya trusted automatic provisioning broker yoktur. Operator güvenli kanalda grant'i doğru kişiye vermelidir; grant'i alan ilk bearer bir oda açabilir. Bu bir kimlik doğrulama/E2E owner proof değildir.
- Operator grant'i CLI ile alır. UI'da global secret alanı yoktur. API geriye uyumluluk için legacy doğrudan operator-secret create'i kabul eder; non-UI/legacy client'ların operator secret'ını kullanıcıya vermemesi gerekir.
- Hash-only issuance/consume/revoke/expire audit olayları en fazla 24 saat ve son 256 event için DO'da kalır; user identity içermez. App body/header loglamaz; Cloudflare/ön proxy log/retention davranışını bu local doğrulama kanıtlamaz.
- Grant issuance bütçesi bir DO için 8/dakika ve 128 outstanding'dır; create limiti ayrıca vardır. Optional `SIGNAL_LIMIT` ve route admission kapsamı DDoS koruması veya fatura limiti değildir.

## Gerçek ağ ve runtime

- Bu aşamada fake SQLite `AtomicSignalingStorage` ile request/transaction/clock harness testleri var; live Cloudflare Worker, SQLite DO API ve alarm teslimi test edilmedi.
- CUA ile ana `/messages` pair setup, `/messages-group` ve `/messages-trio` UI görüntülendi. Bu görünürlük ve controller/wire fixtures, gerçek grant issuance'dan gerçek peer bağlantısına e2e kanıtı değildir.
- Fiziksel WAN/NAT, TURN relay, uzak provider, Cloudflare pilot, Windows ve provider retention incelenmedi. STUN sağlayıcısı public IP adayını görebilir.
- Node 24'te tam suite/check/build/smoke doğrulanacak. Node 22/Bun, Workerd/Miniflare ve Coturn ancak ortamda güvenli erişim varsa denenebilir; sistem sandbox/Chrome güvenliği gevşetilmeyecek.

## Sonraki mantıklı iş

Yetkili operator, live pilot değişikliğini kendi ayrı release/onay adımında yapmalı; önce staging Worker'da grant API route'larını deploy edip local/controlled test, owner grant issuance/revoke/expired/replay ve dual-browser ICE e2e doğrulamalı. Ürün self-service owner experience için ayrıca gerçek identity/broker ve abuse policy gerekir; bunlar olmadan public anonymous create açılmamalı.
