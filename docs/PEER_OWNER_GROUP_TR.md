# Çoklu eş: deneysel owner-local SDK

`BrowserOwnerPeerGroup` (`src/collaboration/peer-owner-group.ts`) v1 iki kişilik WebRTC/WebCrypto oda sözleşmesini değiştirmeden aynı oda sahibinin birbirinden **bağımsız ve ayrı davet sırlı** 1–8 eş bağlantısını yönetir. Bu sınır insan cihazı bağlantıları içindir, 50 yerel ajan kapasitesiyle aynı metrik değildir. Her eş kendi cihazı ve AI hesabını kullanır. Sinyalleşme sağlayıcısı sadece görüşmeyi kurar/kapatır; mesaj ve sonuçlar sinyalleşme servisine gitmez.

Bu aşama tam ortak grup iletişimi/mesh değildir. Sahip, açıkça seçtiği birden çok hazır eşe kendi mesajını ayrı şifreli kanallardan gönderebilir. Misafirin mesajı yalnız bağlı sahibine gelir; otomatik misafir-misafir relay veya diğer misafirlere hesap, özel konuşma ya da mesaj açılması yok. Misafir kimliği owner-local eş bağlantısının opak adıyla bağlanır; mesajdaki iddia kimliği değiştirmez. Gerçek kullanıcı kimliği/kimlik doğrulama ve ileri gizlilik için ayrı inceleme gerekir.

## Kullanım (host tarafı)
```ts
const group = new BrowserOwnerPeerGroup({
  maxMembers: 3,
  roomOptions: { rtcConfig: { iceServers: [] } },
  onGuestMessage: ({memberId, text}) => {
    // Sadece yerel sahibin izinli ekranına iletin; otomatik relay yok.
  }
});
const invite = await group.invite("local-peer-a", signalingForPeerA);
// Daveti yalnız seçilmiş kişiye verin. group.list() gizli davetleri içermez.
// Her peer için yeni tek seferlik signaling create/provision çağrısı gerekir.
// Hazır üye için:
const results = await group.send(["local-peer-a"], "Merhaba");
// Yetki kaldırma:
await group.remove("local-peer-a");
// Sahip ayrılınca:
await group.close();
```

Her gönderim çağrısı açık, tekil hedef listesi ister; durumlar: transport_accepted (yerel taşıma kabulü, uzak teslim kanıtı değil), not_ready, busy, failed, closed. Kısmi sonucu saklamaz veya otomatik tekrar göndermez. Aynı eşte paralel şifreleme yoktur. Ayrılma/iptal yalnız seçilen eşin transport/mailbox'ını kapatır; sahip kapanınca tüm eşler geçersiz kılınır, gecikmiş davet sonuçları kapanır. Close hatası olursa yerel grup kapanmış kalır ve doğrulanamayan cleanup hatası döner. Kapalı veya bağlanmamış eşten yeni mesaj aktarılmaz. Kaldırılmış fakat henüz tamamlanmamış davet veya transport temizliği kapasiteyi tutmaya devam eder. Aynı yerel kimlik veya dolu kapasite ile yeni davet reddedilir; temizleme tamamlanınca tekrar denenebilir. Sağlayıcı yanıtı hiç dönmezse ilgili slot yeniden kullanılmaz (sınırsız bağlantı açılması yerine güvenli kapasite reddi).

## Gerçek yerel test (opsiyonel)
```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
UAP_RTC_LOOPBACK=1 node scripts/peer-owner-group-live-smoke.mjs
```
Sadece izole loopback test ortamında, güvenilir Chromium (sandbox açık) ve sentetik medya aygıtıyla (gerçek medya yok): 4 ayrı tarayıcı bağlamı, 3 bağımsız RTCDataChannel/WebCrypto çifti, owner fanout, guest-private mesaj, tek eş yetki kaldırma, sahibin tamamını kapatması, yalnız SDP sinyalleşmesi. WAN, NAT, TURN, ayrı fiziksel cihazlar, Cloudflare canlı deployment, grup mesh/üyelik kriptosu ve dashboard yönetimi henüz doğrulanmadı. Normal proje bağımlılığına Chromium eklenmedi.

Aynı smoke testi ayrıca gerçek yerel Miniflare/workerd ve SQLite Durable Object sinyal katmanına bağlanabilir:

```sh
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
MINIFLARE_MODULE=/mutlak/miniflare/dist/src/index.js \
UAP_RTC_LOOPBACK=1 UAP_LOCAL_WORKER=1 node scripts/peer-owner-group-live-smoke.mjs
```

