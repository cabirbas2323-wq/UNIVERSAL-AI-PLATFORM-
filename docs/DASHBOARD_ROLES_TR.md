# Yerel gösterge panelinde yetki kapsamı

- Çalışma alanı ve oda listeleri yalnız çağıran kişinin `selfRole` değerini
  döndürür (sahip, düzenleyici, görüntüleyici). Diğer üyelerin rolleri ya da
  hesap bilgileri eklenmez. Bu listeler önbelleğe alınmamalıdır.
- Alan ve oda rolleri bağımsızdır. Görüntüleyici katalog önerilerini okuyabilir
  ancak ilgili kapsamdaki oluşturma, ajan başlatma, mesaj gönderme ve izin
  işlemleri kullanılamaz. Bir alan düzenleyicisinin oda üzerinde otomatik
  düzenleme yetkisi yoktur.
- “Alan ve oda yetkilerini yenile” seçili kapsamı mümkünse koruyarak sunucudan
  yeni rol bilgisini okur, önceki özel panelleri temizler. Yetki bilgisi son
  okunan anı temsil eder; canlı izin garantisi değildir. Sunucu her istekte
  kendi yetki kontrolünü yapar; değişiklikten sonra eski buton görünse bile
  yetkisiz işlem reddedilir.
- Yerel kimliği kesmek seçili çalışma alanını, odayı ve sonuçları temizler;
  başka bir hesabın bilgisayarına veya özel sonuçlarına erişim sağlamaz.

## Gerçek tarayıcı testi

Linux üzerinde yerel, ayrı, sandbox etkin Chromium ve Playwright kullanarak
derlenmiş API'yi geçici RAM deposu ile test edin. Gerçek AI sağlayıcısı
başlatılmaz; tarayıcı dış isteklere kapalıdır.

```sh
npm run build
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/absolute/path/to/chromium \
node scripts/dashboard-browser-smoke.mjs
```

320 piksel genişlikte yatay taşma, klavye atlama bağlantısı, yerel etiketler,
gerçek API ile alan/oda oluşturma, iki bağımsız rol, rol düşürülmesi ve kimlik
temizliği sınanır. Bu tam WCAG denetimi değildir; gerçek ekran okuyucu,
Windows ve üretim kimlik doğrulaması ayrıca doğrulanmalıdır.
