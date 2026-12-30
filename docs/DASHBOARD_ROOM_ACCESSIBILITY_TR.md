# Oda ekranlarında klavye ve erişilebilirlik - odaklı denetim

Ana ekran, Odalar, oda oluşturma, hazır oda ve üç nokta oda yönetimi
görsel referanslarının mevcut yerleşimi ve açık/koyu tema korunur.
Değişiklikler yalnız dashboard HTML/CSS/JS ve ayrı denetim komutudur;
sunucu, yetki, MCP/AI/görev yürütme veya mesajlaşma protokolü değişmez.

## Gerçek yerel tarayıcıda bulunan ve düzeltilenler

- Ana içeriğe geç bağlantısı görünür ana bölümü hedefler. Ayarlarda
  ilk görünüm bölümü odaklanır; Tab ile tema seçimi ve ayar araması
  atlanmaz. Diğer ekranlarda o anki dashboard ana içeriği kullanılır.
- Oda özeti gecikmeli döndüğünde kartlar yenilense bile klavye ile seçilmiş
  odanın veya yönetim düğmesinin oda kimliği/işlemi korunur. Başka bir
  kontrol veya modal odaktaysa odak çalınmaz.
- Hazır oda kataloğu dönerken önceki düğme yeniden çizilebilir. Escape
  ile çıkıldığında güncel aynı şablon düğmesi bulunur; bulunamaz veya
  kapalıysa görünür ana içerik güvenli geri dönüş noktasıdır.
- Üç nokta menüsünden açılan oda düzenleme penceresi vazgeçildiğinde
  oda işlemleri düğmesine geri dönülür. Native disclosure Enter/Tab/Escape
  davranışı ve mevcut başarılı işlem navigasyonu korunur.
- Oda oluşturma sonucu teknik ayarlar paneli kapalı olsa da dashboard
  içinde kalıcı, görsel yer kaplamayan erişilebilir bir canlı durum
  bölgesine aktarılır. Açık modal veya ayar panelinin mevcut durum
  bildirimleri gereksiz yere iki kez yayınlanmaz.
- Açık/koyu temalarda normal oda düğmeleri ve oda formu alanlarının
  sınırı belirginleştirildi. Açık tema odak halkası koyu mor, koyu arka
  planlı alanlarda cyan bırakıldı. Oda girişlerinde etiket ile odak
  çizgisi ayrıldı; örnek giriş metni temaya uygun okunur renk kullanır.
  Dekoratif panel, logo ve arka plan renkleri değiştirilmedi.

## Ölçülen örnekler

Gerçek Chromium'da açık ve koyu oda oluşturma alanı için hesaplanan
RGB(A) katı renkler kullanıldı. Rakamlar tüm ekranın WCAG denetimi değil,
yalnız bu seçili kontrollerin sınır/çevre ve görünür odak renkleridir.

| Ölçüm | Önce | Sonra |
|---|---:|---:|
| Açık giriş sınırı / dolgu | 1,78:1 | 4,90:1 |
| Açık giriş sınırı / çevre | 1,62:1 | 4,47:1 |
| Açık klavye halkası / çevre | 1,63:1 | 7,68:1 |
| Koyu giriş sınırı / dolgu | 2,02:1 | 5,34:1 |
| Koyu giriş sınırı / çevre | 1,88:1 | 4,98:1 |
| Koyu klavye halkası / çevre | 9,60:1 | 9,60:1 |

Son sürümde açık/koyu giriş örnek yazı kontrastı 9,10:1 ve 11,62:1,
etiket ile alan arası 7,38 CSS px (5 px'lik odak çizgisi/boşluğu
etikete değmez). Her iki temanın koyu üç nokta popup alanında seçili
klavye halkası 10,31:1. Forced colors modunda gerçek klavye odağı ve
3 px belirgin outline korundu. Bunlar katı renk örnekleridir, gradient
tüm ekran, renk körlüğü, büyütme veya her etkileşim alanı değerlendirmesi
değildir.

## Tekrarlanabilir yerel denetim

Derlemeden sonra:

```sh
PLAYWRIGHT_MODULE=/absolute/path/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/path/chromium \
UAP_RTC_LOOPBACK=1 \
node scripts/dashboard-room-a11y-smoke.mjs
```

Test yerel HTTP, gerçek Chromium klavye olayları, erişilebilirlik
ağacı, hesaplanan kontrastlar ve sentetik geçici odaları kullanır.
Gerçek oda özeti isteği test sırasında kısa süre tutulur; gecikmeli
odak kaybı gözlemlenip doğrulanır. 1280×900 ve 390×844 görünüm,
açık/koyu temalar, mevcut erişilebilir isimler, modal ve üç nokta
navigasyonu, yalnız bir açık test oda kaydı ve dış ağ isteği yokluğu
denetlenir. `UAP_A11Y_BASELINE=1` önceki sürümün gözlemlerini rapor
olarak kaydetmeye yarar; varsayılan yeni sürümde tüm gözlemler
başarılı değilse test başarısızdır. `UAP_A11Y_OUTPUT` mutlak dizine
gerçek sentetik ekran görüntüleri isteğe bağlı kaydedilir.

Fiziksel ekran okuyucuyla sesli deneyim, gerçek Windows veya dokunmatik
cihaz, tarayıcı dışı masaüstü, bütün sayfalarda tüm erişilebilirlik
kriterleri doğrulanmış değildir. Bu rapor WCAG uyumluluk sertifikası
veya genel erişilebilirlik garantisi değildir.

