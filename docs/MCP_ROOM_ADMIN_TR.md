# Doğrudan oda eklenti kataloğu ve kesin araç izinleri

Oda ekranından **Eklentiler / Bağlantılar · MCP** bölümünü açın. Bu
pencere yalnız seçili odada **zaten bağlı** olan MCP sunucularının adını,
kesin araç adlarını ve geçerli katalog sürümünü gösterir. Eklentiyi
kendiliğinden kurmaz, sunucu başlatmaz, araç çağırmaz veya dosya okumaz.
Görüntüleyici ve düzenleyici yalnız katalog görebilir.

Normal pencere eski geniş debug API'sini kullanmaz. Oda üyeliği gerektiren
iki yeni, salt okunur projection API'si yalnız sunucu ID/adı, oda rolü,
araç adları, katalog revision ve çalıştırmanın ayrı izne bağlı olduğunu
döndürür. Ham komutlar, argümanlar, çalışma dizini, çevre değişkeni adları,
serverInfo, araç açıklaması ve raw schema tarayıcıya gönderilmez. Görünmez biçimlendirme/kontrol karakterleri arayüzde açık kaçış olarak gösterilir; böyle bir araç adı bu panel üzerinden yeni bir izin için seçilemez. Eski
API/teknik ayarlar geriye dönük uyumluluk için değişmez; o debug panelinin
ayrı erişim kuralları sürmektedir.

## Oda sahibinin açık izin kararı

1. Oda ve **kendi AI oturumunuzu** seçin. Başka kullanıcının oturumunda
   bu pencere yalnız katalog gösterir.
2. Bağlı sunucuyu ve katalogdaki tam araç adını seçin. Kesin izinler
   okunur; aktif, süresi dolmuş veya geri alınmış kayıtlar ayrı belirtilir.
3. İhtiyacınıza göre **15 dk izin ver** ya da **15 dk reddet** düğmesine
   basın. Kendi oturumunuz, oda, sunucu, araç, revision, işlem ve tam
   bitiş zamanı ekranda ikinci kez gösterilir. Tarayıcı saati geri gider
   ve daha önce gösterilen bitiş 15 dakikadan uzağa düşerse karar
   gönderilmez; izin süresi gizlice uzatılmaz.
4. Okuduktan sonra **Onayla**. Uygulama güncel katalog sürümünü ve
   oturumu tekrar okur, kesin scope ve revision ile mevcut oturum-izin
   API'sine tek karar gönderir. Yanıtın ardından aynı scope'un izin
   listesi üzerinden kayıt tekrar doğrulanmadan başarı gösterilmez.
5. Belirli bir kaydın **İzni geri al** işlemine basın; kendi ID'si
   yeniden gösterilip onay alındıktan sonra DELETE ve GET readback yapılır.
   Ret kaydını geri almak başka izinlerin geçerli hale gelmesine neden
   olabilir. Bu pencere araç çağrısı gerçekleştirmez; bir izin gelecekteki
   yetkili çağrıyı etkileyebilir.

Sunucu gerçek izin denetimini yapmaya devam eder. İzin ekleme sırasında
yetki ve katalog revision sunucu tarafında atomik olarak yeniden
kontrol edilir. Geri alma mevcut izin ID'sine/kapsamına bağlıdır; GET
öncesi katalog kontrolü yapılır fakat silme isteğinde revision bir
yetki koşulu değildir. Başka sekmede değişiklik, eski oda/oturum, liste
sınırı veya katalog revision uyuşmazlığı görülürse yeni karar kapalıdır.
Silinmiş sunucu/araçların eski kayıtları bu katalogda gösterilmez; mevcut
ayrı izin yönetimi/API ile inceleyin. Tek tek kayıtlar, genel etkin
yetkinin tüm kurallarını bir arada hesaplayan bir izin simülasyonu değildir.

POST/DELETE yanıtı kaybolursa başarısız olduğu varsayılmaz ve otomatik
tekrar gönderilmez. **Kataloğu yenile** ile aynı kesin scope yeniden
okunur. Ancak gönderilmiş tam etki + bitiş zamanı ya da geri alınmış tam
izin ID'si kayıtla doğrulanırsa bu sayfadaki belirsizlik kilidi açılır.
Doğrulanamıyorsa yeni karar gönderilmez; işlemi rastgele yeniden yapmayın.
Bu ihtiyatlı kilit yalnız açık sayfanın belleğindedir, tarayıcı tamamen
yenilenirse kalıcı işlem geçmişi veya küresel idempotency garantisi vermez.
Uygulama her yeni karar öncesinde gerçek kayıtları yeniden inceler.

## Doğrulama

Yerel, izole Chromium ile gerçek derlenmiş HTTP ve sentetik MCP stdio
çocuğu:

```sh
PLAYWRIGHT_MODULE=/absolute/path/playwright-core/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/path/chromium \
UAP_RTC_LOOPBACK=1 \
node scripts/mcp-room-admin-browser-smoke.mjs
```

Test geçici bellek deposu ve çalışma dizini, uydurma yerel aktör/oturumlar,
sahte MCP child ve gerçek metadata list-changed olayı kullanır. Araç
çağrısı yapılmaz; fixture beklenmeyen çağrıda test işareti bırakır.
Gerçek AI hesabı, fiziksel cihaz, internet veya Windows test edilmez.
