# Cloudflare sinyalleşme referansı (pilot, deneysel)

**Bu geliştirme dalı Cloudflare'a kurulmadı; bu görevde Worker'a istek gönderilmedi ve live Worker ayarları değiştirilmedi.** Kullanıcı raporunda yetkili create isteği 201 döndü; Dot'un ayrı gözleminde canlı HTTPS endpoint'ine kimliksiz create isteği 403 döndü. Bunlar farklı yetki kapsamındaki rapor/gözlemlerdir; bu dalda yeniden denenmedi ve bağımsız olarak doğrulanmış WAN kabulü değildir. Bu dalda güncellenmiş scoped grant ile gerçek yerel workerd/SQLite Durable Object ve disposable Chromium pair/grup/trio ekranları test edildi. İki bağımsız iki uçlu oda ve ayrı çok misafirli owner-local grup, gerçek loopback TLS TURN selected path'leri ve mesaj gizliliği ile doğrulandı; bu WAN veya canlı Cloudflare kanıtı değildir. Cloudflare yalnız bağlantı metadata'sı için kullanılır; uygulama mesajları ve AI sonuçları sunucuda barındırılmaz. Ayrı deneysel sentetik v4 dosya RTC fixture'ı da uygulamanın dosya gönderme UI'sı değildir.

- src/collaboration/http-signaling-protocol.ts: ortak, sınırlı veri-kanalı SDP ve HTTP wire doğrulaması.
- src/collaboration/cloudflare-signaling.ts: Cloudflare Workers HTTPS girişi ve bir tane özel SQLite-backed Durable Object için web-standard referans handler.
- src/collaboration/http-signaling.ts: mevcut SignalingProvider arayüzü için browser/host HTTP adaptörü; Node crypto bağımlılığı yok.

## İstenen mimari

1. Yetkili operatör Worker secret'ı ile `/grant` çağrısı yapar; DO beş dakika geçerli, tek başarılı create hakkı veren 256-bit `uapg1_…` grant döndürür. Oda sahibine yalnız bu grant güvenli kanaldan verilir. Oda create'te sunucu 128-bit bağlantı kimliği, 256-bit sahip capability ve tek kullanımlık 256-bit misafir bileti üretir.
2. Kullanıcının cihazı misafire davet kodunu güvenli bir kanal üzerinden iletir. Cloudflare bileti ayrı, uygulama seviyesinde şifreleme daveti ayrı tutulur. **Misafirin Cloudflare hesabına veya operatör secret'ına ihtiyacı yoktur.**
3. İki uç, sadece birer WebRTC data-channel SDP offer/answer ve içindeki ICE bağlantı bilgilerini HTTPS üzerinden değiştirir.
4. Mevcut yerel WebRTC negotiation ile mesaj şifreleme/room lifecycle katmanları veri kanalını kullanır. Mesajlar Cloudflare signaling HTTP rotalarından geçmez. Gerçek yerel Chromium WebRTC ve WebCrypto, yerel workerd HTTP adaptörü ile doğrulandı; fiziksel cihazlar arası NAT, güvenli STUN/TURN seçimi ve canlı Cloudflare hâlâ ayrı doğrulama gerektirir.
5. Oda sahibi çıkarsa mevcut yerel oda/peer lifecycle'i bağlantıyı kapatır; signaling capability ile kapatma da mailbox'ı siler. Cloudflare heartbeat veya bulut oda sunucusu yoktur. Misafir cihazının fiziki ağ ayrılışı, signaling API'si tarafından canlı oda durumu olarak izlenmez.

Pilot'ta **public, anonim create kapalıdır**. Normal UI yalnız `uapg1_…` scoped grant kabul eder. Worker eski doğrudan operator-secret create API'sini uyumluluk için kabul etmeyi sürdürür; bunu browser UI'ya vermek önerilmez. Grant bearer'dır; alıcının oda sahibi kimliğini doğrulamaz. Operatör yanlış kişiye verirse bu kişi ilk create'i yapabilir. Self-service identity, automatic owner account, billing identity veya auth broker yoktur. Global operator secret yalnız Worker provisioning/admin yolunda kalır.

