# Gerçek Playwright MCP — isteğe bağlı yerel doğrulama

UAP'ın Chromium CDP yapısal gözlem adaptörü ayrı kalır. Bu örnek yeni
AI/görsel model, otomatik tarayıcı erişimi veya Playwright Page adaptörü
eklemez. Microsoft'un mevcut Playwright MCP sunucusu, UAP'ın mevcut stdio
MCP kaydı, araç kataloğu, oturum/oda ve ayrı araç izinleri üzerinden
kullanılır. Varsayılan kapalı; paket bağımlılık olarak eklenmedi.

## Doğrulanan paketler

Resmî npm kayıtları (https://registry.npmjs.org/) ve Microsoft kaynağı
(https://github.com/microsoft/playwright-mcp) üzerinden sabit sürümler:

- @playwright/mcp 0.0.88, Apache-2.0
  SHA-256 65a5a2034dadf3f21950a132027e93d8b88f18237caee0f34eee3d347b09c4a7
- playwright 1.67.0-alpha-2026-12-17, Apache-2.0
  SHA-256 63f4d0babb0b7669fb53ff5155dab1557f8ca33bee17bb0478d4771d0bfd8931
- playwright-core 1.67.0-alpha-2026-12-17, Apache-2.0
  SHA-256 4cd0cba24275f0d7fbda71e441642005e8f7f0fc937f09ed7bf3d53c5ed899f1

Yalnızca tam sürüm arşivlerinin resmî kayıt SHA-512 bütünlük değerleriyle
eşleştiği doğrulandı; yerel geçici dizine açıldı, kurulum betiği veya
sistem geneli kurulum yapılmadı. Bu eşleşme bağımsız tedarik zinciri
imza doğrulaması ya da güvenlik denetimi değildir. Apache-2.0 LICENSE
dosyaları upstream arşivlerinde bulunur; hiçbir upstream kod UAP'a
kopyalanmadı. Bu alfa bağımlılığı tüketici üretim sürümü önerisi değildir.

## Çalıştırma

Önce yukarıdaki sabit sürümleri güvenilir biçimde doğrulayıp ayrı
dizinde hazır edin. Birbirine göre normal npm node_modules yerleşimi
gerekir. Güvenilir yerel Chromium ikilisinin mutlak yolunu verin.

```sh
npm run build
UAP_ENABLE_PLAYWRIGHT_MCP_FIXTURE=1 \
UAP_PLAYWRIGHT_MCP_ENTRY=/trusted/node_modules/@playwright/mcp/cli.js \
CHROMIUM_EXECUTABLE_PATH=/trusted/chromium \
node scripts/mcp-playwright-smoke.mjs
```

Normal çalıştırma tarayıcı sandbox'ını açık ister. Yalnızca izole
test ortamında, sandbox mevcut değilse açıkça
UAP_ISOLATED_CHROMIUM=1 kullanılabilir; bu durumda tarayıcı sandbox'ı
kapalıdır ve üretim güvenlik iddiası yoktur.

Bu test ayrı geçici HOME, bellek içi oda verisi, ayrı boş tarayıcı
bağlamı, yerel test web sunucusu ve sentetik erişilebilirlik etiketi
kullanır. Kullanıcı geçmişini veya profilini bağlamaz. Yalnızca bu
sentetik loopback adresine gezinme ve okuma çağrısı yapar. İzinler
tam oturum + araç bazındadır; oda sahibi kaydeder ve her araç için
ayrı açık izin gerekir. Gezinme aracı yeni katalog bildirimi üretebilir,
bu yüzden yeni snapshot çağrısından önce katalog yeniden okunur.
Eski katalogla çağrı 409 alabilir ve bu güvenli bir ret davranışıdır;
otomatik yeniden deneme veya izin genişletme yoktur.

Gerçek Chromium 158.0.8127.0 ile 25 katalog aracı, tek sentetik
gezinti, düğme ve metin kutusunun yapısal snapshot'ı ve CSS viewport
koordinatı (40,80,230,36) doğrulandı. UAP'ın sağlayıcı sonucu
unverified/verified:false kalır; ayrı yerel HTTP sayacı tek gezinmeyi
gösterir. İzin yokken, yanlış sesyon/oda/araç ile ve izin iptalinden
sonra çağrı reddedilir; idempotency replay reddedilir. Linux'ta kayıt
kaldırma sonrası gözlemlenen canlı süreç ağacı sonlanır.

## Sınırlar

Playwright MCP'nin allowed-origins seçeneği güvenlik sınırı değildir
ve yönlendirmeleri kapsamaz. UAP'ın araç bazlı izni yalnızca tam
argüman/URL güvenliği veya subprocess OS izolasyonu anlamına gelmez.
Test yalnızca kendi sentetik adresini çağırır; gerçek hesap, dış site,
Windows veya uzak kullanıcı cihazı denenmedi. Ağ trafiğinin tamamı
paket seviyesinde izlenmedi; yalnızca fixture'a gelen istekler sayıldı.
Gerçek tarayıcı erişimi ayrı operatör onayı, sınırlı süreç ve ağ
politikaları gerektirir. Kod yürütme/click/file erişimi verilmedi ve
otomatik UI eylemleri gerçekleştirilmedi.
