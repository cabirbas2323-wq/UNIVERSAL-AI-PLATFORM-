# Kullanıcının AI'sına yerel UAP MCP bilgisi (deneysel)

UAP bir model veya planlayıcı çalıştırmaz. Bu **açıkça etkinleştirilen,
salt okunur stdio köprüsü**, MCP kullanan kendi AI istemcinizin tek bir
yerel odanın durum özetini alabilmesi için başlangıç noktasıdır.
Herhangi bir mevcut MCP eklentisini çalıştırmaz ve genel HTTP erişimi vermez.
Köprü kendiliğinden bir AI sağlayıcısına veya oda eklentisi olarak kaydolmaz.
İsteğe bağlı sabit workspace doğrulaması ve hazır oda şablon kataloğu da
aşağıdaki açık yapılandırmayla kullanılabilir.

## Hazırlık ve çalıştırma

1. Node 22.13+ veya desteklenen Node 24 ile kilitli bağımlılıkları
   kurun. Kaynak sürümünde `npm run check` ve `npm run build` çalıştırın;
   [önceden derlenmiş önizleme](PREBUILT_PREVIEW_TR.md) derleme gerektirmez,
   paketin manifestini ve bağımlılık kurulumunu doğrulayın.
   UAP yerel sunucusunu yalnızca 127.0.0.1 üzerinde açık Bearer kimliği
   ile başlatın; köprü sunucu başlatmaz.
2. [Yerel Bearer kimliği](LOCAL_BEARER_IDENTITY_TR.md) belgesini izleyin.
   Ayrı bir yerel aktör için rastgele 32 baytlık token üretin ve sunucu
   kimlik listesine yalnızca onun SHA-256 özetini ekleyin. Aktörün
   seçilen odaya üyeliği ve uygun workspace üyeliği olmalıdır. Mümkünse
   yalnızca bu odanın **viewer** rolündeki ayrı aktörünü kullanın.
3. Desteklenen eski MCP stdio istemcisinde komut olarak yerel `node`
   yürütücüsünün mutlak yolunu, tek argüman olarak bu kurulumdaki
   `dist/mcp-host/stdio.js` dosyasının mutlak yolunu seçin. Node 22/24
   ile derlenmiş bu komut sınandı; gerçek Codex, Claude, Gemini veya
   Windows MCP istemci kurulumu henüz sınanmadı. İstemcinizin yerel
   güvenli environment/secret yapılandırmasından şu değerleri aktarın:

| Değişken | Değer |
|---|---|
| UAP_MCP_HOST_ENABLE | `1` (olmadan başlamaz) |
| UAP_MCP_HOST_PORT | Güvendiğiniz yerel UAP sunucusunun gerçek sayısal portu |
| UAP_MCP_HOST_ACTOR_ID | Açıkça seçtiğiniz yerel Bearer aktörünün kimliği |
| UAP_MCP_HOST_ROOM_ID | Açıkça seçtiğiniz tek odanın tam, benzersiz kimliği |
| UAP_MCP_HOST_WORKSPACE_ID | İsteğe bağlı: seçtiğiniz odanın tam workspace kimliği; tüm araçlara ek scope kontrolü |
| UAP_MCP_HOST_TEMPLATES | İsteğe bağlı: yalnızca `1`; `UAP_MCP_HOST_WORKSPACE_ID` ile birlikte hazır şablon katalog ve detay araçları açılır |
| UAP_MCP_HOST_BEARER | Yetkili yerel istemciye ait kanonik 43 karakterlik token (gizli) |
| UAP_MCP_HOST_TIMEOUT_MS | İsteğe bağlı: tüm okuma için 250–10000 ms; varsayılan 5000 |
| UAP_MCP_HOST_ADAPTER_ID | İsteğe bağlı: yalnızca `chromium-cdp-browser` veya `touchpoint-native-desktop` |
| UAP_MCP_HOST_REPOSITORIES | İsteğe bağlı: yalnızca `1`; ayrıca [depo bağlantısı metadata rehberi](MCP_HOST_REPOSITORIES_TR.md) |

