# Yerel oda repo/fork kataloğu: SDK

Bu özellik kullanıcının bilinçli biçimde paylaştığı **repo veya fork URL
metadata kaydıdır**. GitHub'a giriş yapmaz, URL'ye bağlanmaz, depoyu
klonlamaz, dosyalara ulaşmaz, repo izinleri vermez. Repo gerçekten var
mı, kişisel mi, erişilebilir mi veya başka bir deponun fork'u mu diye
kontrol etmez. Her bağlantı kaydının `verified` alanı daima `false`'tır.
Yalnızca odadaki yetkili üyelerin okuyabileceği paylaşılmış metadata'dır;
gizli repo adlarını paylaşmadan önce düşünün.

Mevcut `LocalRoomClient` Node HTTP istemcisi; kullanıcı tarafından
açıkça seçilmiş güvenilir sayısal loopback UAP sunucusuna bağlanır. Kimlik
ve oda üyeliği sunucu tarafından her istekte doğrulanır. Oda üyesi
okuyabilir; yalnızca güncel workspace owner/editor yetkisine de sahip
oda sahibinin ekleme/kaldırma izni vardır. SDK izin üretmez veya yükseltmez.
Tarayıcı kataloğu göstermeden önce ve her salt-okunur katalog yanıtından sonra
workspace ve oda üyeliğini yeniden okur. Yanıtta rol değişmişse veya güncel
yetki doğrulanamazsa bekleyen katalog temizlenir ve bu iletişim kutusunda
değişiklik yapılamaz. Sunucu yine her mutasyon isteğinde kendi yetki kontrolünü
yapar.
[Yerel Bearer kimliği](LOCAL_BEARER_IDENTITY_TR.md) kurallarını uygulayın.
Token gerçek AI modeline, URL'ye, Git'e, log'a veya paylaşılan config'e
gönderilmemelidir.

```ts
import { LocalRoomClient } from 'universal-ai-platform/sdk';

// Güvenilen local host tarafından verilen açık yapılandırma.
// Bu metindeki değerler yer tutucudur, gerçek token değildir.
const client = new LocalRoomClient({
  baseUrl: localUapUrl,
  auth: { mode: 'bearer', token: localUapBearer },
});
const links = await client.listRoomRepositories(selectedRoomId);

// Bu iki işlem ayrı, açık kullanıcı/host yetkilendirmesi gerektirir.
const added = await client.addRoomRepository(selectedRoomId, {
  url: 'https://github.com/example-owner/example-repo',
  kind: 'fork',
});
if (added.status === 'verified') {
  // Yalnızca yerel metadata okuması doğrulandı.
  // added.created=false: aynı URL ve kind zaten kayıtlıydı.
  // added.link.verified daima false.
  const linkId = added.link.linkId;
  // Kaldırmayı ancak kullanıcı açıkça istiyorsa:
  // const removed = await client.removeRoomRepository(selectedRoomId, linkId);
} else {
  // Sonuç bilinmiyor: otomatik yeniden ekleme/kaldırma yok.
  // Kullanıcı tekrar karar vermeden önce yeni salt-okunur liste inceleyebilir.
}
```

`LocalRoomClient` yöntemleri:

| Yöntem | Sonuç |
|---|---|
| `listRoomRepositories(roomId)` | En fazla 32 adet `RoomRepositoryLink` |
| `addRoomRepository(roomId,{url,kind})` | `LocalRoomRepositoryAddReceipt` |
| `removeRoomRepository(roomId,linkId)` | `LocalRoomRepositoryRemoveReceipt` |

URL yalnızca tam `https://github.com/owner/repo` biçimindedir. Owner ve
repo kanonik küçük harfe normalize edilir; kullanıcı/parola, token query,
fragment, ekstra yol, `.git`, yüzde kodlama ve boşluk kabul edilmez.
`kind` sadece `repo` veya `fork` olabilir. ID, tarih ve tüm cevap alanları
sınırlandırılır; bilinmeyen alan, yinelenen link/URL/JSON anahtarı ve
farklı oda kaydı varsa sonuç reddedilir. SDK kendi Bearer token'ının
harf-normalize edilmiş biçimini ve özetini de repo girdisi/yanıtında
reddeder; başka keyfi repo adının hassas bilgi olup olmadığını bilemez.
Bu kontroller yetki veya GitHub doğrulaması değildir.

Ekleme tek POST, kaldırma tek DELETE ile yapılır. Eklemede `created:true`
için 201, `created:false` için 200; kaldırmada 200 ve aynı linkId
zorunludur. Başarılı görünen cevapla yetinilmez: SDK ayrı bir GET yapıp
eklemede aynı altı alanın bulunduğunu, kaldırmada aynı ID'nin listede
olmadığını kontrol eder.

- `status:"verified"`: Bu andaki yerel katalog sonucu receipt ile
  uyuşmuştur. `created:false` / `removed:false` açık no-op'tur.
  GitHub doğrulaması veya daha sonra değişmeyecek bir durum garantisi yoktur.
- `status:"unknown"`: Timeout, bağlantı kaybı, yönlendirme, bozuk veya
  fazla alanlı cevap, sunucu hatası, okunamayan veya çelişkili readback
  nedeniyle sonuç kanıtlanamamıştır. Eklemede `link:null,created:null`,
  kaldırmada `removed:null`. İşlem sunucuda gerçekleşmiş olabilir;
  otomatik retry veya yeniden oluşturma yapılmaz. Önce yeni bir salt-okunur
  katalog okuması ve kullanıcının açık kararı gerekir.
- Geçersiz yerel girdi ve belirgin API reddi
  (400,401,403,404,409,429) sabit mesajlı `LocalRoomClientError`
  olarak yükseltilir. Sunucu hata metni/creds aktarılmaz.

Bu iki işlem ve GET readback ayrı API istekleridir; atomik transaction
çaprazı kilit, sürekli izin, gelecekteki değişikliğe karşı garanti,
GitHub doğrulaması veya üretim kimliği değildir. Yerel sunucunun adresine
ve sürecine güvenilmesi gerekir. Yanlış loopback servisine Bearer
gönderilmemelidir.

## Test

```sh
npm run check
npm run build
node --import tsx --test --test-concurrency=1 src/tests/local-room-repository-client.test.ts
```

Sentetik yerel Bearer aktörleri ve gerçek UAP HTTP sunucusu kullanılarak
owner/editor/viewer/outsider, başka oda, yetki kaldırma, tekrar ekleme ve
eski ID silme sınırları; ayrı saldırgan loopback fixture'da status,
bozuk JSON/duplicate, özel alan, token/özet, büyük cevap, timeout ve
mutasyon sonrası cevabın kaybolması sınanır. Gerçek repo, token, GitHub
ağı, Cloudflare, Windows veya üçüncü taraf hesap erişimi kullanılmaz.