28 Aralık yerel testinde hem bellek içi sağlayıcı hem workerd modu geçti. Her mod 4 ayrı Chromium bağlamında 3 benzersiz şifreli RTC çifti oluşturur; varsayılan adaptif polling kullanılır. Yerel sinyal kapatma yanıtı ile üç mailbox'ın **uygulama mesajından önce** temizlendiği doğrulanır; eski sahip/misafir yetkileri ve davet biletleri reddedilir (workerd modunda eski poll yetkilerine gerçek 403). Buna rağmen tüm yerel bağlantılar hazır kalır. Yalnız C'ye gönderilen mesaj A/B'ye gitmez; açık fanout çalışır, B'nin özel mesajını yalnız sahip alır. B kaldırılınca artık mesaj alamaz; sahip kapanınca A/C de kapanır. Workerd HTTP gövdelerinde yalnız signaling alanları vardır; uygulama mesajları, davet sırrı, bilet veya yetki token'ları gövdeye aktarılmaz. Testler gerçek loopback Chromium RTC ve gerçek **yerel** workerd içindir, kullanıcı hesabı veya canlı Cloudflare DNS/TLS/WAN değildir. Bu senaryo genişletilmiş doğrulama listesine de eklenmiştir.



## Sahip için çoklu misafir arayüzü (27 Aralık akşam turu)

Derlenmiş yerel sunucuda `/peer-group` ve ana ekrandan açılan `/messages-group` akışı host-only default, direct-preferred (STUN/TLS TURN) ve relay-only ICE seçeneklerini aynı grup boyunca sabit tutar. Owner her yeni misafir için ayrı `uapg1_…` kısa ömürlü create grant'i girer; public UI global Worker operator secret'ını kabul etmez veya depolamaz. Bu kodlar invite/signaling JSON'a kopyalanmaz ve bir başarılı create'te tüketilir. Her misafir kendi cihazında ayrı TURN credentials girebilir. STUN sağlayıcısı public IP adayını görebilir. Üçlü deneysel akış için iki ayrı grant gerekir. Operator grant kimlik doğrulaması değildir; gerçek RTC/WAN ve live Worker deployment bu dalda doğrulanmadı.

Sahip açık checkbox ile alıcıları seçer. Yalnız hazır ve seçilmiş alıcılara mesaj gönderilir; misafir mesajı otomatik relaye edilmez. Gönderim sonucu yerel taşıma kabulü/başarısızlık belirtir, karşı tarafın aldığı veya okuduğu iddiası değildir. Mesajlar düz metin olarak gösterilir; no-store, izole CSP, exact asset/module allowlist. Yerel geçmiş ve gönderim sonuçları yalnız sayfa belleğinde sınırlıdır (100 satır/100.000 karakter); ilgili misafir kaldırılınca onun yerel geçmişi ve davet silinir, sahip kapanınca tüm grup temizlenir. Ağdaki cleanup doğrulanamazsa yerel durum kapanır ve uyarı verilir. Tarayıcı kapatıldığında pagehide temizleme denenir; fiziksel ağ kaybında anlık uzak kapanış garanti değildir.

### Gerçek yerel browser + native workerd fixture

`node scripts/peer-group-ui-live-smoke.mjs` güvenilir Chromium, Playwright ve Miniflare mutlak modül yolları ile `UAP_RTC_LOOPBACK=1` gerektirir (bkz. LOCAL_VERIFICATION_TR.md). Gerçek 320px sahibi sayfasından iki farklı Chromium misafir sayfası davet edildi. Gerçek RTC/WebCrypto, yalnız seçilen misafire gönderim, iki alıcı, misafir özel mesajı düz metin, bir üyeyi çıkarma ve sahibi kapatma doğrulandı. Playwright sentetik .invalid HTTPS isteklerini **yerel** workerd/SQLite DO'ya yönlendirir; gerçek DNS, TLS, canlı Workers, fiziksel WAN/TURN veya kullanıcı hesabı değildir. Sinyal gövdesine mesaj veya davet sırrı gitmediği test edilir. Tam guest↔guest mesh, grup anahtarı ve untrusted same-host üretim güvenliği henüz yok.

### Yerel TLS TURN yedek taşıma doğrulaması (28 Aralık)

İzole Linux fixture'ı için güvenilir kurulu coturn, openssl, certutil, Chromium,
Playwright ve Miniflare gerekir. Test otomatik indirme veya sistem kurulumu yapmaz.
TLS TURN endpoint'i, kullanıcı ve geçici parola fixture tarafından üretilir;
gerçek TURN hesabı/alan adı girilmez. Komut:

