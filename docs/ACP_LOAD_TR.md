# ACP eşzamanlı sahte işlem smoke testi

Bu isteğe bağlı Linux testi, derlenmiş yerel Universal AI sunucusunun gerçek
stdio üzerinden çalışan **sahte ACP test süreçlerini** aynı anda açıp kapatmasını
ölçer. Model çıkarımı, gerçek sağlayıcı hesapları, internet, GPU, ağır araç çağrısı,
üretim yükü veya 50 gerçek AI ajanı performansı değildir.

## Çalıştırma

Önce mevcut bağımlılıklarla `npm run build` çalıştırın. Ardından:

```bash
node scripts/acp-load-smoke.mjs --sessions=4
node scripts/acp-load-smoke.mjs          # varsayılan 12
node scripts/acp-load-smoke.mjs --sessions=25
node scripts/acp-load-smoke.mjs --sessions=50
```

50 oturum yalnız açık parametreyle çalışır. Yalnız 4/12/25/50 seçenekleri
kabul edilir. 12 için mevcut runtime varsayılan toplam 12 ve oda başına 6
sınırı değişmez. 4/25/50 için toplam sınırı geçici sunucu işleminde açıkça
ayarlanır, oda sınırı varsayılan kalır (4 için toplam sınırı nedeniyle 4).
Bu ayarlar gerçek kullanıcı sunucusuna veya dosyalarına yazılmaz.

Güvenlik ve izolasyon:

- Rastgele geçici HOME, TMPDIR, ayrı SQLite, workspace ve PATH.
- PATH yalnız geçici klasördeki test sağlayıcı sarmalayıcıları ve kullanılan
  Node executable'ına symlink içerir. Gerçek gemini/codex/claude binary,
  hesap veya credential kullanılmaz. Sarmalayıcı yalnız kendi PID'ini
  kaydedip mevcut değişmemiş fake-acp-agent.mjs dosyasını çalıştırır.
- Loopback + rastgele port + yalnız test için açık güvensiz dev identity.
- Oturum açma, sentetik prompt ve durdurma işlemleri en fazla dörtlü
  gruplarla (parallel batch 4). Her sonraki gruptan önce /proc MemAvailable
  kontrolü ve varsa cgroup v2 memory sınırı ölçülür. En az 1.5 GiB boş
  kapasite bilinmiyorsa/yoksa test ilerlemez.
- Her ayrı PID ve UAP/ACP oturum kimliği benzersiz olmalı; bütün oturumlar
  birlikte ready ve canlı doğrulanır. Farklı sentetik prompt'lar kendi
  eşleşen yanıtlarına dönmelidir.
- Oda başına 7. ve toplam sınırın bir üzerindeki oluşturma isteği 429 ile
  reddedilmelidir (4 oturumda yalnız toplam sınırı sınanır).
- Her oturum açıkça durdurulur, fake PID'in çıkışı kontrol edilir ve sunucu
  temiz kapanır. Hata durumunda da test sunucusu sonlandırılır; geride kalan
  fixture PID'i yalnız benzersiz geçici dosya yoluna aitse fallback temizliği
  yapılır ve test başarısız sayılır. Geçici çalışma dosyaları silinir.
- Diğer uygulamalarda ağır yük varken 25/50 denemeyin. Bunlar otomatik CI
  testlerine eklenmemiş opt-in smoke'lardır.

## 26 Aralık 2026 yerel ölçüm

Linux bulut geliştirme kopyası, Node 24.24.0, 9 mantıksal CPU, yaklaşık
9.7 GiB toplam RAM; derlenmiş HTTP sunucusu + gerçek stdio fake ACP.
Birer başarılı kısa koşu (süre milisaniye, RAM MiB):

| Hedef / aynı anda canlı | Uçtan uca prompt | Durdurulan | Başlatma | Prompt grupları | Durdurma | Toplam | Fake RSS toplamı | Sunucu RSS | Yükte boş sistem RAM | Kalan fake süreç |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 4 / 4 | 4/4 | 4/4 | 92.4 | 16.3 | 21.9 | 434.8 | 117.8 | 52.3 | 9116.9 | 0 |
| 12 / 12 | 12/12 | 12/12 | 452.3 | 50.7 | 52.9 | 844.5 | 353.3 | 53.3 | 8986.6 | 0 |
| 25 / 25 | 25/25 | 25/25 | 839.2 | 102.4 | 115.6 | 1495.5 | 736.1 | 56.4 | 8885.3 | 0 |
| 50 / 50 | 50/50 | 50/50 | 1841.2 | 177.3 | 186.2 | 2653.2 | 1471.9 | 58.3 | 8574.7 | 0 |

12/25/50 koşularında oda başı 6 sınırı; her koşuda toplam sınır
doğrulandı. 50 koşusunda 51. oturumun reddi ayrıca gerçek HTTP üzerinden
görüldü. Her ölçümde sıfır orphan ve 50 koşusunda 50 bağımsız PID/UAP/ACP
oturumu aynı anda hazır durumdaydı.

RSS toplamı paylaşılan sayfaları birden fazla sayabilir; gerçek toplam
fiziksel RAM tüketimi değildir. MemAvailable sistem geneli anlık tahmindir,
başka süreçlerden etkilenir. Timing çok kısa sentetik round-trip ve batched
test süresidir, model inference gecikmesi değildir. Sürekli yük testi,
uzun istemler, ağır MCP, CPU/GPU kotaları, Native Windows, gerçek sağlayıcı
hesapları ve production ağ yükü henüz doğrulanmadı.


## Bütünleşik kaynak / temiz yama doğrulaması

Final temiz kaynak ağacıyla, kilitli Bun 1.5.0 kurulumundan sonra iki ayrı Linux runtime üzerinde 50 fixture süreci tekrar doğrulandı.

| Runtime | Aynı anda canlı | Sahte prompt | Kapanış | Toplam (ms) | Yetim |
|---|---:|---:|---:|---:|---:|
| Node 24.24.0 | 50 | 50 | 50 | 2439,3 | 0 |
| Node 22.13.0 | 50 | 50 | 50 | 2365,7 | 0 |

Her iki koşuda 51. global ve varsayılan oda sınırı aşımı reddedildi. Bu sonuç çok hafif yerel fake süreçlerin aynı anda yönetilebildiğinin kanıtıdır; gerçek model inferansı, token maliyeti, harici sağlayıcı gecikmesi, donanım başına kapasite veya üretim yükü garantisi değildir.
