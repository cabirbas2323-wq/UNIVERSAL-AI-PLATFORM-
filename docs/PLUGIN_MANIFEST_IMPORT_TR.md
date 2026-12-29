# Açıkça seçilen yerel eklenti manifesti

Host, kullanıcının açıkça seçtiği **UAP metadata manifestini** önce okuyup
inceleyebilir, sonra ayrı bir kayıt işlemiyle eklenti bildirim kataloğuna
ekleyebilir. Bu bir eklenti kurucusu, tarayıcı, URL yükleyici, klasör
tarayıcısı veya otomatik keşif çalıştırıcısı değildir. Paket yöneticisi,
IDE, MCP veya başka üreticinin ham manifesti doğrudan kabul edilmez;
güvenilen host kendi opak alias'larını ve bildirilmiş yeteneklerini
UAP biçiminde açıkça hazırlar.

## Şema v1

```json
{
  "format": "uap-plugin-descriptor",
  "schemaVersion": 1,
  "descriptor": {
    "pluginId": "video-editor",
    "tools": [
      {"toolId": "preview", "capabilities": ["media.read", "video.preview"]},
      {"toolId": "render", "capabilities": ["video.render"]}
    ],
    "resources": ["media-files"]
  }
}
```

Yalnız 1–196608 bayt, geçerli UTF-8 JSON (BOM yok), tam ve benzersiz
alanlar kabul edilir; kaçışla yazılan aynı JSON anahtarı dahi reddedilir.
Mevcut katalogdaki alias, araç, yetenek ve kaynak sınırları korunur.
Yollar, komutlar, ham şemalar, kimlik bilgileri, hesaplar ve ek alanlar
kabul edilmez. Alias biçimi tek başına gizli bilgi olmadığını kanıtlamaz:
host bunları kullanıcıya gösterip gözden geçirir. Dosya adı, konumu ve ham
JSON döndürülmez; yanlış girdide sabit hata mesajı vardır.

```ts
import {createPluginDescriptorRegistry, parsePluginDescriptorManifest} from "universal-ai-platform/sdk";
const host = createPluginDescriptorRegistry();
// selectedBytes: host'un açıkça seçilen dosyadan okuduğu Uint8Array veya Buffer.
// UAP bu dosyayı açmaz ve hiçbir yolu, URL'yi veya eklenti kodunu yüklemez.
const review = parsePluginDescriptorManifest(selectedBytes);
const revision = host.reader.catalog().catalogRevision;
// Güvenilen yerel host burada bildirimleri gösterir; açık kayıt kararı gerekir.
const receipt = host.registerManifest(selectedBytes, {
  expectedCatalogRevision: revision,
  expectedManifestSha256: review.manifestSha256,
});
const recommendations = host.reader.recommend({expectedCatalogRevision: receipt.catalogRevision});
```

İnceleme sonucu ve kayıt makbuzu derin dondurulmuştur. SHA256, tam
incelenen UTF-8 baytların hash'idir; aynı JSON anlamına gelen farklı boşluk
bile yeni inceleme ister. Hash imza, üretici kimliği, gerçek eklenti varlığı
veya çalışabilirlik kanıtı değildir. Baytlar kopyalanır; sonradan değiştirmek
eski makbuzu veya katalog kaydını değiştirmez. Paylaşımlı bellek/proxy/
alt sınıf gibi girdiler kabul edilmez.

Kayıt yalnız hem hash hem de beklenen katalog revizyonu güncelse yapılır;
aynı pluginId tekrar kaydedilmez. Kapasite, hatalı veri veya eski inceleme
halinde katalogda kısmi değişiklik olmaz. Mevcut `register()`, `unregister()`,
`reader.catalog()`, `reader.recommend()` sözleşmeleri aynıdır; makbuz
host'un yerel inceleme kaydıdır, katalogda yeni bir güven/onay durumu
olarak saklanmaz. Katalog süreç içidir; yeniden başlatma kalıcı import
garantisi vermez.

`verified:false` ve tüm yan etki alanları `false` kalır. Gerçek eklenti
işlevi, kaynak erişimi ve izinleri ayrıca doğrulanıp yetkilendirilmelidir.
Oda/ajan/araç ataması veya izin verme otomatik değildir; kullanıcının bağlı
AI'sı ayrı yetkili işlemlerle karar verir.
