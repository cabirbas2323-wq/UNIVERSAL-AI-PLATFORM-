# SQLite yerel ajan mesajı ekleme — yazma büyütmesi

Kapsam yalnızca bir yerel SQLite platform profilindeki ajanlar arası
`sendAgentMessage` çağrısıdır. Cihazlar arası P2P, dosya aktarımı,
Cloudflare, gerçek sağlayıcılar ve kullanıcı hesapları bu ölçümün
dışındadır. Daha önce optimize edilen yetkilendirme audit yolu değişmedi.

Önceki yol her mesajda tüm platform snapshot'ını (odalar, üyeler,
oturumlar, geçmiş mesajlar, template retry receipt'leri) yeniden
yazıyordu. Yeni yol mevcut domain yetkilendirmesi ve doğrulamasını,
önceki bellek snapshot'ı üzerinden mevcut rollback davranışını,
SQLite tek runtime writer lease varsayımını ve BEGIN IMMEDIATE
transaction'ı korur; yalnız bir yeni mesaj kaydı INSERT eder. Geri
okunan satır tam mesajla eşleşmezse rollback; önceki mesajlar ve
diğer odalar değişmez. Yetkisiz ve bekleyen consent withdrawal
çağrıları mutasyon öncesi reddedilir. Yeni schema/migration yok.
Bu bir tam incremental repository dönüşümü değildir: rollback için
bellek snapshot kopyası halen alınır. Runtime'ın kontrollü domain
mutasyonları dışındaki doğrudan DB/bellek müdahalesi desteklenmez.

## Tekrar üretim

Taban 701 (437110876a4270ececc9c76ef3e82c2fc0bd12dc), tree
53b72bae8fae5ef9afb54bdda9ee1faac254d472. Ayrı güvenilir taban/adayı
derleyin ve çalıştırın:

```sh
npm run build
node scripts/sqlite-agent-message-microbenchmark.mjs --baseline-dir /trusted/701/dist
```

Sentetik 1 oda/2 oturum (mesaj için en az iki uç), önceden 10 mesaj;
25 oda/50 oturum, önceden 250 mesaj. Her eşleştirilmiş tekrar aynı
seed DB'nin yeni kopyası, aynı deterministik sıra, mesaj içeriği ve
izinli local session çiftleri. 5 ısınma mesajı ve 60 ölçülen mesaj;
5 tekrar, sıranın dönüşümlü olduğu ayrı DB'ler. 2 Node sürümünde
20 eşleşmiş koşu (1.200 eşleşmiş ölçülen mesaj, 2.400 taban+aday
append). Her koşu gerçek yerel dosya SQLite WAL ve FULL synchronous.
Isınma sonrası checkpoint TRUNCATE, fixture'a özel autocheckpoint=0;
ölçüm öncesi/sonrası WAL dosya boyutu ve frame sayısı, SQLite
total_changes() farkı doğrudan okunur. Bunlar mantıksal değişen
satırlar (değişmeyen değerlerin UPDATE sayımı dahil) ve WAL dosyası
büyümesidir; fiziksel disk yazılan byte, disk ömrü veya gerçek
üretim checkpoint oranı değildir.

Her mesajın rastgele üretilen ID ve zaman damgası kendi DB kaydıyla
birebir karşılaştırılır. Çiftler arasında ID/zaman değişkenleri
normalize edilir; aynı gövde, gönderici, alıcı, oda, geçmiş ve
diğer yapısal snapshot sonuçlarının SHA-256 değeri eşit olmak
zorundadır. Foreign keys, integrity_check, restart recovery
(eski aktif oturumlar FAILED ve mesajlaşma kapalı) ve yetkisiz
okuma/mesaj reddi kontrol edilir. Yeni DB satırı teyit edilmezse
başarı yoktur.

## Sonuç (beş tekrarın medyanı)

| Node / fixture | total_changes | WAL byte büyümesi | p50 ms | p95 ms | süreç CPU ms |
|---|---:|---:|---:|---:|---:|
| 24 / small | 3210→60 (-98.1%) | 1520312→1025912 (-32.5%) | 0.552→0.103 (-81.3%) | 0.982→0.299 (-69.6%) | 61.821→10.749 (-82.6%) |
| 24 / wide | 24810→60 (-99.8%) | 1598592→1104192 (-30.9%) | 3.247→0.134 (-95.9%) | 7.830→0.366 (-95.3%) | 270.366→18.197 (-93.3%) |
| 22 / small | 3210→60 (-98.1%) | 1520312→1025912 (-32.5%) | 0.752→0.082 (-89.1%) | 5.582→0.467 (-91.6%) | 138.577→19.869 (-85.7%) |
| 22 / wide | 24810→60 (-99.8%) | 1598592→1104192 (-30.9%) | 3.332→0.089 (-97.3%) | 6.111→0.302 (-95.1%) | 219.483→11.442 (-94.8%) |

Tüm 20 çiftte deterministik mantıksal çıktı eşit ve her yeni mesaj
tam 1 satır ekledi. Her iki runtime, her boyut için 5/5 eşleştirmede
p50/p95, CPU ve WAL büyümesi daha düşük. Tekrarlar arasında
özellikle p95 ve CPU değişken; ham ölçümlerde tamamı korunmuştur.
Yeni UUID sırası WAL page split sayısını etkileyebilir; ortak seed
DB ve çoklu tekrar bu etkiyi azaltır ama yok etmez. Üretim donanımı,
yüksek eşzamanlı ağ, gerçek AI oturumu ve fiziksel I/O ölçülmedi;
**genel uygulama/AI hızlanma garantisi değildir.**

Yeni üç regresyonda taban 1/3 PASS, iki yeni koşul FAIL (tek
append 13 mantıksal satır değişimi; RAISE(IGNORE) ile teyitsiz
başarı). Aday 3/3 PASS: 1 satır, izin ve önceki history, normal
rollback, suppression/alteration readback rollback, restart.
Node22.13/24.24 check/build ve 44/44 hedefli SQLite, snapshot,
authority, handoff, room ve platform testleri iki runtime'da PASS.
Tam suite bu bağımsız görevde çalıştırılmadı.
