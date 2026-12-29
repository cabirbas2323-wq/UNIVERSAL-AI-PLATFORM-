# Trio ilk taşıma doğrulaması — yeniden oturum

Gerçek yerel Chromium 158 / Workerd SQLite DO fixture'ında yenilenen
ikinci trio'da, ikinci misafir teklifini beklerken 18 saniyelik timeout
görüldü. Worker create/join/publish/poll başarılıydı. Sahip ikinci RTC
bağlantısında ICE connected olurken aggregate peer connecting kaldı;
SCTP datachannel open geldi, peer connected olayından önce cohort
kapandı. Kayıt, aynı testte diğer bir bağlantı zaten kabul edilmişken
bütün cohort'un fail-closed kapandığını gösterdi.

Önceki negotiation endpoint channel open'da resolved işaretliyor,
aggregate connecting durumunu yeniden okuduğunda established
transport outage olarak bildiriyordu. Trio bu false availability
iletisini fail-closed kabul ediyordu. Gerçek transport henüz
doğrulanmadan open ile connected arasındaki geçici raporlama sırası
bu hataya neden olabilir.

Düzeltme: channel open ve hem peer connected hem ICE connected/completed
(ICE bilgisi olmayan mevcut uyumlu test yolu dahil) birlikte görülene
kadar negotiation **mevcut başlangıç deadline'ı** altında kalır.
İki ayrı state event ve tekrar okuma ile doğrulanır; deadline
uzatılmaz, tekrar deneme eklenmez. Failed/closed, gerçek disconnected,
abort ve önce doğrulanmış bağlantının sonraki mixed/checking outage
davranışları değişmez. Geçerli endpoint'ten önce signaling mailbox
emekliye ayrılmaz; geç gelen etkinlik kapalı scope'u diriltmez.

Trio'da şifreli hello için mevcut onChannel dinleyicisi zamanında
bağlanır. Uygulama seviyesinde guest accept/owner confirm ancak ilgili
endpoint'ler doğrulandıktan sonra görünür/yapılabilir; stale lifetime
ve link kimliği kontrol edilir, active/ready bu doğrulamadan önce
oluşmaz. Diğer pair/group/file protokollerinin şifreli attach ve
public crypto-ready tasarımına yeni frame-drop, tampon veya geniş
gating eklenmedi. Pair crypto-ready ile aggregate endpoint farklı
katmanlardır; bu mevcut ayrımı tüm platformda atomik readiness
garantisi olarak sunmuyoruz.

Deterministik state sırası, terminal/abort ve mevcut deadline
regresyonları peer-negotiation.test.ts içinde. Gerçek tarayıcı
yeniden çalıştırmaları sentetik yerel fixture'dır; fiziksel cihaz,
WAN, canlı Cloudflare, gerçek kullanıcı hesabı doğrulaması değildir.
Önceki root'un bağlantı kapanmadan guest connecting olarak kalan
farklı timeout'u ayrıca açık kalabilir; bütün intermittency
problemleri çözüldüğü iddia edilmez.
