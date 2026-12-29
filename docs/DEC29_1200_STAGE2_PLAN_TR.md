# 29 Aralık 12:00 TRT — Aşama 2 uygulama planı

## Başlangıç ve mevcut tasarım

- Başlangıç commit `0350929fe24810fbec98e758d3375041c321ec54`; branch `dot/dec29-1200`. 29 Aralık ilk aşamanın source ZIP'i ve commit'i korunur.
- Worker yalnız kesin `/v1/signaling` route allowlist'i, tek isimli SQLite Durable Object, `SIGNALING_OPERATOR_TOKEN` ve optional `SIGNAL_LIMIT` kullanıyor. Public oda açma `operatorToken` ile korunuyor. DO room owner/guest capability hash'lerini ve guest ticket'ını saklıyor; ticket tüketimi atomik. Oda başına 5 dakika TTL, istek/oda/create bütçeleri mevcut.
- Ürün API'sinde kullanıcı kimliği, Cloudflare hesabı, broker veya owner doğrulaması yok. Güvenilir operatörün token'ı dış kanaldan dağıtması gerekiyor. İstemcideki peer grup create alanı her yeni invite için tek bearer provision değeri alıp formu temizliyor.

## Öncelikli uygulama dilimi

1. **Kullanıcı ana akışı P0:** Ana Ekran → Mesajlaşma pair, ana ekranda group ve deneysel trio yollarına host-only (default), direct-preferred ve relay-only alanlarını bağla. Grant her oda-create başına alınır; trio iki ayrı peer room için iki grant ister. ICE settings invite'e geçmez; her cihaz kendi TURN secret'ını belleğinde tutar.
2. Worker/DO'ya explicit operator-authenticated `grant` ve `revoke-grant` yolları ekle. Grant tam 32 random byte + tanınır `uapg1_` prefix, SHA-256 hash depoda, tek successful room create hakkı, sabit 5 dk TTL, dakika issuance bütçesi ve max outstanding grant sayısı ile sınırla.
3. `create` legacy operator-token API'sini uyumluluk için açık tut; scoped grant yalnız başarılı create'te oda kaydıyla aynı SQLite transaction'da tüketilsin. Paralel replay'de bir create geçsin. Expiry/revoke/replay genel 403; response ve logda ayrıntı/sır yok.
4. DO state'i ayrı versioned storage key'inde tut; room state/migration değişmesin. Expired grant cleanup, 24 saat retention'lı bounded hash-only audit, durable per-minute issuance budget ve optional `SIGNAL_LIMIT` ile yeni route'ları koru. Audit kişi/hesap kimliği iddiası kurmasın.
5. Türkçe onboarding: operatör global secret'ı Worker'da tutup güvenli operator akışından grant verir; owner global secret'ı UI'ya girmez; eski pilot token API compat, ancak önce updated Worker deploy edilmesi gerekir. Auth broker yok ve public anonymous create kapalı. Sahte SQLite fixture ile TTL, atomiklik/replay, revoke, limit, origin/body, audit, logging/data privacy testleri ekle.
6. Bütün suite, build/check, app source/build route tests ve mümkünse iki bağımsız browser context doğrula. Testler bitmeden test dışı davranış / canlı provider / WAN iddiası yok.

## Güven sınırı ve kabul koşulu

Grant yalnızca operatörün izin verdiği tek oda açma yetkisini sınırlar; sahibin platform hesabı/kimliği kanıtı değildir. Token'ı alan kişi ilk create'i gerçekleştirebilir. Grant issuing route hâlâ secret sahibi operatör gerektirir; normal oda sahibi için self-service kimlik/broker bu daldaki güvenli ve mevcut altyapı değil. Public anonymous create kapalı kalır. Runtime Cloudflare config/secrets, canlı pilot, WAN veya deployment değişmez.

## Aşama 2 mevcut kanıt durumu

- Main pair/group/trio source HTML/JS alanları ve controller çağrıları eklendi. CUA'da `/messages`, `/messages-group`, `/messages-trio` açıldı; host-only default, direct mode controls ve relay-only fields görüldü.
- Grant mint/revoke/create testleri eklenip hedefli signaling ve controller/UI testleri 35/35 geçti. Bu aşamada gerçek Cloudflare deployment/runtime yok.
- Sonraki: full suite/build/smoke, final audit invariants, refreshed source ZIP/cumulative patch/log/report/blockers/manifest and Library IDs.

Teslim: yalnız test edilmiş kod, Türkçe operator/owner setup ve threat-model/blocker dokümanı; same branch normal fast-forward push only; source ZIP, cumulative patch, test logs, SHA manifest and Library persistent records. 11:30 TRT sonrası kapsam açma, 11:45 TRT'ye kadar paket, 12:00 TRT kesin bitiş.