Ham token, özet, aktör/oda kimliği veya başka gizli yapılandırmayı AI
mesajına, URL'ye, komut satırına, Git'e ya da paylaşılan eklenti
dosyasına koymayın. Güvenli environment aktarımı yapamayan istemciyi
kullanmayın. Yanlış bir yerel servis seçilirse o servis Bearer token'ı
alır; portun gerçekten sizin UAP sunucunuza ait olduğunu önce doğrulayın.
Köprüye verilen statik Bearer, server tarafında sadece bu MCP okuma araçlarıyla
sınırlı bir yetenek token'ı değildir; normal yerel API aktörünün bütün
mevcut yetkilerine sahiptir. Bağlanan istemci/işletim sistemi sürecine
güvenmek gerekir. Token'ı AI modeline değil yalnızca güvenilir yerel
MCP köprü sürecine verin. Köprü onu çocuk süreçlere vermez ve başlarken
environment nesnesinden kaldırır; bellekteki token'a karşı OS seviyesinde
güvenlik, süreç izolasyonu veya TLS sunmaz. Token iptali için sunucu
kimlik yapılandırmasını değiştirip yeniden başlatın.

## Araçlar ve gerçek sınırlar

- `uap_room_status({})`: Tek odanın yerel registry verisi, rol,
  session toplamı/sahip sayısı, sınırlı durum ve sağlayıcı sayıları,
  bağlı MCP sunucu sayısı. Bu değerler bağlı AI'nın gerçek hesap
  erişimini, işinin bittiğini veya o anki sağlık durumunu kanıtlamaz.
- `uap_room_template_catalog({})`: Yalnız açık `UAP_MCP_HOST_WORKSPACE_ID`
  ve `UAP_MCP_HOST_TEMPLATES=1` birlikte verildiğinde sunulur. Yerel UAP
  API'sindeki statik katalog bu dağıtımın derlenmiş yerleşik kataloğuyla
  tam eşleşmelidir; aynı sürümü kullanın. Sonuç yalnız yerleşik şablonun
  sabit adı, ID'si, sürümü, alt oda ve gerekli kaynak **sayısı** ile toplam
  kayıt ve seçili üyelik rol özetini verir. Kullanıcı odalarının adları,
  özel talimatlar, şablon açıklamaları, kaynak içeriği, araç izinleri,
  hesaplar veya gerçek ajanlar verilmez. Yeni oda/AI/araç izni
  oluşturmaz, kaynak bağlamaz; bu bir katalog okumasıdır. En çok 16
  yerleşik şablon, 8 alt oda/şablon ve 16 kaynak tanımı/şablon kabul
  edilir; daha büyük veya farklı katalogda sonuç verilmez. Model
  şablonu seçip planlayabilir, işlemleri ayrıca kullanıcının yetkili
  yerel arayüzü/SDK'sı ile açıkça yürütmesi gerekir.
