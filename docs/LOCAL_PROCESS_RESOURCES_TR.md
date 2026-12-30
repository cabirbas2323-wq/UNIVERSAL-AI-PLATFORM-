# UAP'ın kendi yerel sunucu sürecinin kaynakları

Ayarlar → Durum ve denetim → **UAP kaynak ölçümünü oku** düğmesi, yalnız
doğrulanmış yerel Bearer platform sahibine açıktır. Tek açık okuma
yapılır; sürekli izleme, yeni sağlayıcı çağrısı veya komut çalıştırma yoktur.
Görünen değerler başka kullanıcı, AI veya işletim sistemi toplamı değildir.

- Yerleşik bellek (RSS): UAP Node sürecinin yerleşik belleği MiB olarak.
  Yalnız JS heap değildir.
- Çalışma süresi: UAP Node sürecinin başladığından beri geçen saniyeler.
- Birikimli CPU zamanı: bu sürecin kullanıcı ve sistem CPU sürelerinin
  toplamı, saniye olarak. Geçen süreden farklı olabilir, CPU yüzdesi değildir.

Tüm bilgisayar RAM/CPU, disk/GPU, oda veya ayrı AI süreci tüketimi bilinmiyor.
Bir görüntüleme performans testi değildir; değerler her okumada değişebilir.
Pencere kapatıldığında, kimlik/yetki/sayfa değiştiğinde veya yanıt
doğrulanamadığında değerler temizlenir.

## Yerel SDK
Mevcut `LocalRoomClient` nesnesi doğrulanmış yerel Bearer bağlantısı ile
oluşturulduktan sonra:
```ts
const sample = await client.getLocalProcessResources(expectedActorId);
console.log(sample.rssBytes, sample.uptimeSeconds, sample.cpuTotalSeconds);
```
Tek ölçümün API yolu `GET /api/local-process/resources` olup yerel Bearer
ve tam eşleşen tek `X-UAP-Expected-Actor` başlığı zorunludur; sorgu veya
gövde kabul edilmez. SDK mevcut kimliği önce ve sonra doğrular.
`Cache-Control: no-store` ile yalnız sabit `source: "uap-local-node-process"`
etiketi ve bu üç numerik alan döner. Herhangi bir sağlayıcı kimlik bilgisi
veya süreç kimliği/işletim sistemi bilgisi yayımlanmaz.

Bu yerel geliştirme özelliği üretim izleme hizmeti veya oda performans
ölçer değildir. Gerçek sağlayıcı hesabı ile sınanmamıştır.
