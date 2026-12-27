# İki odalı Chromium TLS TURN doğrulaması

Gerçek Chromium’da dört ayrı tarayıcı bağlamı, birer sahip ve konuktan oluşan iki eşzamanlı oda kurar. Fixture iki oda arasında mesajların karışmadığını, kullanılmış davetin ve başka odayla eşleştirilen yetkinin reddedildiğini sınar. İlk sahip ayrıldığında ilk konuk kapanır. İkinci oda mesaj almaya devam eder.

Node 22.13.0 ile bellek içi sinyalleşme ve Node 24.24.0 ile yerel workerd/SQLite Durable Object sinyalleşmesi ayrı ayrı geçti. ICE adayları yalnız relay türündedir. Sinyalleşme akışında mesaj metni ve özel davet verisi aranır ve bulunursa test başarısız olur. Workerd günlüğündeki 403 kayıtları beklenen retlerdir.

Derlenmiş UAP için `UAP_RTC_ROOT`, yerel Playwright için `PLAYWRIGHT_MODULE` ve Chromium için `CHROMIUM_EXECUTABLE_PATH` mutlak yollarını ayarlayıp `bash run.sh` çalıştırın. Linux, coturn, OpenSSL ve NSS certutil gerekir. Yerel workerd turunda ayrıca `UAP_LOCAL_WORKER=1` ve `MINIFLARE_MODULE` verin. Fixture geçici sertifika ve kimlik bilgisi üretir. Cloud testinde yalnız yalıtılmış localhost fixture’ı için Chromium sandbox’ı kapatıldı; betik varsayılanında kullanılır.

Bu ek tek makinede iki odayı kapsar. Fiziksel cihazlar ve dış ağ dağıtımı açıktır. Ürün kaynak paketi değişmedi.
