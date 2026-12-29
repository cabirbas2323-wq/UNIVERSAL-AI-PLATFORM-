# Host Context performans ölçümü

Depo kökünde çalıştırın.

```sh
npm run build
node scripts/host-context-benchmark.mjs
node --import tsx --test src/tests/host-application.test.ts
```

Benchmark, ayrı Node süreçlerinde 1, 10 ve 50 yetkili aktör-uygulama
kapsamı ölçer. Her kapsam kendi `HostApplicationAdapter` ve
`StructuralContextSession` örneğine sahiptir. Her iki mod aynı sentetik
örnek dizisini kullanır. Kapsam başına 96 nesnenin 80'i paylaşılır ve her
turda bunların 48'i değişir. Tam mod 48 değişikliği, seçili mod dört hedefin
değişikliğini döndürür. Her iki mod aynı iki eleman için geometri ve aynı
iki eleman için teşhis ister.

Her süreçte beş ısınma turunu 30 ölçüm turu izler. Tur içindeki ayrı
kapsamlar `Promise.all` ile aynı Node sürecinde başlatılır. Gecikme, adaptör
okumasından `{context}` JSON zarfının UTF-8 bayt sayımına kadar geçen
süredir. İstek sırası ve Node zamanlamasının maliyetleri bu süreye dahildir.
Bayt ölçümü serileştirilmiş yanıt gövdesidir. HTTP başlığı, soket, sıkıştırma
ve istemci ayrıştırma maliyeti ölçüme dahil değildir. CPU ölçüm sürecinin
kullanıcı ve sistem zamanıdır. Tepe RSS, hazırlık dahil süreç ömrünün zirvesidir.

## Yerel koşu

Node 24.24.0, Linux x64, AMD EPYC 9V74, Node'un bildirdiği dokuz kullanılabilir
paralellik. CPU ve p95 ölçümleri aynı makinedeki tek koşuya aittir.

| Kapsam | Mod | Gözlem | UTF-8 toplam bayt | Bayt / gözlem | p50 ms | p95 ms | CPU ms | Tepe RSS MiB |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Tam | 30 | 281.271 | 9.375,7 | 0,537 | 0,874 | 25,374 | 48,84 |
| 1 | Seçili | 30 | 103.071 | 3.435,7 | 0,531 | 0,886 | 24,484 | 48,70 |
| 10 | Tam | 300 | 2.812.710 | 9.375,7 | 4,227 | 5,378 | 186,309 | 68,21 |
| 10 | Seçili | 300 | 1.030.710 | 3.435,7 | 3,911 | 5,000 | 163,843 | 67,71 |
| 50 | Tam | 1.500 | 14.065.950 | 9.377,3 | 19,914 | 56,155 | 1.105,758 | 154,14 |
| 50 | Seçili | 1.500 | 5.155.950 | 3.437,3 | 17,075 | 23,203 | 686,071 | 134,84 |

Bu sentetik yükte seçili modun JSON maliyeti her kapsam sayısında düştü.
Tek kapsamda p95 seçili modda az miktarda yükseldi. Okuma, izin kontrolü ve
örnek tabanı iki modda da çalıştığından bu sonuçlar başka makinede gecikme
garantisi vermez. Regresyon testi süre eşiği kullanmaz. Aynı ortak örnekte
seçilen değişikliklerin, teşhisin, geometrinin ve olay kapsamının eşdeğer
kalmasını ve seçili JSON'un tam JSON'un yarısından küçük olmasını doğrular.
