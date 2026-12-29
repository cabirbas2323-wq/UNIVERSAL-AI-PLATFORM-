# Deneysel v4 dosya alıcı birleştirme (yalnız yerel modül)

Bu **kullanılabilir bir dosya paylaşımı özelliği değildir**. Bu ayrı modül
şu an mesajlaşma ekranına, WebRTC'ye, sinyalleşmeye veya mevcut v1/v2/v3
metin protokollerine bağlı değildir. Kullanıcının bilgisayarından dosya
okumaz, seçmez, yazmaz, açmaz, önizlemez, indirmez veya sunucuya yüklemez.
Mevcut ağ/mesajlaşma davranışını değiştirmez.

Gelecekteki güvenilir çağıran, tek bir doğrulanmış şifreli cihaz çifti ve
tamamlanmış v4 yetenek görüşmesi bağlamında yalnız bir alıcı örneği
oluşturmalıdır. Her dosyanın gerçek yerel kullanıcısının açık onayı
ayrıca gereklidir. Başka transfer, cihaz, kullanıcı veya oda ile aynı
örneğin tekrar kullanımı desteklenmez. Alıcı kendi başına eş/oda kimliğini
veya kullanıcı onayının kaynağını doğrulayamaz; bunlar bağlanmamış üst
katmanın sorumluluğudur.

- `accept(offer, true)`: var olan kapalı paket doğrulaması, kanonik
  16 baytlık transfer kimliği ve 1 MiB / en çok 88 parça sınırı geçmeden
  aktarım tamponu ayırmaz. `false` kalıcı ret; eksik ya da örtük onay yok.
- `receive(chunk)`: sadece beklenen sıra, kimlik, kanonik base64url ve
  tam uzunluk kabul edilir. Tek tampon; eksik, fazla, yinelenen, yanlış,
  sırası bozulmuş veya geçersiz paket bütün alımı bozar, tamponu temizler.
  Henüz hiçbir dosya içeriği dışarı verilmez.
- `finish(transferId)`: tüm parçalar tamamlandığında gerçek Web Crypto
  SHA-256 kullanır. Başka bir API veya taklit digest kullanmaz. Özet
  eşleşmezse sonuç yok; eşleşme yalnız gönderenin bildirdiği özeti
  doğrular, dosyanın güvenli veya zararsız olduğunu kanıtlamaz.
- `take(transferId)`: yalnız tamamlanmış ve doğrulanmış işlemde bir kez
  bayt dizisinin sahipliğini güvenilir çağırana devreder. Disk yazma,
  önizleme, otomatik açma, download, protokol mesajı veya bildirim yapmaz.
  Devredilen kopyanın sonradan silinmesi alıcının yetkisinde değildir.
- `abort()`, `revoke()`, `close()`: tamponu mümkün olduğu kadar sıfırlar,
  bilgileri bırakır, asenkron digest sonucu daha sonra gelse bile
  tekrar doğrulanmış duruma geçmeye izin vermez. JavaScript engine,
  geçici dizeler veya kripto iç kopyalarının adli silinmesi garanti
  edilemez.

Bir örnekte en çok 1 MiB dosya tamponu ve geçici 12.000 baytlık çözümleme
vardır. Gelecekteki entegrasyon aynı anda alıcı sayısını, ağ paketi
boyutunu ve bekleme süresini sınırlandırmalı; izin iptali, oturum kapanması,
hata ve zaman aşımında açıkça kapatmalıdır. Bu modül zamanlayıcı veya
küresel transfer tablosu oluşturmaz. İstemci hiçbir zaman dosya adı/MIME
bilgisini güvenilir dosya yolu, tür veya icra yetkisi olarak kullanmamalıdır.

```sh
node --import tsx --test src/tests/experimental-file-receiver-v4.test.ts
```

Gerçek SHA-256 testleri yalnız üretilmiş küçük ve 1 MiB ikili sentetik
dizilerle, hiçbir kişisel dosya ve ağ bağlantısı olmadan çalışır.
Node/Linux testi gerçek cihazlar arası aktarımı, tarayıcı entegrasyonunu,
Windows davranışını veya uçtan uca dosya paylaşımı tamamlandığını göstermez.
