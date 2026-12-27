# Chromium, TLS TURN ve yerel workerd

Bu ek, birleşik UAP’nin derlenmiş tarayıcı SDK’sını iki yalıtılmış Chromium bağlamında çalıştırır. Node 22.13.0 ile bellek içi sinyalleşme, Node 24.24.0 ile gerçek yerel workerd/SQLite Durable Object HTTP sinyalleşmesi geçti. coturn 4.6.1 yalnız loopback’te dinledi. Sertifika doğrulandı, yayımlanan ICE adaylarının tamamı relay türündeydi, iki yönlü mesajlar karşı uca ulaştı ve oda sahibi çıkınca bağlantı kapandı. Workerd günlüğündeki iki 403, izin dışı istek kontrollerinin beklenen sonucudur.

## Çalıştırma

Linux’ta güvenilir Chromium, Playwright, coturn, OpenSSL ve NSS certutil kurulu olmalı. UAP kaynak kökünde `npm run build` çalıştırın. `UAP_RTC_ROOT`, `PLAYWRIGHT_MODULE` ve `CHROMIUM_EXECUTABLE_PATH` için mutlak güvenilir yolları ayarlayın, ardından `bash run.sh` çalıştırın. Gerekirse `UAP_TURN_SERVER` ile coturn yolunu belirtin. Yerel workerd turu için ayrıca `UAP_LOCAL_WORKER=1` ve `MINIFLARE_MODULE` yolunu sağlayın.

Fixture geçici bir sertifika ve kimlik bilgisi üretir. Bunlar ZIP’e, ortak Chromium profiline veya kalıcı sistem güven deposuna girmez. Varsayılan Chromium sandbox’ı açıktır. Bu Cloud ortamındaki doğrulamada, yalnız yalıtılmış localhost fixture’ı için `UAP_TURN_FIXTURE_NO_SANDBOX=1` kullanıldı. Önceki kaynak ZIP’i değişmedi.

Bu test bir makinede TLS TURN ve iki Chromium bağlamını kapsar. Doğrudan aday üretimi, iki fiziksel cihaz, dış ağ NAT/TURN ve üretim dağıtımı ayrıdır.