## HTTP istemci sözleşmesi

    import { HttpSignalingProvider } from "../src/collaboration/http-signaling.js";

    // Owner akışı yalnız kısa ömürlü, tek create grant'ini tüketir:
    const ownerProvider = new HttpSignalingProvider({
      endpoint: approvedHttpsOrigin,
      provisionToken: scopedCreateGrant,
    });

    // Misafir tarafı:
    const guestProvider = new HttpSignalingProvider({
      endpoint: approvedHttpsOrigin,
    });

Bu sağlayıcıları prepareOwnerNegotiation ve joinGuestNegotiation çağrılarındaki signaling parametresine verirken mevcut yerel encrypted peer oturumunu onChannel üzerinden bağla. **Uygulama şifreleme davetini, mesajı, agent sonucunu, özel hesap bilgilerini veya erişim yetkilerini HTTP sağlayıcısına verme.** Bağlantı sağlayıcısının capability'si yalnız signaling mailbox için geçerlidir, uygulama/AI hesabına giriş vermez.

endpoint yalnız açık HTTPS kökeni olmalıdır (path, query, fragment, kullanıcı adı/parola yok). allowLoopbackHttp: true yalnız yerel test için açıkça seçilebilir. İstemci redirect'i reddeder; cookie kullanmaz ve Authorization değerini URL'ye koymaz. Create grant yalnız header'da gider; form kapandığında temizlenir ve local/session storage'a yazılmaz. Global operator secret'ını browser bundle, public UI, URL, repo veya normal room owner'a verme.

