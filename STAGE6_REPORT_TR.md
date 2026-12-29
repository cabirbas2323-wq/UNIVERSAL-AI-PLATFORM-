# P2P/provisioning P0 + P1 ara raporu

## Düzeltmeler

- Ana `/messages` entrypoint artık `peer-browser-room.js` düşük seviye fonksiyonları yerine `peer-sdk.js` wrapper'ını kullanıyor. Önceki doğrudan import, `PeerRoomController`'ın verdiği `{ ice }` ayarını düşük seviyedeki `{ rtcConfig }` alanına çevirmediği için relay-only seçiminde host adaylarını kısıtlamıyordu.
- Regression kanıtı: served `/messages.js` source/build doğru wrapper importunu doğruluyor; main `PeerRoomController`'dan gerçek SDK wrapper'ına kontrollü fake RTC factory testi relay-only politikasının `iceTransportPolicy: "relay"` ve yalnız verilen TLS TURN server olarak uygulandığını doğruluyor. Dış TURN veya gerçek WAN testi değildir.
- Grant expiry pruning ortak helper'a alındı. Yeni `/grant` isteği önce süresi geçmiş grant'i hash-only `expired` audit event'ine çevirir; retention ve son-256 sınırı hem issue hem alarm cleanup'ta uygulanır. Clock advance, alarm daha önce çalışmadan yenileme, sonra alarm ve audit sınırı regresyonu eklendi.
- Trio iki bağımsız room create'inden önce tam iki farklı 49 karakter scoped grant istediğini doğrular. Aynı grant ile iki create'e başlamaz.
- Pair readiness artık optional `getStats()` beklemez. Yol tanısı arka planda en fazla 1 saniye gözlenir; geç/stale generation sonucu kapalı odayı yeniden yazamaz. Hang ve close sonrası geç sonuç testleri eklendi.
- Create 403/429/503 yanıtları yalnız status sınıfından güvenli Türkçe yönlendirmeye çevrilir; server response body veya secret UI'ya yansıtılmaz.

## Doğrulama

Node 22.13.0 ve Node 24.22.3'te check, build, JavaScript syntax ve tam test paketi **529/529** geçti; offline smoke geçti. Stage 6 komut kayıtları `test-logs/stage6-*` altında ve teslim ZIP'indedir.

## Sınırlar

Yerel workerd/Miniflare/Wrangler ve coturn bu ortamda kurulu değil. Gerçek Cloudflare Worker, TURN relay, uzak cihaz/WAN veya Windows/provider davranışı doğrulanmadı. Main entrypoint→controller→peer SDK→RTC config bağı kontrollü RTC fixture ile doğrulandı; bu bir bağlantı başarı testi değildir. Canlı Worker değişmedi.
