# Ayrı opt-in dosya eşi ekranı (deneysel v1)

**Kaynak tabanı:** `a13ce5980b3db7fe844d34459cb62b1c0761f93f` (workspace içindeki temiz `work` HEAD). Bu değişiklikler ayrı `codex/file-pair-ui-v1` worktree branch'inde üretildi.

`/file-pair` ayrı bir arayüzdür. Mevcut `/messages`, özel oda ve grup akışlarına dosya paketi eklemez; kullanıcı mevcut bir oda içindeyken dosya özelliğini açamaz. Her kullanım kısa ömürlü yeni sinyalleşme odası, tek owner/guest eşleşmesi ve bu eş için yeni `BrowserPeerHandshake` gerektirir. Yerel oda create kodu owner cihazında yalnız bir kez kullanılır; davet özel kanaldan elle paylaşılır.

Dosya v4 modu ancak yeni şifreli çiftin uygulama paketi sıra sayacı sıfırken açık `Dosya aktarımını başlat` eylemiyle etkinleşir. İki cihaz capability teklifini tamamlar. Gönderici tek bir yerel `<input type=file>` seçimini, 1 byte–1 MiB sınırıyla bellekte okur. Alıcı, gönderenin iddia ettiği NFC adını, MIME türünü, boyutu ve SHA-256 özetini metin olarak görür ve `Bu dosyayı al` veya `Reddet` düğmesine ayrı basar. Alanlar `textContent` ile gösterilir; ad yol olarak kullanılmaz. Veri aktarımı tek bekleyen parça/ACK ve en çok 88 parça ile yürür; alıcı tüm parçalar sonrasında native SHA-256 doğrular.

Doğrulanmış alıcı belleği indirme düğmesine kadar tutulur. Düğme yalnız bir kez `application/octet-stream` Blob indirme isteği başlatır; dosya açılmaz/önizlenmez. Object URL 30 saniye içinde iptal edilir. Eş kapanınca/sekme ayrılınca aktarım yetkisi iptal olur ve uygulama tamponları en iyi çabayla sıfırlanır. JS/WebCrypto kopyalarının adli silinmesi garanti edilemez.

**Sinyal servisi sınırı:** HTTP sinyalleşmesi HTTPS origin ve tek kullanım create kodu ister. Worker yalnız sınırlı WebRTC SDP alışverişini taşır. Dosya gövdesi, offer, ACK, hash veya kimlik bilgisi signal request'ine eklenmez; WebRTC frame'leri yalnız eşler arasında şifrelenir. Davet sırrı URL query/fragment'ına veya loglara yazılmaz. UI adres içeren daveti açık metin textarea'da gösterir; bunu yalnız güvenilir alıcıyla paylaşın.

## Doğrulama ve sınırlar

- `npm run check` ve `npm run build` statik/type doğrulamasıdır.
- `scripts/experimental-file-rtc-smoke.mjs` ile yerel disposable Chromium ve synthetic bytes testi, önceki v4 transport slice'ında 24.001 B / 3 ACK / SHA-256 / one-time take akışını doğrular. Bu sayfa UI'ının owner/grant/guest akışını veya canlı sinyal Worker'ını kapsamaz.
- `scripts/file-pair-ui-smoke.mjs`, iki ayrı disposable Chromium context'te gerçek `/file-pair` UI'ını açar; HTTP-signaling çağrılarını yalnız Playwright'ın HTTPS fixture origin'ine route eder. Worker/WAN kullanmaz. Owner grant, guest daveti, yeni RTC channel, exact offer accept, SHA-256 sonuç metni ve kullanıcı tıklamasıyla indirilen synthetic byte dizisini denetler. Test için `PLAYWRIGHT_MODULE`, `CHROMIUM_EXECUTABLE_PATH`, `UAP_FILE_PAIR_SMOKE=1` gerekir; `UAP_ISOLATED_CHROMIUM=1` sandbox'sız host Chromium yapılandırması içindir.
- Uygulama UI'sında gerçek iki cihaz, ağ kesintisi, disk davranışı, Windows indirme davranışı ve kötü amaçlı içerik güvenliği uçtan uca doğrulanmadı. Bu sayfa deneysel, HTTPS sinyal servisi ve kullanıcıların birbirini doğrulaması hâlâ gerekli. Davet ile eş kimliğini uygulama dışı kanaldan doğrulama, kötü niyetli gönderici riskini ortadan kaldırmaz.
- Browser indirme API'si işletim sistemi dosya seçicisini tarayıcı kontrolünde açar; uygulama seçilen hedef dizini görmez veya yönetmez. İndirme düğmesi `click()` çağrısını kullanıcı eylemi içinde yapar.

