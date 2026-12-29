# Cloudflare sinyalleşme referansı (pilot, deneysel)

**Henüz Cloudflare'a kurulmadı, farklı fiziksel cihazlar arasında doğrulanmadı.** Yerel workerd/SQLite Durable Object ve iki gerçek Chromium bağlamı ile sinyalleşme + şifreli data channel testi yapıldı (aşağıda). Bu üç bağımsız modül bir sunucu-sinyalleşme referansı ve HTTP istemcisidir; kullanıcıların AI hesapları, dosyaları, çalışma alanları, iş sonuçları ve sohbet mesajlarını barındıran bir sunucu değildir.

- src/collaboration/http-signaling-protocol.ts: ortak, sınırlı veri-kanalı SDP ve HTTP wire doğrulaması.
- src/collaboration/cloudflare-signaling.ts: Cloudflare Workers HTTPS girişi ve bir tane özel SQLite-backed Durable Object için web-standard referans handler.
- src/collaboration/http-signaling.ts: mevcut SignalingProvider arayüzü için browser/host HTTP adaptörü; Node crypto bağımlılığı yok.

## İstenen mimari

1. Oda sahibi pilot provisioning yetkisiyle geçici bir bağlantı açar. Sunucu rastgele 128-bit bağlantı kimliği, 256-bit sahip capability ve tek kullanımlık 256-bit misafir bileti üretir.
2. Kullanıcının cihazı misafire davet kodunu güvenli bir kanal üzerinden iletir. Cloudflare bileti ayrı, uygulama seviyesinde şifreleme daveti ayrı tutulur. **Misafirin Cloudflare hesabına veya operatör secret'ına ihtiyacı yoktur.**
3. İki uç, sadece birer WebRTC data-channel SDP offer/answer ve içindeki ICE bağlantı bilgilerini HTTPS üzerinden değiştirir.
4. Mevcut yerel WebRTC negotiation ile mesaj şifreleme/room lifecycle katmanları veri kanalını kullanır. Mesajlar Cloudflare signaling HTTP rotalarından geçmez. Gerçek yerel Chromium WebRTC ve WebCrypto, yerel workerd HTTP adaptörü ile doğrulandı; fiziksel cihazlar arası NAT, güvenli STUN/TURN seçimi ve canlı Cloudflare hâlâ ayrı doğrulama gerektirir.
5. Oda sahibi çıkarsa mevcut yerel oda/peer lifecycle'i bağlantıyı kapatır; signaling capability ile kapatma da mailbox'ı siler. Cloudflare heartbeat veya bulut oda sunucusu yoktur. Misafir cihazının fiziki ağ ayrılışı, signaling API'si tarafından canlı oda durumu olarak izlenmez.

Pilot'ta **public, anonim create kapalıdır**. Proje operatörü ayrı random secret sağlayabilir; Cloudflare hesap parolası veya API token'ı kullanılmaz. Bu bir genel kullanıma açık kullanıcı hesabı ve provisioning sistemi değildir. Gerçek bir ürün açılışında herkesin oda açabilmesi için rate-limit edilmiş, scoped/kısa süreli create yetkisi aktarımı veya başka bir onaylı provisioning akışı gerekir; sahibi uzun ömürlü operatör secret'ını herkese dağıtmamalıdır. Son kullanıcıların kendi Cloudflare hesabı açması hedeflenmez.

## HTTP istemci sözleşmesi

    import { HttpSignalingProvider } from "../src/collaboration/http-signaling.js";

    // Güvenilir, yerel owner host process için, değerleri özel olarak sağla:
    const ownerProvider = new HttpSignalingProvider({
      endpoint: approvedHttpsOrigin,
      provisionToken: privatePilotProvisioningSecret,
    });

    // Misafir tarafı:
    const guestProvider = new HttpSignalingProvider({
      endpoint: approvedHttpsOrigin,
    });

Bu sağlayıcıları prepareOwnerNegotiation ve joinGuestNegotiation çağrılarındaki signaling parametresine verirken mevcut yerel encrypted peer oturumunu onChannel üzerinden bağla. **Uygulama şifreleme davetini, mesajı, agent sonucunu, özel hesap bilgilerini veya erişim yetkilerini HTTP sağlayıcısına verme.** Bağlantı sağlayıcısının capability'si yalnız signaling mailbox için geçerlidir, uygulama/AI hesabına giriş vermez.