| POST yolu (sabit /v1/signaling/ prefix'i) | Authorization Bearer | JSON gövde | Yanıt |
|---|---|---|---|
| grant | operator secret | {} | 201: {grant:"uapg1_…",expiresAt}; 5 dk TTL, 1 create |
| revoke-grant | operator secret | {grant:"uapg1_…"} | {ok:true}; idempotent |
| create | scoped grant; legacy clients may use operator secret | {} | 201: {owner:{connectionId,token},join:{connectionId,ticket},expiresAt} |
| join | tek kullanımlık ticket | {connectionId} | {connectionId,token} |
| publish | sahip (offer) veya misafir (answer) capability | {connectionId,description:{type,sdp}} | {ok:true} |
| poll | sahip/misafir capability | {connectionId} | {description: {...} veya null} |
| close | sahip/misafir capability | {connectionId} | {ok:true} |

Grant hash'i ayrı versioned DO storage key'inde tutulur, raw grant kaydedilmez. Grant başarılı oda kaydıyla aynı atomic SQLite DO transaction'ında silinir; iki paralel create'ten yalnız biri geçebilir. Expiry/revoke da create'i reddeder. Hash ve `issued/consumed/revoked/expired` action'ları ile en son 256 hash-only audit event 24 saat tutulur; kişi/account identity bilinmediği için event audit'i operator/account kimliği değildir. Issuance bütçesi DO başına dakika başına en çok 8 ve en çok 128 aktif grant'tir; `SIGNAL_LIMIT` varsa Worker istemci-IP sınırını grant/revoke/create/join'e de uygular. App route loglamaz; Cloudflare/ön katman metadata retention garantisi verilemez. Grant insan kimliği kanıtı değildir.

Diğer yollar, query parametreleri, keyfi gövde alanları, WebSocket/Upgrade, ses/video medya SDP, text/JSON oda mesajları ve relay istekleri yoktur. HTTP gövdesi stream halinde 40 KiB ve 10 saniyelik okuma süresiyle sınırlanır; SDP ayrı 16 KiB ve 32 aday sınırı taşır. Ağ parser'ı bilinen data-channel SDP alanlarını ve aday uzantılarını allowlist eder. Bu **tam SDP parser veya DLP sistemi değildir**; geçerli ICE alanına keyfi veri saklama olasılığı bütünüyle önlenemez. Gerçek RTCPeerConnection son doğrulamayı yapmalıdır. Yeni tarayıcı SDP varyasyonlarında yanlış ret mümkün; Chromium 158 yerel testinde görülen `a=extmap-allow-mixed` yalnız çıplak, tekil flag olarak desteklenir. Diğer tarayıcılar doğrulanmadan genel kullanım yok.

## Cloudflare bağlama örneği (bu branch'te çalıştırılmadı)

Worker default export ve SignalMailboxDurableObject named export aynı kaynak modülüdür. Yereldeki TypeScript derlemesi doğrulandı; Wrangler/Cloudflare runtime bu branch'te **çalıştırılmadı veya değiştirilmedi**. Kullanıcının yetkili create için bildirdiği 201 ile Dot'un kimliksiz canlı HTTPS create gözlemindeki 403 ayrı bağlamlardır; bu branch ikisini de tekrar doğrulamaz. WAN ve fiziksel cihazlar arası başarı doğrulanmamıştır. Aşağıdaki yalnız referans yapılandırma; etkili Cloudflare yönetim, maliyet ve izinler ayrıca değerlendirilmeli.

Asıl örnek yapılandırma depo kökünde **wrangler.example.toml** olarak tutulur. Bu dosya default wrangler.toml değildir; otomatik olarak devreye girmez. Worker's main, exported class ve SQLite DO binding/migration adı kaynakla eşleşir. Mevcut örnek config `workers_dev = true` ve `preview_urls = false` içerir; yani `workers.dev` alt alanı yapılandırma seçeneği açık, preview URL'leri kapalıdır. Route/custom domain/account ID ayarlanmamıştır. Bu kaynak config canlı hesabın etkili ayarını kanıtlamaz; deploy veya hesap değişikliği yapılmadı.

Wrangler'ın halen desteklediği legacy migrations array sözdiziminde new_sqlite_classes kullanılır; yeni exports lifecycle sözdizimiyle birlikte kullanma. Config'teki secrets.required yalnız bağlayıcı adını tanımlar ve hiçbir değeri içermez. Cloudflare'in resmi [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), [Durable Objects class exports/migration](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) ve [Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/) belgeleri referanstır. Wrangler'ın gerçek config-schema ve runtime doğrulaması yapılmamıştır.

- SIGNALING_OPERATOR_TOKEN: deployment ortamından gelen 32 random byte base64url **secret**. Yalnız operator-only `grant`/`revoke-grant` yolu ve legacy direct-create API kullanır; public UI'ya girilmez. Operator için ayrı local CLI, master secret'i komut argümanına koymaz (yerel secure process environment içinde SIGNALING_OPERATOR_TOKEN ve SIGNALING_ORIGIN tanımlanır; same-OS yetkilerine karşı secret isolation garantisi değildir). Açıkça onaylanmış tam HTTPS origin ile:

```sh
node scripts/signaling-grant-admin.mjs --check --confirm-origin https://your-worker-origin
node scripts/signaling-grant-admin.mjs --issue --confirm-origin https://your-worker-origin
```

Check ağ çağrısı yapmaz; issue gerçek bir operator işlemidir, kullanıcı/operatör kendi isteğiyle çalıştırmalıdır. Başarıda yalnız kısa ömürlü grant ve expiry basılır. Grant'i geri almak için SIGNALING_CREATE_GRANT güvenilir local ortam değişkenini verip --revoke ve aynı --confirm-origin kullanılır. Redirect yok, master token URL veya argv içerisinde kullanılmaz, cevap kaybı belirsizdir ve otomatik retry yapılmaz. Bu CLI normal kullanıcı için otomatik device provisioning değildir. Testler sentetik fetch kullanır, canlı Worker çağırmaz.

Yanıtı yalnız kısa süreli olarak yetkili oda sahibine güvenli kanaldan ilet. Bu Worker secret server-side one-time değildir; ayrık `uapg1_…` grant bir başarılı create için hashlenip atomik tüketilir. Bu turda gerçek Cloudflare hesabı/secret okunmadı veya değiştirilmedi. Boş, eksik veya hatalı formatta ise hizmet fail-closed.
- SIGNALING_ALLOWED_ORIGIN: bir tane tam Origin (örneğin açıkça seçilen yerel dashboard origin'i). Ayarlanmadığında Origin gönderen browser çağrıları reddedilir; host process çağrısı bunu göndermeyebilir. Joker CORS, cookies, arbitrary origins ve credential sharing yoktur. CORS erişim yetkisi değildir, ayrıca capability doğrulanır. İzinli browser origin'in kendisi de güvenilir olmalıdır.
- **SQLite-backed DO zorunlu**, legacy KV backend kullanılmamalıdır; tek storage kaydındaki 16 SDP çifti legacy 128 KiB sınırını aşabilir. SQLite key+value sınırı 8 MB olarak belgelenmiştir; pilotun gerçek CPU/storage davranışı ölçülmemiştir.
- Yalnız sabit named Durable Object instance (uap-signaling-v1) üzerinden erişim. DO doğrudan dışarı açılmaz. SQLite-backend storage transaction içinde her kayıt atomiktir. Misafir ticket'ı hash olarak tutulur ve bir kere transaction içinde tüketilir; gerçek token'lar kaydedilmez.
- Giriş, 5 dakikalık TTL ve alarm ile temizlenir; polling TTL'yi uzatmaz. Alarm ilk kayıttan önce ayarlanır (başarısızsa create reddedilir). Alarmlar gecikebileceğinden TTL **okuma/yazma öncesi de** kontrol edilir. Alarm tekrar çalışmaya dayanıklıdır. Kapatma kaydı hemen siler. Non-trickle WebRTC bağlantısında sahip yanıtı okuyup data channel açıldıktan sonra sinyal posta kutusunu asenkron olarak hemen kapatmayı dener; yerel şifreli mesajlaşma bu isteği beklemez. Başarılı temizleme SDP ve yetki hashlerini erken kaldırır ve pilot kapasitesini serbest bırakır. Aynı anda oda kapanırsa mevcut temizleme paylaşılır; önceki başarısız erken işlemde kapatma tekrar dener. Kapanış isteğinin kaybı durumunda 5 dakikalık TTL son emniyettir. Bu sinyal verisinin fiziksel/forensik silme garantisi değildir. DO alarm/transaction davranışının gerçek Cloudflare ortamında doğrulanması hâlâ gerekir.

## Pilot sınırları, gizlilik ve maliyet

Bu bir **küçük ölçekli pilot**: varsayılan 8, en fazla 16 eşzamanlı **iki uçlu signaling mailbox**; bu sayı AI ajan limitiyle (50 ajan hedefi) aynı şey değildir ve 50 kullanıcı/agent P2P kapasite testi anlamına gelmez. Pilot, tek DO throughput bottleneck'i, dakika başına 8 grant issuance ve 8 create, mailbox başına 200 yetkili istek/dakika, process içinde normal işlemler için 200 istek/10 saniye ve 12 eşzamanlı handler; kapatma için ayrıca 40 istek/10 saniye ve 4 eşzamanlı handler rezervi kullanır. Normal publish/poll/create yükü bu ayrılmış kapatma admission bütçesini tüketmez. Eksik/bozuk bearer baştan (gövde/hash/storage öncesi) reddedilir. Geçerli biçimli sahte close istekleri kendi sınırını tüketebilir; aynı close lane saldırısı, paylaşılan storage arızası veya provider kesintisi kapatmayı hâlâ engelleyebilir; TTL fallback'i kalır. DDoS koruması değildir. Config üst sınırları kodda ayrıca doğrulanır. In-memory admission sayacı DO yeniden başlatıldığında sıfırlanabilir. Yetki dışı veya kötü niyetli kullanımdan koruma için pilot dışına çıkmadan gerçek edge rate limit/WAF, IP bazlı abuse kontrolü, güvenli provisioning, gözden geçirilmiş kota/maliyet politikası ve bağımsız güvenlik incelemesi gerekir. Bu sınırlar fatura garantisi değildir.

Sinyalleşme verisi bile hassas olabilir: ICE IP adresleri, ICE kullanıcı/parola alanları ve TLS fingerprint'leri SDP içindedir. SQLite storage, hashlenmiş capability/ticket ve **yalnız signaling SDP** ile kısıtlanmıştır. Cloudflare'in alt katman logları/metadata ve SQLite point-in-time recovery (PITR) geçmişi nedeniyle TTL'nin mutlak fiziksel/forensik silme garantisi **verilemez**. Bu pilotu gerçek kişisel veri ile dışa açmadan önce retention/log/crash-politikası doğrulanmalıdır; request body, secret, authorization ve SDP loglanmamalıdır. Uygulama sonuçları/mesajları, agent/personal hesabı, dosyalar, kullanıcı kimliği veya şifreleme daveti cloud'u kullanmaz. TURN gerekirse ayrı sağlayıcı/ücret/retention ve uçtan uca şifreleme değerlendirilir.

26 Aralık 2026 tarihinde doğrulanan resmi kaynaklar:
- [Workers Pricing](https://developers.cloudflare.com/workers/platform/pricing/): Free Worker için 100.000 istek/gün ve invocation başına 10 ms CPU.
- [Durable Objects Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/): SQLite-backed DO Free için 100.000 istek/gün, 13.000 GB-s/gün ve ayrıca 5 milyon okunan satır/gün, 100.000 yazılan satır/gün ve 5 GB toplam SQL veri sınırları. HTTP polling ve alarm çağrıları dahil; KV işlemleri SQLite satır ölçülerine dahil olabilir ve alarm ayarlama yazma hesabına girer.
- [SQLite-backed Durable Object Storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/): SQLite-backed storage transaction ve alarm API'si ile PITR geçmişi.
- [Durable Objects Limits](https://developers.cloudflare.com/durable-objects/platform/limits/): SQLite-backed 8 MB key+value ve legacy storage 128 KiB sınırları.
- [Durable Objects Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/): alarm teslimi tekrarlanabilir; gecikme/başarısız durumda retry olabilir.

Bu kota değerleri küçük kullanım için bir başlangıç hipotezi, **ücretsiz çalışma garantisi değildir**. Varsayılan istemci ilk sorguyu hemen yapar; boş yanıt geldikçe aralık 750, 1500, 3000 ve en fazla 5000 ms olur. Beş dakika boyunca tek uç hiç yanıt bulamazsa ideal zamanlama ile eski sabit 750 ms yaklaşımındaki 400 yerine 62 poll (yaklaşık %84,5 daha az) gerçekleşir; deterministik sahte zaman testinde 62 ve özgün 300 saniye sınırı doğrulandı. Bu bir request sayısı senaryosudur, ücret veya kapasite garantisi değildir. Poll yanıtı genellikle daha önce gelir; bekleyen davette yeni sinyalin fark edilmesi en çok 5 saniyelik programlanmış aralık artı ağ/işleme gecikmesini alabilir. Host SDK, `pollIntervalMs` tek başına verilirse önceki sabit aralık davranışını korur; `maxPollIntervalMs` ile 100–5000 ms aralığında ve başlangıç aralığından küçük olmayan üst sınır seçilebilir. Hata/yetki reddi yeniden denenmez, TTL veya toplam negotiation deadline uzatılmaz; kapanış/abort beklemeyi iptal eder. Gerçek tüketim handshake süresi, başarılı/başarısız istekler, CORS, alarm, depolama ve rate limitlere bağlıdır. Bu referansta her yetkili poll rate bütçesini güncelleyebildiğinden yazma kotası da tüketilebilir. Mevcut 8/16 pilot üst sınırının ücretsiz CPU/depoda sığdığı ölçülmedi. Fatura oluşturmadan kullanım ölçümü, hesap sahibi politikaları ve gerçek ağ testi gerekiyor.

## Doğrulama

node --import tsx --test src/tests/cloudflare-signaling.test.ts

- Gerçek yerel HTTP loopback ile HTTPS-uyumlu sağlayıcı tel protokolü.
- Sahte atomic storage ve iki eşzamanlı join ile tek başarılı misafir.
- Worker/DO entry ve SQLite transaction adaptörü sahte taşıma.
- Role, TTL, alarm, rate/connection sınırları, CORS, request limitleri, hatalı JSON/SDP ve istemci redirect kontrolü.
- Var olan WebRTC negotiation + encrypted PeerDataSession kodu, **sahte RTC transport** üzerinden HTTP signaling sağlayıcısına bağlanır; özel mesajın HTTP request ve storage verisine girmediği test edilir.

### Yerel smoke (mevcut testlerle doğrulanan, deployment gerektirmez)

1. Mevcut lockfile bağımlılıkları hazırsa repo kökünde npm run check ve npm run build çalıştır.
2. node --import tsx --test src/tests/cloudflare-signaling.test.ts çalıştır. Bu testler fake SQLite storage ve HTTPS Request/Response handler'ı, gerçek loopback HTTP wire ve sahte RTC çiftini kullanır. Test ortamında sahte provisioning değerleri üretilir; gerçek secret gerekmez.
3. Signaling test dosyasının güncel tüm senaryolarının geçtiğini doğrula; test sayısı sürüme göre değişir. Bu, Wrangler dev veya Cloudflare runtime smoke değildir.

Daha sonra ayrı, **yalnız yerel** Wrangler testinde örnek config'i elle seçmek gerekir; config dev.ip 127.0.0.1 ve local_protocol https, hiçbir remote binding/route açmaz. Config'te gerçek secret yoktur; test özel, geçici bir local secret ile yapılmalıdır. Gerçek TLS/certificate zincirini atlama. Uzak ortam değişiklikleri veya kaynak provisioning ancak ayrıca yetkilendirildiğinde ve erişim/maliyet/retention incelendiğinde düşünülebilir. Bu geliştirme dalında Wrangler çalıştırılmadı ve deployment komutu yürütülmedi. Aşağıdaki ayrı Miniflare/workerd fixture gerçek yerel runtime testidir, Wrangler config-schema doğrulaması değildir.

Canlı Cloudflare'ın bu kaynak kodla çalışan hali, farklı fiziksel cihazlar/WAN ağları, uzak STUN/TURN sağlayıcısı, kullanıcı hesabı ve Windows bu turda doğrulanmadı. Kullanıcı ayrı sohbetten mevcut pilotun kurulduğunu bildirdi; bu daldan deployment, harcama veya live-config değişikliği yapılmadı. Pilot çalışma bir üretim hizmeti değildir.


## Yerel gerçek workerd + Chromium entegrasyon testi (27 Aralık)

Miniflare 5.20261217.1 (MIT; workerd 1.20261217.1) ayrı geçici test bağımlılığı
olarak kuruldu. Platformun normal lockfile'ı ve üretim bağımlılıkları değişmedi.
Miniflare v5 manifest konfigürasyonu derlenmiş üç Worker modülünü doğrudan yükler
ve gerçek SQLite Durable Object çalıştırır. Testte rastgele operatör capability
kullanılır. Telemetry kapalı, local loopback port, .invalid sentetik origin;
dispatchFetch iç yönlendirmedir (canlı TLS sunucusu veya gerçek DNS testi değil).
Test fixture dışında hiçbir hesap, remote binding veya Cloudflare deploy yoktur.

```sh
npm run build
MINIFLARE_MODULE=/absolute/path/to/miniflare/dist/src/index.js \
node scripts/cloudflare-local-runtime-smoke.mjs

MINIFLARE_MODULE=/absolute/path/to/miniflare/dist/src/index.js \
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/path/to/chromium \
UAP_RTC_LOOPBACK=1 UAP_LOCAL_WORKER=1 node scripts/peer-browser-live-smoke.mjs
```

Testler gerçek SQLite DO transaction ile tek kullanımlık biletin eşzamanlı
tüketimini, offer/answer alışverişini, exact CORS, mesaj rotası reddini ve
kapatma ile capability geçersizliğini doğrular. İkinci test gerçek iki Chromium
bağlamı, RTCDataChannel ve WebCrypto üzerinden çift yönlü şifreli mesajlaşır.
Host'taki HttpSignalingProvider yalnız local workerd'e SDP aktarır; mesaj,
uygulama daveti ve operatör secret'ı signaling JSON gövdesine girmez. İlk gerçek
tarayıcı testinin bulduğu `extmap-allow-mixed` uyumsuzluğu exact allowlist ile
düzeltildi. Gerçek Cloudflare alarm teslimi, live HTTPS, NAT/TURN, ücretsiz kota,
operatör provisioning ve üretim güvenliği ayrıca doğrulanmalıdır.

### Yerel test runtime sürümü

Miniflare 5.20261217.1 ve onun undici 8.13.1 bağımlılığı Node >=22.19.0
gerektirir. Projenin çekirdek testleri Node 22.13.0 üzerinde geçmesine rağmen
Miniflare fixture bu minimum sürümde başlatılamaz. Node 22.19.0 ve 24.24.0
üzerinde gerçek yerel workerd/SQLite Durable Object, Chromium WebRTC ve yerel
TLS TURN ile dört tarayıcı bağlamı/üç şifreli eş bağlantısı doğrulandı.
Node 22.13.0 üzerinde in-memory signaling ile aynı gerçek Chromium/TLS TURN
fixture ayrıca geçti. Bu fark isteğe bağlı test aracına aittir; canlı
Cloudflare veya fiziksel WAN doğrulaması değildir.

### Yerel bağlantı isteği ölçümü (grup)

Onaylı cihazla iki misafir daveti fixture'ı yalnız sabit istek yolu
kategorilerinin sayısını verir (POST ve gözlenen OPTIONS ayrı, ham token,
URL veya gövde raporlanmaz). Başarılı yerel hazırlık ve seçili eşe tek
uygulama mesajı sırasındaki sinyal istekleri ayrı tutulur; operatörün test
host'undan yaptığı kayıt işlemleri bu tarayıcı sayımına dahil değildir.
Tarayıcı interceptor'ü bazı CORS preflight davranışlarını gerçek ağdaki
haliyle yakalamayabilir. Sonuç canlı Cloudflare faturalandırma, ücretsiz
kota veya WAN kapasitesi ölçümü değildir.

Boş sinyal poll'u varsayılan yaklaşık 750 ms'den 5 saniyeye kadar
uyarlanabilir geri çekilir; 5 dakikalık son bağlantı süresi aşılmaz.
Yerel P2P veri kanalı kurulduğunda uygulama mesajları sinyal Worker'ına
gönderilmez. Gerçek bağlantı gecikme, preflight, hata ve kota davranışı
ayrıca ölçülmeden günlük kullanıcı sayısı garantisi verilmez.

### Normal kullanıcı: ağ yolu seçimi

Sinyal adresi yalnız cihazların bağlantı bilgilerini değiştirir; sohbet mesajlarını saklamaz veya iletmez. Aynı yerel ağda önce varsayılanı deneyin (dış STUN/TURN yok). Farklı internet ağlarında doğrudan bağlantı için kullanıcı kendi güvenilir STUN adresini ve gerekiyorsa kısa ömürlü TLS TURN bilgisini açıkça seçer; TURN ücreti/erişimi sağlayıcıya bağlıdır. Yalnız röle modunda adres, kullanıcı, parola ve sağlayıcının verdiği gerçek UTC bitiş zamanı zorunludur. Doğrudan modda TURN bilgisi girildiyse bitiş zamanı da girilir (ISO UTC, ör. `2026-12-30T15:00:00Z`; başvuru anından en çok bir saat ileri). STUN-only ve varsayılan host-only için TURN bitişi gerekmez. Bu süre sunucu tarafından doğrulanmaz veya tahmin edilmez; kullanıcı sağlayıcıdan gerçek süreyi almalıdır. Süre dolunca bu cihazda TURN yapılandırılmış tüm yerel oda bağlantıları kapanır; tarayıcı doğrudan yol seçse bile yenileme veya otomatik geçiş yapılmaz. Yeni geçici bilgilerle yeni davet gerekir. Askıya alınan tarayıcıda zamanlayıcı gecikebilir; uygulama işlemleri saat sınırında tekrar engellenir ve kapanış çalışır çalışmaz yerel taşıma kapatılır. Daha önce gönderilmiş ağ paketlerinin geri çekilmesi garanti edilmez. Bu seçenekler bağlantı talebidir, seçilmiş gerçek ICE yolu daha sonra doğrulanır. Canlı WAN veya otomatik fallback garantisi yoktur. Misafir yalnız özel davet kodunu kullanır; operatör ana anahtarını veya AI hesabını girmez.
