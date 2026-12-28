# Host-yerel ortam adaptörü kayıt sözleşmesi

`AdapterRegistry` yalnızca host'un açıkça sağladığı bir adaptörü kayıt eder.
Kayıt bir ağ taraması, hedef keşfi, güvenilirlik doğrulaması, eylem veya yetki
verme işlemi değildir. `getAdapter()` host'un çalıştırılabilir özgün adaptör
nesnesini döndürür; her gözlemin kapsam ve yetki kontrolü yine host'a aittir.
Üçüncü taraf adaptör kodu güvenilir yerel süreç kodu olarak değerlendirilir;
registry bir JavaScript güvenlik sandbox'ı değildir.

## Bildirim doğrulama

- Adaptör kimliği ve yetenek adları boşluksuz, büyük/küçük harfe duyarlı
  ASCII kimliklerdir; en fazla 128 karakter. İlk karakter harf, rakam,
  alt çizgi, iki nokta veya kısa çizgi; kalan karakterlerde ayrıca nokta
  kullanılabilir. URL, yol ve kontrol karakterleri kabul edilmez.
- Görünen ad en fazla 160 karakterdir. Sürüm etiketi, harf veya rakamla
  başlayarak en fazla 80 karakterlik ASCII sürüm etiketi olabilir
  (ör. `1.2.3-beta+4`).
- Koordinat uzayları tanımlı enum değerlerinden oluşur. Yetenek listesi en
  çok 64 benzersiz kayıt içerir. Bilinmeyen uzay, yinelenen değer, boşluklu
  kimlik ve seyrek diziler reddedilir. Yetenek adları yalnızca bildirimdir;
  bir yetenek bildirimi onu çağırma izni sağlamaz.
- Metadata en çok 64 adet düz, veri niteliğindeki string alandır; her değer
  en çok 1024 karakterdir. İç içe nesneler, erişimci alanlar, simge anahtarlar,
  prototip değiştirebilecek anahtarlar ve kontrol karakterleri reddedilir.
  Statik ürün/lisans/entegrasyon bilgisi gibi host-yerel bildirimler içindir.

Metadata ve sağlık mesajı, güvenilir host içi tanılama sözleşmesinde
korunur. Mevcut, sadece platform sahibine açık yerel `GET /api/adapters`
rotası da bu ham tanılama kayıtlarını seri hale getirir; dışarıya paylaşılabilir
bir katalog olarak kullanılmamalıdır. Metadata, ad, sürüm ve mesajlara
parola, token, gerçek hedef URL'si, kişisel veri ya da gizli kaynak referansı
koymayın. Yapısal Context SDK'sının `discoverAdapters()` çağrısı ayrı ve dar
bir izin listesi uygular; ham metadata ve sağlık mesajı onun sonucunda yoktur.
Bu değişiklik raw owner HTTP rotasını veya izin modelini değiştirmez.

## Kayıt yaşam döngüsü

```ts
const initial = registry.register(adapter);
const current = registry.getRegistration(initial.descriptor.adapterId);
const catalog = registry.listRegistrations({ capability: "observe.vendor.structure" });
```

Kayıt ve descriptor iç alanları bağımsız, dondurulmuş snapshot nesneleridir.
Adaptörün kaynak descriptor'ını veya dizilerini sonradan değiştirmek
registry kaydını güncellemez. Dönen liste yeni bir henüz değiştirilebilir
dizidir; ancak içindeki snapshot'lar değiştirilemez. Sıralama canonical
ASCII kimliğine göre sabittir; filtreler tam eşleşmeyle çalışır; geçersiz filtreler reddedilir.

Aynı kimlik ya da aynı adaptör örneği ikinci kez kayıt edilemez.
Yeni capability/deskriptor bildirimi için host, eski kaydı açıkça kaldırıp
yeniden kaydetmelidir. Yeni kayıt `unknown` sağlık durumuyla başlar; eski
snapshot, sağlıklı/eski kayıt olarak değişmeden kalır.

`reportHealth()` bir host bildirimi alır, bir bağlantı kurmaz.
Bildirim yeni bir immutable snapshot üretir ve kayıtlı adaptörün descriptor
snapshot'ını değiştirmez. Geçersiz durum, tarih ve geriye giden zaman reddedilir.
Host aynı kimliği yeniden kullanıyorsa eski adaptöre ait bekleyen sağlık
üreticilerini kendisi durdurmalıdır; mevcut raw kimlik tabanlı HTTP rotasında
nesil token'ı bulunmaz. Registry'nin kayıt sırasında gözlem çağrısı yoktur.