- `uap_room_template_detail({ "templateId": "software-development", "version": 1 })`:
  Aynı açık workspace + templates opt-in'iyle sunulur. Önce katalogdaki
  tam yerleşik şablon ID'sini ve sürümünü seçin; iki alan zorunlu, başka
  argüman kabul edilmez. Bilinmeyen ID/sürüm, seçili room/workspace yerine
  başka scope, URL veya ekstra alan ağ isteği başlatmadan reddedilir.
  Detay için de aynı sabit loopback katalog API'si ve aynı sürümdeki
  derlenmiş yerleşik katalog birebir doğrulanır; aktör, workspace, oda
  ve roller tamamlanınca tekrar doğrulanır. Sonuç yalnız sabit ID,
  sürüm/ad, `requiredResourceTypes` (kaynak türü ID'leri, dosya yolu
  veya gerçek kaynak değil), alt oda key/ad, `recommendedAgentRole`
  ve `capabilityHints` (düz statik yetenek önerileri) içerir. Açıklama,
  amaç/iş talimatı, kullanıcı odası adı, dosya/hesap/gizli bilgi veya
  gerçek yetki dönmez. `capabilityHintsOnly:true`,
  `permissionsGranted:false`, `resourcesBound:false` ve
  `agentSessionsCreated:false` bu sınırları açıkça belirtir.
  Kendi AI'nız bu metadata ile uygun hazır odayı ve gerekli araç
  türlerini karşılaştırabilir; aracı çalıştırmak hiçbir odayı
  kurmaz/planlamaz, herhangi bir AI başlatmaz ve işlem yetkisi kazandırmaz.
  Çıkış 3300 baytlık JSON ile sınırlıdır; MCP'nin text ve structured
  kopyaları 8 KiB tel sınırında kalır.
- `uap_environment_adapter_status({})`: Yalnızca açıkça seçilen
  yerleşik adaptörün kayıtlı olup olmadığı ve sınırlı tanımlayıcı
  metadata. Mevcut `GET /api/adapters` platform sahibi izin kontrolünü
  aşmaz. Viewer bu bilgiyi okuyamaz; owner token'ı vermek daha geniş
  yetki riski doğurur, sırf bu isteğe bağlı araç için yükseltmeyin.
  Kayıt bilgisi hedefin erişilebilirliğini, gerçek gözlem yapıldığını
  veya canlı bağlantıyı kanıtlamaz (`availability:not_probed`).
- `uap_room_repository_links({})`: Ayrı açık opt-in ile mevcut oda paylaşımlı
  canonical GitHub URL metadata. [Mevcut kapsam ve sınırlar](MCP_HOST_REPOSITORIES_TR.md).
  Workspace sabitlenmişse ekstra depo doğrulamasından sonra da workspace/oda
  rolü ve kimlik yeniden kontrol edilir; bu araç depoya erişmez.
- Şablon detail aracı yukarıdaki tam sabit yerleşik ID/sürümü alır;
  diğer tüm araçlar yalnızca boş bir argüman nesnesi kabul eder.
  Hiçbiri oda, workspace, oturum, başka endpoint/URL, dosya, komut
  veya model parametresi almaz. Room/actor/workspace seçimi host yapılandırmasıdır,
  modelin değiştirebileceği argüman değildir. Eski room-only yapılandırmada
  workspace/oda listesi okunmaz. Workspace açıkça sabitlenirse mevcut
  yetkili `GET /api/workspaces` ve yalnız seçilmiş workspace'in
  `GET /api/workspaces/:workspaceId/rooms` bounded SDK listeleri ile
  tam eşleşme ve roller başta/sonda doğrulanır; diğer liste kayıtları
  ve kullanıcı adları/oda adları bridge çıktısına veya loga aktarılmaz.
  Farklı workspace'e ait oda, eksik üyelik, aktör remap'i, değişen
  workspace veya oda rolü sonucu engeller. Eski araçlar aynı kalır;
  workspace bağlı araç sonuçlarına yalnız seçilen `workspaceRole`
  eklenir. `TEMPLATES=1` tek başına ya da boş/geçersiz workspace ile
  başlatılamaz.
- Sonuçlar yalnızca sabit alan ve izin verilen değerlerden oluşur.
  **Yerleşik şablon ID/adları ve açık depo metadata opt-in'i dışında** oda, workspace, oturum, sunucu ve
  kullanıcı kimlikleri, kişisel etiketler, ham komut ve şema, mesajlar, dosyalar ve eylemler aktarılmaz.
