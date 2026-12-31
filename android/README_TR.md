# UAP Android · Mesajlaşma

Bu Android WebView kabuğu, `public/messages.html` arayüzünü ve mevcut tarayıcı peer SDK modüllerini yerel APK varlıklarından açar. Yeni bir AI/platform servisi eklemez. APK yalnız internet bağlantısı izni ister; hesap, SQLite, AI oturumu veya masaüstü workspace verisi sağlamaz. Arama, görüntü, ekran paylaşımı, dosya ekleme ve diğer masaüstü deneyleri desteklenmez. Paket dışı sayfa bağlantıları, uygulama içindeki açıklayıcı destek ekranına gider.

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
İlk yerel teslim debug APK SHA-256: `e4f9e388a30c3f3775746cdd646df1853df78a28b7ab01e2ffefa1d58789b007`.

## Kurulum ve imza

Bu teslimat `debug` varyantıdır ve Android Gradle Plugin'in yerel debug imza anahtarıyla imzalanır; kişisel release anahtarı eklenmemiştir. Telefonunda APK'yı açıp Android'in istediği uygulama kaynağına yükleme iznini verebilirsiniz. Release dağıtımı için kendi korunan release anahtarınız ve ayrıca imzalı release derlemesi gerekir. Bu derlemede fiziksel telefon testi yapılmadı.

## Sinyal servisi sınırı

Adres alanı `https://uap-signaling-pilot.cabirbas2323.workers.dev` değerini yalnızca düzenlenebilir öneri olarak doldurur. Çalıştığı, güvendiğiniz bir hedef olduğu veya Android WebView origin'ine (`https://appassets.androidplatform.net`) izin verdiği doğrulanmadı. Uygulama bu adresi otomatik güvenilir saymaz; kullanıcı adresi ayrı doğrulayıp açıkça kaydedebilir.

Mevcut Worker uygulaması tek ve tam eşleşen `Origin` ayarını kabul ediyor. WebView yerel asset origin'i Windows loopback origin'inden farklıdır. Canlı Worker'a istekte bulunulmadı; CORS/preflight uyumu ve gerçek WebRTC bağlantısı doğrulanamadı. Gerekli Worker origin ayarı bu iş kapsamında değiştirilmedi. İlk deneme varsayılan olarak yalnız yerel ağ yolunu seçer. Bağlantı kurulamıyorsa bunu masaüstü odası veya AI servisi varmış gibi göstermeyin.

## Doğrulama durumu

Debug APK gerçek Android SDK/Gradle ile üretildi; `apksigner verify` başarılı. `npm test` sonucu: 905 geçti, 0 başarısız, 0 atlandı. Android emulator/AVD ve `adb` kullanılır cihaz mevcut olmadığından uygulamayı yükleme/açma, gerçek ekran görüntüsü, Windows-host/Android-guest sentetik iki yönlü mesaj ve oda sahibi kapatınca guest kapanma kabul testleri çalıştırılamadı. Android kaynak PR'ı için Actions, APK ve SHA-256'yı 30 gün tutulan derleme artefaktı olarak yükler; bu bir yayınlama veya dağıtım adımı değildir.
