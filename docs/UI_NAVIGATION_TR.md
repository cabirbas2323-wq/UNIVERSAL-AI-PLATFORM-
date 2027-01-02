# UAP içi gezinme

Ana ekran, Odalar, Ayarlar ve Mesajlaşma bağlantıları aynı sekmede ilerler.
Yerel masaüstü web uygulamasında açık bire bir veya grup odası varken Ana
Ekran, Odalar ve Ayarlar arasında geçiş artık P2P bağlantısını kapatmaz. Aynı
sekmedeki mesajlaşma belgesi bellekte kalır; geri dönüldüğünde oda, mesajlar,
taslak ve okunmamış sayaç korunur. Yeniden davet veya bağlantı kurulmaz. Sadece
sabit aynı kökenli yönetim ekranı görüntülenir; ona mesaj, anahtar veya davet
aktarılmaz (yalnız gezinme rotası ve okunmamış sayısı).

Henüz oda kurulmadan açık kurulum penceresi, davet/kısa kod veya geçici taslak
varken gerçekten belgeyi terk eden bir gezinme için önce onay istenir. İptal
bu alanları korur; devam geçici durumu temizleyebilir. Sekmeyi kapatmak, gerçek
sayfa yenilemesi veya açıkça odadan ayrılmak mevcut kapanış davranışını sürdürür.
Bu değerler tarayıcı depolamasına yazılmaz. Android'in mesajlaşma-only WebView'ı
masaüstü yönetim ekranını sağlamaz ve bu davranışa katılmaz.

Üç kişilik deneysel sohbet de aynı sekmeli ana navigasyonda aktif oturum,
davet veya taslak için onay ister. Dosya eşleştirme, grup oturumu ve cihaz
onayı gibi bağımsız veya geçici durumu olan akışlar ayrı sekmede kalır; bağlantı
metninde bu açıkça belirtilir ve `noopener noreferrer` kullanılır.

Doğrulama: `npm run navigation:smoke` gerçek Chromium ile yalnızca loopback'te
çalışan uygulamayı açar. Sentetik geçici oda taslağında iptal ve devamı,
aynı sekme/history akışını, 0 istemsiz popup'ı ve açık ayrı oturum davranışını
sınar. Fixture hiçbir P2P ağına, provider'a veya dış servise bağlanmaz.


Canlı yerel doğrulama: `scripts/messages-dashboard-persistence-live-smoke.mjs`
gerçek Chromium, yerel Workerd sinyal hizmeti ve WebRTC loopback bağlantılarıyla
iki bire bir oda ve bir grup odasını sınar. Yönetim ekranlarında mesaj alma,
okunmamış sayaç, taslak, geri/ileri geçmişi, yeniden sinyalleşme gerekmemesi,
açık kapatma ve gerçek yenileme sınırları doğrulanır. WAN, canlı Cloudflare
hizmeti veya fiziksel Windows/Android cihazı testi değildir.
