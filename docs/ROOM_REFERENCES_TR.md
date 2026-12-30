# Oda referans bağlantıları

Odadaki kullanıcılar açıkça eklenmiş başlık ve HTTPS referans adresini
görebilir/kopyalayabilir. Bu yalnız metadata; doküman içeriği, hesap,
dosya, eklenti, erişim yetkisi veya dış hizmet entegrasyonu değildir.
**Başlık ve URL'yi odanın yetkili üyeleri görür. Gizli bilgi, token,
parola, özel dosya veya özel adres yazmayın.**

- Yalnız oda sahibi (güncel owner rolü ve workspace owner/editor)
  ekleyip kaldırabilir. Güncel oda VE workspace üyeleri listeleyebilir.
- 32/oda, toplam 256 kayıt. Aynı canonical URL ve aynı başlık aynen
  döner, başka başlıkla aynı URL conflict olur. Silinmiş/diğer oda
  kimliği yokmuş gibi ele alınır.
- URL yalnız public-intended HTTPS DNS sözdizimi. IP literal, numeric
  alias, localhost/private/reserved suffix, bilinen yerel wildcard
  DNS domainleri, port, username/password, query, fragment, percent
  escape, ters slash ve dot traversal reddedilir. Host küçük harf,
  case-sensitive path korunur; root slash canonical. Başlık 1–120
  karakter ve ≤480 UTF-8 byte, control/bidi/surrogate yok.
- DNS sorgusu, inisiyatifli navigation, URL fetch/preview veya içerik
  doğrulaması yapılmaz. Alan adının gerçekten public IP'ye çözülmesi,
  bağlantının ulaşılabilirliği veya içeriği **doğrulanmaz**.
- Yerel runtime Bearer token ve kendi fingerprint'i açıkça reddedilir;
  başka her türlü secret'ı otomatik tespit etme garantisi yoktur.
  URL path'i ve başlıkta da gizli bilgi bulunmamalı.
- Başlık/URL yalnız yerel SQLite DB'ye kaydedilir ve mevcut DB yedeğinde
  bulunur. Yedek erişimini kullanıcı korumalı. Yeni P2P paylaşım,
  sunucuya sonuç yükleme veya otomatik agent görevi yoktur.

## Arayüz

Seçilen odanın **Kaynaklar** sekmesinden veya üç nokta menüsünden **Kaynak bağlantıları** bölümünü açın. Repo/fork ve yerel dosya önizleme aynı kaynak merkezinde ayrı işlemlerdir. Oda sahibi başlık ve adresi girip önce inceleme, ardından paylaşım onayı verir. Liste tekrar okunduktan sonra kayıt doğrulanır. Üyeler yalnızca görünen metni seçebilir veya açıkça **Adresi kopyala** düğmesine basabilir; pano desteği yoksa elle kopyalama kullanılır. Herhangi bir dış sekme açılmaz. Kaldırma yalnız yerel kayıt için ayrı onay gerektirir.

## Local SDK

```ts
const links = await client.listRoomReferences(roomId);
const result = await client.addRoomReference(roomId, {
  title: "Dokümantasyon",
  url: "https://docs.example.com/Guide",
});
if (result.status === "verified") {
  console.log(result.link.url);
}
const removal = await client.removeRoomReference(roomId, selectedId);
```

Receipt `verified`, yalnız anlık yerel catalog readback'ini ifade eder;
link üzerindeki `verified:false` her zaman dış adresin doğrulanmadığını
gösterir. Sonuç `unknown` ise mutation committed olabilir; tekrar
POST/DELETE gönderilmez, yeni açık işlem öncesi liste yenilenir.
SDK, authenticated actor'ı okur ve her route için aynı
`x-uap-expected-actor` precondition gönderir; okuma sonrası actor yeniden
kontrol edilir.

## Local HTTP

- GET `/api/rooms/:roomId/references` → `{links:[...]}`
- POST aynı path, exact `{title,url}` → `{link,created}`; 201/200.
- DELETE aynı path + `/:linkId` → `{removed,linkId}`; 200.

Her link `{linkId,roomId,title,url,createdAt,verified:false}`.
Authenticated identity ile eşleşen **tek** expected actor header zorunlu;
missing/duplicate/mismatch 403. Query parametresi yok, strict bounded JSON
ve duplicate member reddi. Yetki değişiminde store erişimi reddedilir.
SQLite v8 migration additive, v1–v7 canonical yedekler kendi sürümünde
kalır; runtime açılışı atomik yükseltir. Startup, snapshot ve restore
bounded UTF-8, domain, duplicate/limit ve FK doğrulaması yapar.
