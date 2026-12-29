# Seçili AI oturumlarını kalıcı durdurma

Oda Yönetimi'nde **Seçili AI'ları durdur** düğmesi, yalnız seçili alt
odadaki güncel yetkili oturumları bir dialog içinde gösterir. Oda sahibi
o odadaki diğer üyelerin AI'larını da durdurabilir; diğer üyeler yalnız
kendi oturumlarını seçebilir. Başkasının etiketini, hesap kimliğini veya
ham oturum UUID'sini dialog göstermez; sağlayıcı türü, durum ve genel sıra
numarası görünür. Kendi etiketleri yalnız güncel oturum özetiyle doğrulanır.

Hiçbir kutu kendiliğinden seçilmez; tümünü seç düğmesi yoktur. En fazla
50 ayrı oturum işaretlenebilir. Seçilenleri kalıcı durdurmak için ayrı
onay kutusu gerekir; seçim değişirse onay temizlenir. Daha önce durdurulan
oturum da seçilebilir, varsa yeniden sürdürme iznini kaldırmak içindir;
bu satır mevcut bir sürdürme izninin varlığını iddia etmez. Etkin iş
kesilebilir. Bu işlem yeni AI başlatmaz ve otomatik sürdürme yapmaz.

Yerel kimlik ve güncel oda üyeliği/rolü, asgari oturum özeti ile birlikte
dialog açılırken, gönderim öncesinde ve sonucu okumadan önce/sonra tekrar
kontrol edilir. Seçili kayıt, durum veya yetki değişirse POST gönderilmez.
Seçim, oda/kimlik değişikliğiyle kapanır; eski kapsamın sonucu gösterilmez.
POST yalnız bir kez, tam seçili kimlikler ve izin/onay alanlarıyla gönderilir.

Sunucunun `stopped` / `already_stopped` bildirimi, güncel özette aynı
oturumun durdurulduğu okunabilirse ayrı ayrı doğrulanmış gösterilir.
`denied` ve `unverified`, bozuk/kayıp yanıt veya doğrulanamayan güncel
durum başarı sayılmaz. Bir isteğin kaybolması işlemin gerçekleştirilmediği
anlamına gelmez. Form yeniden göndermez; sonraki açık denemeden önce
kapatıp **Yenile** ile durum/yetki kontrol edilmelidir. Tam doğrulanmış
sonuç kapanırken yerel oda listesi okunarak güncellenir; yazma yapılmaz.

## Doğrulama kapsamı
`scripts/dashboard-bulk-stop-ui-smoke.mjs` gerçek Chromium ve derlenmiş
UAP dashboard'u kullanır. Geçici sentetik local store, gerçek oda/kimlik
ve session-summary HTTP uçlarıyla çalışır; yalnız bulk stop POST
yanıtı/etkisi fixture ile modellenmiştir. Gerçek bulk-stop backend'i ve
provider sürecinin kalıcı durması bu testin kapsamı dışındadır; ayrı
backend entegrasyonu gerekir. Gerçek kullanıcı hesabı, anahtar, uzak ağ,
AI süreci, push veya deploy kullanılmaz.
