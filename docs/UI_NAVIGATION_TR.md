# UAP içi gezinme

Ana ekran, Odalar, Ayarlar ve Mesajlaşma bağlantıları aynı sekmede ilerler.
Mesajlaşma sayfasında oda, açık oda kurulum penceresi, davet/kısa kod veya
mesaj taslağı bulunuyorsa başka bir UAP sayfasına geçmeden önce onay istenir.
İptal sayfayı ve bellekteki geçici alanları korur; devam onayı P2P odalarının
kapanabileceğini ve geçici alanların temizleneceğini açıklar. Bu değerler
gezinme için depolanmaz.

Üç kişilik deneysel sohbet de aynı sekmeli ana navigasyonda aktif oturum,
davet veya taslak için onay ister. Dosya eşleştirme, grup oturumu ve cihaz
onayı gibi bağımsız veya geçici durumu olan akışlar ayrı sekmede kalır; bağlantı
metninde bu açıkça belirtilir ve `noopener noreferrer` kullanılır.

Doğrulama: `npm run navigation:smoke` gerçek Chromium ile yalnızca loopback'te
çalışan uygulamayı açar. Sentetik geçici oda taslağında iptal ve devamı,
aynı sekme/history akışını, 0 istemsiz popup'ı ve açık ayrı oturum davranışını
sınar. Fixture hiçbir P2P ağına, provider'a veya dış servise bağlanmaz.
