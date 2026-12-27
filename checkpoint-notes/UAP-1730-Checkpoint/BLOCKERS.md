# Doğrulanamayan / kalan konular
- Gerçek cihazlar arasında WebRTC, Cloudflare Workers ve TURN altyapısı, deploy/hesaplar gerektirir; bu çalışma dağıtım yapmaz.
- Gerçek Claude/Codex/Gemini hesapları ve Windows süreç/masaüstü/smoke testi bu çalışmada yok.
- Üretim kimlik doğrulaması, OS sandbox, gerçek 50 ajan yük testi ve tam evrensel ortam adaptörleri önceki kapsam dışında kalmıştı; bu turun somut değişikliklerine göre aşağıda güncellenecek.
- Bun bu yeniden bağlanışta PATH üzerinde bulunamadı; bağımlılıklar öğlen ayrı kopyanın doğrulanmış node_modules dizininden ayrı kopyalar olarak aktarıldı. Yeni bağımlılık eklenmesi yasak değil ancak kilitli kurulum olmadan doğrulandı denilemez.
- Kullanıcının yerel Codex entegrasyon dalı 62431c3 bu çalışma kopyasına erişilebilir değil; birleştirilmedi.

## 16:55 TRT güncellemesi
- Bun PATH sorunu çözüldü; önceki cache'deki 1.5.0 binary ve yeni yerel cache ile clean lockfile install başarılı.
- Chromium wrapper var, gerçek executable yok. Bu ortamda gerçek tarayıcı render veya cihazlar arası RTC/ICE/DTLS ölçümü yok. WebCrypto ve sahte RTC testi, gerçek WebRTC bağlantısı olarak sunulmayacak.

## 17:06 TRT canlı UI denemesi
- Ayrı geçici HOME/workspace ve memory store ile derlenmiş sunucu loopback 18330 üzerinde başlatıldı. Başlatma çalıştı; aynı terminal oturumundan bağımsız curl ve bulut tarayıcı bağlantısı ERR_CONNECTION_REFUSED oldu (tarayıcı ayrıca hata sayfasını açmayı URL güvenlik politikası nedeniyle reddetti). Test süreç oturumu durduruldu. Canlı tarayıcı render/gerçek ekran okuyucu/RTC testini doğrulayamadık. Yerel HTTP gerçek sunucu + sentetik DOM kontrat testleri geçerli kanıttır; canlı UI testi diye sunulmayacak.
- P1 MCP metadata: room editor/viewer için raw launch config sızıntısı kapatıldı. Ancak room owner OS hesabı ile local code çalıştırabiliyor; çok kullanıcılı untrusted same-host kullanımına güvenlik garantisi yok.
- Cloudflare pilot close lane: normal flood kapatma lane'ini tüketmez; aynı-lane bogus istekler ve alt katman arızası hâlâ etkileyebilir. Gerçek edge rate limit/WAF, provisioning, canlı DO/RTC/TURN ve retention/log politikası ayrı zorunlu işler.
- Node22.13.0 ve Node24.24.0 Linux minimum/runtime doğrulaması ayrı temiz kopyalarda artık başarılıdır. Native Windows, gerçek sağlayıcı hesapları, gerçek 50 gerçek model, gerçek UI ve RTC doğrulanmadı.
- Node22.13 SQLite gerçek kapatma hatası final denetiminde bulundu ve düzeltildi. Node22/24 ayrı 219/219 regresyon testi geçti. Native Windows dosya/WAL davranışı hâlâ host üzerinde doğrulanmalıdır.
