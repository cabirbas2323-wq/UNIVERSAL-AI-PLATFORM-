# Yerel native WebRTC doğrulaması

Bu ek, önceki birleşik UAP teslimindeki derlenmiş SDK’yı gerçek native WebRTC taşımasıyla sınar. Aynı makinede, yalnız makinenin kendi ağ arayüzlerinden gelen host ICE adayları kabul edilir. STUN veya TURN kullanılmaz. İki yönlü WebCrypto mesajlaşması, sinyalleşmenin yalnız SDP taşıması ve oda sahibi kapandığında diğer ucun kapanması sınanır.

Kaynak UAP projesinin `npm run build` ile derlenmiş olması gerekir. Ayrı bir yerel dizine `npm install @roamhq/wrtc@0.10.0` ile MIT lisanslı test bağımlılığını kurun. `UAP_WRTC_MODULE` için yerel paketin `lib/index.js` dosyasının, `UAP_RTC_FIXTURE_ROOT` için UAP kaynak kökünün mutlak yolunu verin. Ardından `node native-webrtc-smoke.mjs` çalıştırın. Dağıtım ZIP’i bağımlılık ikilisi içermez.

Native Node bağlayıcısının bildirdiği, belirtilmemiş teslimat sınırlarına ait eski sayısal sentinel değerleri yalnız iki ucu da denetleyen fixture içinde Web API’deki `null` biçimine çevrilir. UAP uygulama kodu ve önceki ZIP aynıdır.

Node 22.13.0 ve 24.24.0 günlükleri ayrı. Bu deney açık kalan Chromium WebRTC, ayrı cihazlar, NAT/TURN/TLS, canlı Windows UIA veya gerçek sağlayıcı hesabı kabulünü kapatmaz.
