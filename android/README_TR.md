# UAP Android · Mesajlaşma

Bu Android WebView kabuğu, `public/messages.html` arayüzünü ve mevcut tarayıcı peer SDK modüllerini yerel APK varlıklarından açar. Yeni bir AI/platform servisi eklemez. APK yalnız internet bağlantısı izni ister; hesap, SQLite, AI oturumu veya masaüstü workspace verisi sağlamaz. Arama, görüntü, ekran paylaşımı, dosya ekleme ve diğer masaüstü deneyleri desteklenmez. Paket dışı sayfa bağlantıları, uygulama içindeki açıklayıcı destek ekranına gider. Dokunmatik hedefler Android CSS katmanında en az 48 CSS px'dir; mesaj alanı için mevcut erişilebilir etiketi korunur.

Geri düğmesi önce açık Mesajlaşma HTML iletişim kutusunu kapatır, sonra yerel sayfa geçmişini izler ve en sonunda uygulamadan çıkar. Activity duraklatılıp sürdürülürken WebView lifecycle callback'leri çağrılır. Activity yok edilirken yükleme durdurulur, WebView boş sayfaya alınır ve yok edilir; açık odalar bellekte kalıcı değildir.

## Derleme

Gerekenler: JDK 17+, Android SDK Platform 35 ve Build Tools 35.0.0, Gradle 8.9, Node.js 22.13+ ve npm. SDK lisansları cihaz sahibince kabul edilmelidir.

```sh
npm ci
cd android
# SDK yolu için local.properties oluşturun (yerel dosya; ZIP'e eklenmez):
# sdk.dir=/path/to/Android/Sdk
./gradlew assembleDebug
```

APK: `android/app/build/outputs/apk/debug/app-debug.apk`.
Önceki yerel teslim debug APK SHA-256: `e4f9e388a30c3f3775746cdd646df1853df78a28b7ab01e2ffefa1d58789b007`. Bu Android UX/test kaynaklarıyla yapılan güncel yerel debug derlemesinin SHA-256 değeri: `9e9f2c3195542987286dd7b9cf1a35625580e13d48f79460af47e7c6c01d5ad5`.

## Kurulum ve imza

Bu teslimat `debug` varyantıdır ve Android Gradle Plugin'in yerel debug imza anahtarıyla imzalanır; kişisel release anahtarı eklenmemiştir. Telefonunda APK'yı açıp Android'in istediği uygulama kaynağına yükleme iznini verebilirsiniz. Release dağıtımı için kendi korunan release anahtarınız ve ayrıca imzalı release derlemesi gerekir. Bu derlemede fiziksel telefon testi yapılmadı.

## Sinyal servisi sınırı

Adres alanı `https://uap-signaling-pilot.cabirbas2323.workers.dev` değerini yalnızca düzenlenebilir öneri olarak doldurur. Çalıştığı, güvendiğiniz bir hedef olduğu veya Android WebView origin'ine (`https://appassets.androidplatform.net`) izin verdiği doğrulanmadı. Uygulama bu adresi otomatik güvenilir saymaz; kullanıcı adresi ayrı doğrulayıp açıkça kaydedebilir.

Mevcut Worker uygulaması tek ve tam eşleşen `Origin` ayarını kabul ediyor. WebView yerel asset origin'i Windows loopback origin'inden farklıdır. Sayfa CSP'si yalnız HTTPS bağlantılarını açar; WebView'in normal fetch/CORS denetimi seçilmiş HTTPS sinyal adresini işler. Canlı Worker'a istek gönderilmedi; CORS/preflight uyumu ve gerçek WebRTC bağlantısı doğrulanmadı. Gerekli Worker origin ayarı bu iş kapsamında değiştirilmedi. İlk deneme varsayılan olarak yalnız yerel ağ yolunu seçer. Bağlantı kurulamazsa bunu masaüstü odası veya AI servisi varmış gibi göstermeyin.

## Doğrulama durumu

Yerelde `assembleDebug` ve `assembleDebugAndroidTest` başarılıdır; gerçek emulator bulunmadığı için UI testi burada çalıştırılamadı. PR workflow'u Android API 35 emulator'da ilk açılış, 48px dokunmatik hedef, ilk katılım, geri düğmesi, pause/resume ve sentetik ilk ekran görüntüsü testlerini çalıştıracak şekilde ayarlanmıştır. Workflow sonucu henüz gözlenmedi. APK ile SHA-256 emülatör başarısız olsa da Actions artifact'ine yüklenir; emulator screenshot yalnız test tamamlanırsa eklenir. Artifact 30 gün tutulur; bu yayın veya dağıtım değildir. Gerçek telefon ve Windows-host/Android-guest mesajlaşma/oda kapanma testleri yapılmadı.