```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
MINIFLARE_MODULE=/mutlak/miniflare/dist/src/index.js \
UAP_TURN_SERVER=/mutlak/turnserver \
UAP_RTC_LOOPBACK=1 UAP_LOCAL_WORKER=1 UAP_LOCAL_TURN=1 \
node scripts/peer-owner-group-live-smoke.mjs
```

Coturn izole bir dizine çıkarılmışsa güvenilir kütüphane yolunu
`UAP_TURN_LIBRARY_PATH=/mutlak/yerel/lib` ile verin. Test, rastgele yerel
yüksek portlar ve 127.0.0.1 listener/relay kullanır; düz UDP/TCP ve DTLS
client listener, uzak peer, CLI ve TCP relay uçları kapalıdır. Geçici sertifika
yalnız disposable browser NSS veritabanında güvenilirdir; OpenSSL IP/sertifika
doğrulaması başarılı olmalıdır. Tarayıcı sandbox'ı açık tutulur; sertifika
hatası yok sayılmaz. Fake media permission ve loopback ICE opt-in'i yalnız
bu izole teste aittir. Sertifika, özel anahtar, süreç, DB ve profil temizlenir.

Node 24 ile yerel gerçek coturn 4.6.1, Chromium 158 ve
Miniflare/workerd SQLite DO üzerinde 4 bağlam/3 ayrı WebRTC+WebCrypto çiftinin
tamamı relay-only çalıştı. Altı canlı peer bağlantısının seçili ICE pair
istatistiği (succeeded, local=relay, remote=relay, relayProtocol=tls) doğrulandı;
yalnız SDP adayları değil, gerçekten seçilmiş taşıma kontrol edildi. Üç
sinyal mailbox'ı uygulama mesajlarından önce temizlendi. Seçili alıcı,
fanout, özel guest mesajı, iptal ve owner close başarılı; sinyal gövdelerinde
uygulama içeriği, TURN parolası veya diğer gizli davet/yetki bilgileri yoktu.
Genişletilmiş doğrulamada `UAP_TURN_SERVER` verilirse bu senaryo da koşar.

Bu, doğrudan bağlantı yerine açıkça seçilen **relay-only** yerel testtir;
fiziksel WAN/NAT veya otomatik WAN fallback algoritması doğrulaması değildir.
Gerçek TURN sağlayıcısı maliyeti, uzak sertifikası, erişimi, log/retention
politikası ve canlı Cloudflare dağıtımı hâlâ ayrı değerlendirme gerektirir.

### Bağlantı yolu etiketi, iletişim yetkisinden ayrıdır (29 Aralık)

Şifreli eş hazır olduğunda mesajlaşma yetkisi doğrulanmış olabilir, ancak Chromium'un
seçili ICE çiftinin istatistiği henüz kararlı olmayabilir. Gerçek yerel fixture'da
iki uç `connected/connected` ve grup üyesi hazır iken ilk seçili host/host çift
`in-progress`, sonraki okuma ise `succeeded` döndü. Tek seferlik önceki tanı
bu yüzden kalıcı olarak “Bağlantı yolu doğrulanamadı” gösteriyordu.

Grup arayüzü bağlantı hazır olduğunda yalnız tamamlanmış fakat boş tanıyı en çok
üç kez, 0/150/300 ms aralıklarıyla okur; her okuma en çok 1 saniye bekler (süre
aşımında daha fazla okuma başlatılmaz). Yalnız mevcut, hazır üyeye ait gerçekten
seçili ve başarılı çift doğrudan/relay etiketi alabilir. Belirsizliğin devamı
“doğrulanamadı” kalır, gönderim izni değişmez. Ayrılmış üye veya kapanmış/yenilenmiş
grup geç sonuçları görmez; eski zamanlayıcı yeni sorgu yapamaz. Sürekli ağ izlemesi,
otomatik WAN fallback veya yolun hiç değişmeyeceği iddiası değildir.

`scripts/messages-live-smoke.mjs` içindeki doğrudan yol doğrulaması gevşetilmedi.
Ayrı `UAP_GROUP_PATH_DIAGNOSTICS=1` seçeneği, yalnız yerel sentetik fixture'da
hata anında üye hazır durumu, RTC durum geçişleri ve seçili çiftin aday türü/durumunu
raporlar; adres, SDP, aday kimliği, davet veya token değerleri raporlanmaz.
