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

## 19:55 TRT yeni döngü
- Yeni oturum scratch/cache boş geldi; Library'den sürüm 2 17.30 ZIP hash doğrulanarak geri alındı. Bun 1.5.0 npm paketinden geçici dizinde kuruldu; frozen lockfile 81 bağımlılık geçti. `tsx` CLI IPC `EPERM` ile başarısız; `node --import tsx --test` kaynak test yolu 225/225 geçti, paket script'leri buna çevrildi. Doğrudan compiled fixture testleri başarısız (kaynak fixture dizinleri dağıtım derlemesinde yer almaz). Derleme kendisi ve gerçek compiled smoke 6/6 geçti.
- Yeni belge sınırı güvenliği gerçek CDP cihazında değil fake CDP taşıyıcıda; iframe/SPA/visual/event kapsamı henüz tam değil. Node22/Windows bu tur tekrar doğrulanmadı. Gerçek P2P ağ veya Cloudflare dağıtımı yok.

## 20:28 TRT tur 2
- CDP event sample gerçek tarayıcıda değil, fake WebSocket ve gerçek owner-only HTTP akışında test edildi. Sürekli abonelik, gerçek desktop/game/visual event algılama, offline reconnect ve event completeness yok. 256 event / 1024 digest sınırı bilinçli; bitişik aynı milisaniye olayları veya sınır dışı eski olaylar tekrar engellemek üzere atılabilir. Node22/Windows ve gerçek RTC henüz bu gece turunda doğrulanmadı.

## 21:38 TRT tur 3
- Native Chromium wrapper `/usr/lib/chromium/chromium` yok. Resmi Playwright browser binary sağlaması ağda 403/400 verdi; güvenlik kısıtı atlanmadı. Opt-in gerçek iki Chromium bağlamlı smoke script syntax check başarılı, çalıştırma binary yokluğunda başarısız. Gerçek RTC/WAN/TURN, Windows, Cloudflare canlı davranış doğrulanmadı. Disconnect grace tarayıcı taşımayı kopuk olarak bildirdiğinde başlar; sessiz fiziksel bağlantı kaybı tespit süresi gerçek browser testine ihtiyaç duyar.

## 22:37 TRT tur 4
- Chromium wrapper mevcut, executable yok; kurulu Google Chrome/Edge ve Docker/Podman bulunmadı. Önceki resmi Playwright binary download başarısız; tekrar edilmedi. Gerçek yerel/cihazlar arası RTC testi hâlâ yok.
- Oda role demotion HTTP API'de live process cleanup doğrulandı (sahte sağlayıcı). Scope yalnız room, workspace role ve OS sandbox/çoklu kullanıcı gerçek ağ izinleri ayrı. Doğrudan SDK owner rolü güncel kontrol eder ama process cleanup API host'un sorumluluğu; 503 kısmi cleanup uyarısı. Mesaj pagination response limitler, tüm geçmiş DB/read ölçeği henüz optimize değil. Gerçek hesaplar/Windows yok.

## 23:33 TRT final
- Node22.13 ve Node24.24 Linux temiz kurulum doğrulandı (242/242, 7/7, 50 fake ACP her iki runtime). Native Windows ve gerçek hesaplar yine yok. CI config değişiklikleri yerelde doğrulanmıştır, GitHub Actions çalıştırılmadı.
- Live Chromium hâlâ yok: resmi Playwright indirmesinde 403/400, mevcut wrapper binary eksik ve alternatif Chrome/Edge/container bulunamadı. `peer-browser-live-smoke.mjs` syntax geçti ama gerçek browser run başlatamadı. Gerçek ayrı cihaz WebRTC/TURN, Cloudflare hesap/production deploy yok; pilot sadece signaling ve in-memory/fake storage/RTC testleri. Ücret garantisi yok (Workers istekleri ve TURN egress ayrı kotalardır).
- Context yalnız yapısal ve kısa örnek olayları; tam oyun/görsel/desktop sürekli algılama ve uygulamalar arası coverage eksik. Tam ajan planlama yok ve platforma eklenmemeli. Oda otomatik araç/izin kurulumunun tam vizyonu eksik. Shared OS sandbox, production auth, gerçek provider/resource benchmark ayrı gereksinimlerdir.
