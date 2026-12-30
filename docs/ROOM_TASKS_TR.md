# Yerel oda görev listesi (insan tarafından yönetilen)

Oda görev listesi, mevcut oda üyelerinin açıkça eklediği kısa kontrol listesi
öğeleridir. AI oturumu, sağlayıcı kurulumu, ajan iletişim izni, MCP veya
Cloudflare gerektirmez. Görev oluşturma/işaretleme **bir AI çalıştırmaz**,
bir başka ajana görev aktarmaz, izin vermez veya başka bir cihaza veri
iletmez. Var olan AI görev aktarım sistemi ayrıdır; platform kendiliğinden
hedef veya plan üretmez.

Görev başlığı, odaya erişebilen üyelerin görebildiği paylaşılan yerel
metadattır; gizli hesap, anahtar, kişisel veri veya hassas dosya içeriği
eklemeyin. Bellek modunda süreç kapanınca kaybolur. SQLite modunda yerel
veritabanına yazılır; yerel yedek de bu başlıkları içerebilir.

## Arayüzde kullanma

1. Yerel bağlantıyı kurun, **Odalar** bölümünden kendi alt odanızı açın.
2. **Görevler ve plan** veya **Oda görevlerini aç** seçeneğine tıklayın.
   Henüz hiç AI oturumu bulunmasa da liste açılır.
3. Kısa bir görev adı girip **Görev oluştur** düğmesine basın.
   Listede doğrulandıktan sonra görev görünür. **Tamamla**, **Yeniden aç**
   veya **Düzenle** ayrı açık işlemlerdir. Görüntüleyici yalnızca okur.
   Görev adı araması, açık/tamamlandı filtresi ve 12'li sayfalama yalnız
   bu odanın son doğrulanmış listesinde çalışır, yeni ağ isteği göndermez.
4. Bir yazma yanıtı kaybolur veya eski revizyon kullanılırsa önce
   **Listeyi yenile** ile kayıtları kontrol edin. Yeni bağımsız işlemi
   ayrıca onaylamadıkça eski istek tekrarlanmaz. Bu geçici
   belirsizlik engeli sayfa ve bağlı kimlik kapsamındadır.
5. **Ajan görev aktarımı** paneli ayrı kalır, uygun iki AI oturumu ve
   iletişim izinleri gerektirir. Manuel liste bu izni kendiliğinden vermez.

## Yerel HTTP sözleşmesi

Bütün yollar yalnız seçili yerel oda içindir. Var olan yerel kimlik
denetimi ve oda/çalışma alanı üyeliği uygulanır. Test geliştirme kimliği
production hesabı değildir. Oda ve çalışma alanında erişimi olan
sahip/düzenleyici/görüntüleyici okuyabilir. Yazmak için **her iki kapsamda**
sahip veya düzenleyici rolü gerekir; başka odanın görev kimliği yok gibi
davranır. Query parametresi kabul edilmez.

- `GET /api/rooms/:roomId/tasks` → HTTP 200, `{roomId,tasks:[...]}`
- `POST /api/rooms/:roomId/tasks` → HTTP 201, `{task:...}`, yalnız `{title}`
- `PATCH /api/rooms/:roomId/tasks/:taskId` → HTTP 200, `{task:...}`, yalnız
  `{expectedRevision,title?,completed?}` (en az bir değişiklik alanı)

Her görev nesnesi tam olarak şu alanları içerir:

```json
{
  "taskId": "9f5c3f74-a087-4e20-b2fc-b0db37f6a606",
  "roomId": "room_example",
  "title": "Yerel checklist öğesi",
  "completed": false,
  "revision": 1,
  "createdAt": "2026-12-30T09:00:00.000Z",
  "updatedAt": "2026-12-30T09:00:00.000Z"
}
```

Alanlar kullanıcı kimliği, oturum kimliği veya uzak oda adresi kabul
etmez. Görev kimliği sunucunun oluşturduğu UUIDv4'tür. Başlık en çok 200
UTF-16 karakter birimi, boş olmayan tek satır; kontrol, hatalı Unicode ve
yön değiştirme işaretleri kabul edilmez. Sonda/başta boşluklar kırpılır.
Her odada 100, yerel depoda toplam 5000 görev sınırı vardır; dolunca 429.
Bu sürümde tamamlanmış görevler yeniden açılabilir, silme/arşivleme yoktur.
Kayıtlar oluşturma zamanı ve kimlik sırasına göre listelenir.

Güncelleme için okunan son pozitif tam sayı `expectedRevision` gönderilir.
Kayıt değişmişse 409 ve hiçbir yazma yapılmaz. Aynı değerleri gönderen
başarılı, güncel revizyonlu çağrı yazma yapmaz; gerçek değişiklik revizyonu
bir artırır. Gövde/şekil hatası 400, erişim hatası 403, kapsam dışı veya
olmayan görev 404'tür. SQLite yazma/readback doğrulanamazsa 503 ve işlem
yerel belleğe başarılı olarak yansıtılmaz. Kaybolan bir ağ yanıtında
istemci kayıt listesini yeniden okuyup sonucu doğrulamalı; otomatik yeniden
POST göndermemelidir. Silme endpoint'i yoktur; eski kayıt ve kimlikler
yerinde kalır.

## Kalıcılık

SQLite v6, `room_tasks` tablosu ve oda indeksi ekler. v1–v5 verileri
atomik göç ile korunur. Oda/çalışma alanı yapılandırması, AI oturumları,
handoff ledger ve diğer kayıtlar değiştirilmez. Başarılı hedefli SQLite
transaction ve kesin readback sonrasında bellek güncellenir; hata durumunda
başka bir odanın yetki tokenı ve mevcut görevleri korunur. Yedekleme/yeniden
açma, görev shape/ID/başlık/tarih/kapasite ve room foreign-key bağıntısını
doğrular; geçersiz kaydı yayımlamaz. Geri yükleme eski veritabanının üzerine
yazmaz. Ayrıntı: [SQLite yedek ve geri yükleme](SQLITE_SNAPSHOT_TR.md).

Bu liste bir iş akışı motoru veya otomatik AI görev planlayıcısı değildir;
tek bir başlık ve tamamlanma durumu sağlar; değişiklik geçmişi/aktör denetim
günlüğü, alt görev, takvim, uzak cihaz senkronizasyonu ya da production kimliği
bu aşamada kapsam dışıdır.
