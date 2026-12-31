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

Bu APK `debug` varyantıdır; Android Gradle Plugin'in Android Debug sertifikasıyla imzalıdır ve kişisel release anahtarı içermez. Android 8.0/API 26 ve üzeri cihazlar manifest düzeyinde desteklenir. Kurmak için APK'yı telefona alın, Dosyalar/İndirilenler içinden açın ve Android isterse yalnızca kullandığınız dosya uygulamasına “bilinmeyen uygulama yükleme” izni verin. Kurulumdan sonra bu izni kapatabilirsiniz. Paket kimliği `com.cabirbas.uap.mobile.debug`, görünen adı `UAP Mesajlaşma`dır. Bu bir debug önizlemesidir; Play Store/release dağıtımı değildir. Fiziksel telefon kurulumu ve açılışı test edilmedi.

## Sinyal servisi sınırı

Adres alanı `https://uap-signaling-pilot.cabirbas2323.workers.dev` değerini yalnızca düzenlenebilir öneri olarak doldurur. Çalıştığı, güvendiğiniz bir hedef olduğu veya Android WebView origin'ine (`https://appassets.androidplatform.net`) izin verdiği doğrulanmadı. Uygulama bu adresi otomatik güvenilir saymaz; kullanıcı adresi ayrı doğrulayıp açıkça kaydedebilir.

Mevcut Worker uygulaması tek ve tam eşleşen `Origin` ayarını kabul ediyor. WebView yerel asset origin'i Windows loopback origin'inden farklıdır. Sayfa CSP'si yalnız HTTPS bağlantılarını açar; WebView'in normal fetch/CORS denetimi seçilmiş HTTPS sinyal adresini işler. Canlı Worker'a istek gönderilmedi; CORS/preflight uyumu ve gerçek WebRTC bağlantısı doğrulanmadı. Gerekli Worker origin ayarı bu iş kapsamında değiştirilmedi. İlk deneme varsayılan olarak yalnız yerel ağ yolunu seçer. Bağlantı kurulamazsa bunu masaüstü odası veya AI servisi varmış gibi göstermeyin.

## Doğrulama durumu

Yerelde `assembleDebug` ve `assembleDebugAndroidTest` derlemeleri başarılıdır. APK ZIP bütünlüğü, package/manifest, iki DEX dosyası, temel yerel UI/peer SDK assetleri ve v2 debug imzası doğrulandı. Güncel yerel debug APK SHA-256: `9e9f2c3195542987286dd7b9cf1a35625580e13d48f79460af47e7c6c01d5ad5`.

Genel PR CI `52963525703` dört işi geçti. API 35 Android workflow'unda APK derlemesi/checksum başarılıdır; hosted runner emülatörü boot timeout verdi. Başka bir API 35 koşusunda instrumentation “0 tests” sonrasında process crash oldu; AndroidRuntime stack'i elde edilemedi. Runner'da KVM/donanım hızlandırma yoktu; TCG ve GPU kapatma ile tekrar denemede de boot tamamlanmadı. Bu nedenle ilk açılış/touch/back/lifecycle instrumentation testleri başarılı sayılmaz ve ekran görüntüsü yoktur. API 34 için tek başına workflow dispatch yetkili bağlantıda yok; yeni commit tam API 35 workflow'unu da tekrar çalıştıracağından ayrı API 34 koşusu yapılmadı. Son APK + checksum Actions artifact `18330530822` içinde, 30 gün tutulur; artifact'in CI içindeki checksum dosyası ayrıca byte-byte karşılaştırılmadı. Artifact yayın/release değildir. Windows-host/Android-guest mesajlaşma/oda kapanma ve gerçek telefon testleri yapılmadı.
