# Deneysel ortak gönderim sözleşmesi

Bu belge yalnızca önceki v2 SDK deneyini anlatır. Güncel üç kişilik v3 deneyinin sınırları TRIO_TR.md dosyasındadır. Ortak oda dağıtımı, otomatik yönlendirme, sunucu depolaması veya yeni kullanıcı arayüzü içermez. Mevcut özel sohbetler v1 yolunu kullanır.

## Kapsam ve güven

BrowserPeerMessageChannel.experimentalSharing yalnız henüz trafik taşımamış, bağımsız deneysel bağlantıda bir kez seçilir. Uygulama tarafından otomatik çağrılmaz. Tarayıcı SDK deneyi mevcut şifreli çerçeveyi kullanır. İçteki sharing türü v2 olarak doğrulanır. Özel message ve control aynı kanala karışamaz. Özel içerikte JSON ve /all yorumlanmaz. Eski istemcinin bilinmeyen paketi reddetmesi beklenir. Deneysel kanalda özel metne geri dönülmez.

Her uç eş oturumuna bağlı pair, bağımsız grup kimliği group, bu bağlantıya atanmış member, pozitif üyelik sürümü epoch, ortak mutlak son tarih expires ve kendi yerel iptal sinyali membership sağlar. Kapsam güvenilen yerel üyelik kaydından gelmelidir. Gelen paketten üye türetilmez. Kaynak yalnızca eş bağlantısını tanımlar. Gerçek kişi kimliği kanıtlanmaz. Güvenilen uygulama kodunun açık onayı kullanıcıdan alması gerekir. SDK true argümanını doğrular, kullanıcı hareketini ispatlamaz.

## İşlem sırası

1. Sahip offer(true) çağırır. Konuk receive ile doğrular.
2. Konuk accept(true) çağırır. Sahip receive ile doğrular.
3. Sahip confirm(true) çağırır. Konuk ready paketini doğrular.
4. Konuk her ayrı metin için request(text, true) çağırabilir. Sahip receive ile yalnızca doğrulanmış istek nesnesini alır. Başka alıcı, dağıtım yöntemi ve teslim garantisi yoktur.

Yerel geçiş çerçeve üretildiğinde gerçekleşir. Taşıma sıralı ve güvenilir olmalıdır. Gönderim belirsizleşirse çağıran kanalın iki ucunu kapatmalıdır. Sıra, yön, kapsam ve kanonik paket baytları denetlenir. Üyelik iptali, hata ve süre aşımı için tekrar deneme veya otomatik yükseltme yoktur. Her uçta en fazla 5 dakika, istek başına 2048 UTF-8 baytı ve bağlantı başına 10 saniyede 5 istek sınırı vardır. Son tarih her işlemde ve asenkron dönüşte denetlenir. Ayrı zamanlayıcı yoktur. İptal için yerel AbortController.abort() veya revoke() çağrılır.

## Kanıt ve sınırlar

npm test içinde peer-sharing.test.ts her iki rolü tarayıcı Web Crypto SDK ile çalıştırır. scripts/messages-live-smoke.mjs gerçek ana menüden başlayarak eski özel akışı üç bağlamda doğrular. Ardından iki bağımsız tarayıcı bağlamında yeni bir yerel RTCDataChannel açar ve sunulan SDK modülüyle deneysel akışı sınar. Ekran görüntüleri özel akışa aittir. Yerel test değişkenleri MESSAGES_UI_TR.md içinde açıklanır.

Deneysel çiftin davet kodunu, üyelik kapsamını ve SDP bilgisini test düzeneği bellekte aktarır. Ürün için ayrı sürümlü davet, yetkili üyelik kaydı, üyelik değişiminde bütün ilgili oturumların iptali, kapanışın eşe bildirilmesi, saat uyumu ve kullanıcı onayı henüz bağlanmadı. Bu nedenle üretim kullanımı için hazır değildir. Ortak isteğin başka misafire teslimi test edilmedi ve uygulanmadı. Bir sonraki adım dağıtımdan önce bu yaşam döngüsünü bağımsız incelemek olmalıdır. Deneysel RTC testinde gerçek WAN, TURN, Cloudflare dağıtımı, fiziksel cihaz veya hesap kullanılmadı.