endpoint yalnız açık HTTPS kökeni olmalıdır (path, query, fragment, kullanıcı adı/parola yok). allowLoopbackHttp: true yalnız yerel test için açıkça seçilebilir. İstemci redirect'i reddeder; cookie kullanmaz ve request Authorization değerini URL'ye koymaz. Provision secret yalnız create header'ı için; sonrasında owner/guest capability veya join ticket kullanılır. Secret'ı açık kaynak dosyasına, varsayılan bir yapılandırmaya, genel browser bundle'a, localStorage'a, URL'ye veya loga yazma.

| POST yolu (sabit /v1/signaling/ prefix'i) | Authorization Bearer | JSON gövde | Yanıt |
|---|---|---|---|
| create | pilot operatör secret | {} | 201: {owner:{connectionId,token},join:{connectionId,ticket},expiresAt} |
| join | tek kullanımlık ticket | {connectionId} | {connectionId,token} |
| publish | sahip (offer) veya misafir (answer) capability | {connectionId,description:{type,sdp}} | {ok:true} |
| poll | sahip/misafir capability | {connectionId} | {description: {...} veya null} |
| close | sahip/misafir capability | {connectionId} | {ok:true} |

Diğer yollar, query parametreleri, keyfi gövde alanları, WebSocket/Upgrade, ses/video medya SDP, text/JSON oda mesajları ve relay istekleri yoktur. HTTP gövdesi stream halinde 40 KiB ve 10 saniyelik okuma süresiyle sınırlanır; SDP ayrı 16 KiB ve 32 aday sınırı taşır. Ağ parser'ı bilinen data-channel SDP alanlarını ve aday uzantılarını allowlist eder. Bu **tam SDP parser veya DLP sistemi değildir**; geçerli ICE alanına keyfi veri saklama olasılığı bütünüyle önlenemez. Gerçek RTCPeerConnection son doğrulamayı yapmalıdır. Yeni tarayıcı SDP varyasyonlarında yanlış ret mümkün; Chromium 158 yerel testinde görülen `a=extmap-allow-mixed` yalnız çıplak, tekil flag olarak desteklenir. Diğer tarayıcılar doğrulanmadan genel kullanım yok.

## Cloudflare bağlama örneği (bu branch'te çalıştırılmadı)

Worker default export ve SignalMailboxDurableObject named export aynı kaynak modülüdür. Yereldeki TypeScript derlemesi doğrulandı; Wrangler/Cloudflare runtime bu branch'te **çalıştırılmadı veya değiştirilmedi**. Kullanıcı ayrı sohbetten Cloudflare pilotunun orada kurulduğunu ve anonim create isteğinin 403 döndürdüğünü bildirdi; bu branch bu durumu bağımsız doğrulamaz. Aşağıdaki yalnız referans yapılandırma; etkili Cloudflare yönetim, maliyet ve izinler ayrıca değerlendirilmeli.

Asıl örnek yapılandırma depo kökünde **wrangler.example.toml** olarak tutulur. Bu dosya default wrangler.toml değildir; otomatik olarak devreye girmez. Worker's main, exported class ve SQLite DO binding/migration adı kaynakla eşleşir. workers_dev=false ve preview_urls=false ile default/public preview yayını kapalı, route/custom domain/account ID ayarlanmamıştır. Bir gerçek Worker oluşturma, mevcut deployment düzenleme veya hesap değişikliği değildir.

Wrangler'ın halen desteklediği legacy migrations array sözdiziminde new_sqlite_classes kullanılır; yeni exports lifecycle sözdizimiyle birlikte kullanma. Config'teki secrets.required yalnız bağlayıcı adını tanımlar ve hiçbir değeri içermez. Cloudflare'in resmi [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/), [Durable Objects class exports/migration](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) ve [Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/) belgeleri referanstır. Wrangler'ın gerçek config-schema ve runtime doğrulaması yapılmamıştır.

- SIGNALING_OPERATOR_TOKEN: deployment ortamından gelen, 32 random byte base64url olarak 43 karakterlik **secret**. Wrangler tarafında yalnız required binding adı vardır. Değeri onaylı gizli değişken yönetiminde tutulmalı; config, repo, paylaşılabilir ZIP veya tarayıcı dağıtımına eklenmemeli. Bu Worker secret sunucu tarafında one-time değildir: aynı değer configured kaldığı sürece create endpoint'e tekrar verilebilir; UI'nın formu temizlemesi bunu değiştirmez. Normal kullanıcıya dağıtılmamalıdır. Bu turda gerçek Cloudflare hesabı/secret değerleri okunmadı veya değiştirilmedi. Boş, eksik veya yanlış formatta ise tüm signaling hizmeti fail-closed.
- SIGNALING_ALLOWED_ORIGIN: bir tane tam Origin (örneğin açıkça seçilen yerel dashboard origin'i). Ayarlanmadığında Origin gönderen browser çağrıları reddedilir; host process çağrısı bunu göndermeyebilir. Joker CORS, cookies, arbitrary origins ve credential sharing yoktur. CORS erişim yetkisi değildir, ayrıca capability doğrulanır. İzinli browser origin'in kendisi de güvenilir olmalıdır.
- **SQLite-backed DO zorunlu**, legacy KV backend kullanılmamalıdır; tek storage kaydındaki 16 SDP çifti legacy 128 KiB sınırını aşabilir. SQLite key+value sınırı 8 MB olarak belgelenmiştir; pilotun gerçek CPU/storage davranışı ölçülmemiştir.
- Yalnız sabit named Durable Object instance (uap-signaling-v1) üzerinden erişim. DO doğrudan dışarı açılmaz. SQLite-backend storage transaction içinde her kayıt atomiktir. Misafir ticket'ı hash olarak tutulur ve bir kere transaction içinde tüketilir; gerçek token'lar kaydedilmez.
- Giriş, 5 dakikalık TTL ve alarm ile temizlenir; polling TTL'yi uzatmaz. Alarm ilk kayıttan önce ayarlanır (başarısızsa create reddedilir). Alarmlar gecikebileceğinden TTL **okuma/yazma öncesi de** kontrol edilir. Alarm tekrar çalışmaya dayanıklıdır. Kapatma kaydı hemen siler. Non-trickle WebRTC bağlantısında sahip yanıtı okuyup data channel açıldıktan sonra sinyal posta kutusunu asenkron olarak hemen kapatmayı dener; yerel şifreli mesajlaşma bu isteği beklemez. Başarılı temizleme SDP ve yetki hashlerini erken kaldırır ve pilot kapasitesini serbest bırakır. Aynı anda oda kapanırsa mevcut temizleme paylaşılır; önceki başarısız erken işlemde kapatma tekrar dener. Kapanış isteğinin kaybı durumunda 5 dakikalık TTL son emniyettir. Bu sinyal verisinin fiziksel/forensik silme garantisi değildir. DO alarm/transaction davranışının gerçek Cloudflare ortamında doğrulanması hâlâ gerekir.

## Pilot sınırları, gizlilik ve maliyet

Bu bir **küçük ölçekli pilot**: varsayılan 8, en fazla 16 eşzamanlı **iki uçlu signaling mailbox**; bu sayı AI ajan limitiyle (50 ajan hedefi) aynı şey değildir ve 50 kullanıcı/agent P2P kapasite testi anlamına gelmez. Pilot, tek DO throughput bottleneck'i, 8 create/dakika, mailbox başına 200 yetkili istek/dakika, process içinde normal işlemler için 200 istek/10 saniye ve 12 eşzamanlı handler; kapatma için ayrıca 40 istek/10 saniye ve 4 eşzamanlı handler rezervi kullanır. Normal publish/poll/create yükü bu ayrılmış kapatma admission bütçesini tüketmez. Eksik/bozuk bearer baştan (gövde/hash/storage öncesi) reddedilir. Geçerli biçimli sahte close istekleri kendi sınırını tüketebilir; aynı close lane saldırısı, paylaşılan storage arızası veya provider kesintisi kapatmayı hâlâ engelleyebilir; TTL fallback'i kalır. DDoS koruması değildir. Config üst sınırları kodda ayrıca doğrulanır. In-memory admission sayacı DO yeniden başlatıldığında sıfırlanabilir. Yetki dışı veya kötü niyetli kullanımdan koruma için pilot dışına çıkmadan gerçek edge rate limit/WAF, IP bazlı abuse kontrolü, güvenli provisioning, gözden geçirilmiş kota/maliyet politikası ve bağımsız güvenlik incelemesi gerekir. Bu sınırlar fatura garantisi değildir.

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
3. 13 signaling smoke/test senaryosunun başarılı çıkmasını bekle (sürüm değişirse güncel test sayısına bak). Bu, Wrangler dev veya Cloudflare runtime smoke değildir.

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