- Köprü sabit 127.0.0.1 origin için doğrudan HTTP GET yapar; proxy,
  DNS, yönlendirme veya uzak URL yoktur. Her araç isteği kimlik ve
  seçilen oda yetkisini başta ve sonda yeniden kontrol eder; workspace
  bağlandıysa o rol ve tam oda↔workspace ilişkisini de tekrar doğrular.
  Yetki değişmişse veya doğrulanamamışsa veri döndürmez. Bu API okumaları
  ayrı HTTP istekleri/snapshot'lardır; işlem içi atomik yetki
  kilidi veya sonradan iptal edilen, daha önce modelin aldığı veriyi
  uzaktan silme garantisi değildir.
- Bir bağlantı aynı anda tek metadata okuması, 60 saniyede en fazla 20
  okuma, 512 benzersiz request ID ve 1024 giriş satırı ile sınırlıdır.
  Satır başına giriş 16 KiB, çıkış 8 KiB, HTTP JSON 512 KiB; JSON
  iç içe derinlik sınırı 32'dir. Hatalarda veya timeout'ta önbellekten
  veri / otomatik retry yoktur. Uygun cancellation, EOF ve süreç
  kapanışı aktif isteği keser; iptal sonrasında geç sonuç yayınlanmaz.
  Art arda ayrı süreç kuran güvenilmez istemciye karşı global rate
  limit değildir.

## Protokol uyumu ve test

Desteklenen eski MCP protokol revizyonu yalnızca **2025-11-25**.
`initialize`, `notifications/initialized`, `ping`, `tools/list`,
`tools/call`, eşleşen `notifications/cancelled` ve standart
newline-delimited JSON-RPC stdio akışı vardır. Daha yeni bir istemci
bu revizyonu kabul etmezse bağlanmamalıdır. Modern `server/discover`,
Streamable HTTP, uzak bağlantı, resource/prompt, logging, sampling,
task yürütme, pagination ve diğer MCP özellikleri sağlanmaz.
Uyum uygulaması doğrudan şu resmî eski revizyon sözleşmelerinden
yararlanır; harici paket/kod içe alınmadı:

- [Yaşam döngüsü](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)
- [Stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- [Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [Cancellation](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation)

Odaklı test:

```sh
node --import tsx --test --test-concurrency=1 src/tests/uap-mcp-host.test.ts src/tests/uap-mcp-host-workspace.test.ts
# Bash, temiz derlemenin gerçek stdio komutuyla aynı test:
UAP_MCP_HOST_TEST_COMPILED=1 node --import tsx --test --test-concurrency=1 src/tests/uap-mcp-host.test.ts src/tests/uap-mcp-host-workspace.test.ts
```

PowerShell derlenmiş komut testi için geçici
`$env:UAP_MCP_HOST_TEST_COMPILED='1'` ayarını yapıp yukarıdaki Node
komutunu çalıştırın. Testler sentetik token, gerçek yerel UAP HTTP ve
ayrı stdio çocuk süreci, kontrollü sahte bir MCP sunucu kaydı ve
kötü/bozuk loopback API fixture kullanır. Gerçek MCP aracını çalıştırma,
AI hesabı, dış ağ, Cloudflare veya üretim dağıtımı sınanmaz.

Workspace doğrulaması, şablon katalog ve detay testleri ayrıca projedeki
mevcut stdio MCP istemcisinin sentetik, ayrı bir bridge sürecine açıkça
bağlanmasını sınar. Tüm mevcut yerleşik şablonların sabit detail verileri,
geçersiz ID/sürümün ağ isteği olmadan reddi, gerçek iki kopyalı tel boyutu
ve detail sırasında role değişimi/iptal de kontrol edilir. Gerçek viewer rolü ve iki workspace, yanlış oda/workspace,
rol farklılaşması, oda üyeliği iptali, sentetik son kimlik remap'i,
katalog değişikliği ve gizli bilgi echo denemeleri işlenir. Bu test
otomatik eklenti kaydı veya gerçek model sağlayıcısı başlatmaz.