### Masaüstü sol menü kaydırma düzeltmesi (29 Aralık)

Gerçek headless Chromium'da sentetik oda seçildiğinde 1280×900 görünümde
dekoratif gezegen, sabit rayın 900 px yüksekliğini 1055 px sanal kaydırma
alanına çıkardı. Ray 155 px kaymıştı; marka üst sınırı -142 px olduğundan
logo ve uygulama adı tamamen görünmüyordu. Dekorasyon artık kendi kırpılmış,
etkileşimsiz katmanında; gerçek ray gerektiğinde hâlâ kaydırılabilir.
Aynı gerçek fixture'da ray ölçüsü 900/900 px, scrollTop 0, marka üst sınırı
12.8 px ve görünür. 1024×500'de marka görünür, menü kaydırması gereksiz;
1024×230'da gerçek Tab ile Ayarlar'a odaklanınca ray gerçekten 74 px
kaydırılır. 390×844 mobil menü erişilir. Bunlar sentetik yerel sayfada
ölçülen geometri ve klavye davranışıdır; tüm ekran/OS kombinasyonu veya
WCAG uyumluluğu garantisi değildir. Görsel referanstaki logo, gezegen,
mor vurgu ve durum kartı masaüstünde korunur.

`UAP_RTC_LOOPBACK=1 PLAYWRIGHT_MODULE=... CHROMIUM_EXECUTABLE_PATH=... node scripts/dashboard-rail-viewport-smoke.mjs`

### Ana ve alt oda araması (30 Aralık)

**Odalar** sayfasında ana oda ve seçili ana odaya ait alt oda adları ayrı
girişlerden aranabilir. Türkçe büyük/küçük harf, aksanlı veya aksansız
yazım ve birden fazla kelime desteklenir. Arama yalnız yüklenmiş, izinli
oda listesini filtreler; ağ isteği göndermez, oda seçmez ve rol değiştirmez.
Sayım yalnız o listede görünür olanları gösterir; sonuç bulunmadığında
arama temizlenebilir. Escape veya etiketli Temizle düğmesi aramayı siler.
Kimlik veya ekran değiştiğinde aramalar, ana oda değiştiğinde alt oda
araması sıfırlanır. Aynı ana oda yenilendiğinde arama korunur.
Gecikmeli oda özeti kartları yenilese bile arama alanının odağı ve
imleci korunur. Gizli kartlar klavye sırasından çıkar.

Gerçek yerel Chromium testi: `scripts/dashboard-room-search-smoke.mjs`
(yukarıdaki aynı loopback/Playwright koşulları). İki ayrı sentetik kullanıcı,
yetki sınırı, gecikmiş özet, 320 px, tema ve klavye davranışı test edilir.
`UAP_ROOM_SEARCH_OUTPUT` mutlak dizine gerçek test ekran görüntülerini
kaydetmek için isteğe bağlıdır. Arama API'si, sunucu taraflı indeksleme
veya tüm cihazlar için erişilebilirlik garantisi değildir.


### Alt oda kayıt durumu filtresi

Alt oda adı aramasıyla birlikte üç yerel görünüm seçeneği kullanılır:
**Tümü**, **Etkin/bağlanıyor veya belirsiz**, **Etkin kaydı yok**.
Bağlanıyor/ready/busy kaydı görüldüyse etkin grubuna girer; yüklenmeyen,
alınamayan veya kısmi listede etkin kayıt gözlenmediyse belirsiz kalır.
Yalnız eksiksiz doğrulanmış oturum listesinde connecting/ready/busy yoksa
etkin kaydı yok grubuna girer (boş, created, failed veya stopped kayıtlar).
Bu registry metadata'sıdır; gerçek süreç/hesap sağlığı veya oda kapanışı
kanıtı değildir. Kısmi ve bilinmeyen kayıtlar pasif kabul edilmez.

Filtreler yalnız ekranda çizilmiş alt oda kartlarına uygulanır. Oda seçimi,
genel sayaçlar, AI yönetimi, kopyalama/taşıma seçenekleri ve izinler
değişmez. Ağ isteği yazma veya saklama yoktur. Aynı kapsam
yenilenince filtre korunur; kimlik, ana oda ya da geçerli rol kapsamı
değişirse sıfırlanır. Temizle aramayı, Filtreleri temizle iki seçeneği
sıfırlar. Gecikmiş/başarısız özet kartları yenilese de seçim odağı korunur.

Gerçek yerel Chromium: `scripts/dashboard-room-status-filter-smoke.mjs`
(aynı açık loopback/Playwright koşulu). `UAP_ROOM_STATUS_OUTPUT` mutlak
dizin ile gerçek sentetik fixture ekran görüntüsü isteğe bağlıdır.
Karışık kayıt durumları, kısmi ve başarısız overview, rol/kimlik/kapsam,
320px, forced-colors, sıfır yazma ve dış bağlantı doğrulanır.

Ayarlar ekranının gerçek Chromium klavye testi 1280×900 ve 375×812 boyutlarında tema, arama, sıfır sonuç, Escape, odaklı bölüm geçişleri ve yerel bağlantı sonrası odağı doğrular. Bağlantı sonucu geldiğinde kullanıcı başka bir kontrole geçmişse odağı çalmaz. Bu, tüm ekran okuyucuların testi değildir.