## Statik varlık izin listesi

`src/server.ts` peer asset allowlist'e yalnız şu üç sabit same-origin varlık eklendi: `/file-pair`, `/file-pair.css`, `/file-pair-ui.js`. Dinamik dosya yolu, upload endpoint'i veya fallback statik dizin route'u eklenmedi. Mevcut browser-safe modüller allowlist'te önceden bulunuyordu.

## Gerçek yerel Worker + tarayıcı UI uçtan uca fixture

`scripts/file-pair-workerd-ui-smoke.mjs` ayrı `/file-pair` yolunu gerçek Chromium
RTCPeerConnection, gerçek yerel Miniflare/workerd ve SQLite Durable Object
ile doğrular. Normal mock mailbox smoke yerine gerçek Worker'ın scoped
create-grant ve SDP/join/close kuralları kullanılır. Dışarıya .invalid
origin çözümleme yapılmaz: Playwright yalnız açık fixture HTTPS origin'ini
local worker.dispatchFetch'e route eder; yalnız 127.0.0.1 app sayfasına
normal yerel erişim izinlidir, diğer origin'ler engellenir. Operator master Node fixture içinde grant
issue çağrısında kullanılır, browser tarafına sadece tek create grant gider.

Örnek (Node24; Miniflare ve Chromium/Playwright daha önce kurulmuş, güvenilir
mutlak dosya yolları; yeni hesap/kurulum/deploy gerektirmez):

~~~sh
UAP_FILE_PAIR_WORKER_SMOKE=1 \
UAP_FILE_PAIR_PROOF_DIR=/absolute/local/synthetic-proof \
MINIFLARE_MODULE=/absolute/local/miniflare/dist/src/index.js \
PLAYWRIGHT_MODULE=/absolute/local/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/local/chromium \
node scripts/file-pair-workerd-ui-smoke.mjs
~~~

`UAP_ISOLATED_CHROMIUM=1` yalnız önceden izole disposable test tarayıcısında
sandbox'sız çalıştırma açık seçeneğidir. Normal kullanım sandbox varsayılanı
korunur. Test yalnız local Workerd/RTC fixture için loopback ve disposable
fake microphone izinleri kullanır.

Test 24,001 sentetik byte, 3 authenticated file chunk, exact SHA-256 ve
explicit tek download; aynı sayfada kapatılan eski eşten sonra yeni eşin
kendi tek download hakkı; explicit reject sonrası owner file frame 0 ve
receiver Blob/download 0; pending offer sırasında owner close sonrası
receiver temizliği; eski invite için gerçek Worker denial; yanlış HTTPS
origin/yanlış invite origin'in local validation ile reddi; erişilebilir
form/consent adları, live status ve keyboard consent'i kontrol eder. Raw
browser→Worker body/headers fixture içinde doğrulanır, master token veya
file marker/hash/name taşınmadığı ve yalnız create/join/publish/poll/close
route'ları kullanıldığı kontrol edilir; loglarda token veya raw SDP yok.

Bu test gerçek WAN/iki fiziksel cihaz, live Cloudflare deployment, user
hesabı, işletim sistemi dosya davranışı veya production trust kanıtı
değildir. Browser file ve signaling metadata sentetik; ekran görüntüleri
yalnız disposable fixture, davet/kod alanları hazır aşamada temizlenmiştir.
