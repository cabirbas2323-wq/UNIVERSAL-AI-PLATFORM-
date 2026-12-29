# Context delta indeks paylaşımı — yerel CPU ölçümü

Sorun: Bir yapısal context kabulünde delta, teşhis/geometri ve önceki eleman
kontrolü aynı ayrıştırılmış gözlem için ayrı Map/Set oluşturuyordu. Önceki
seçili hedef indeks optimizasyonu teşhis ve geometrinin ortak indeksini
sağlasa da delta yolu ayrı kalmıştı. Yeni değişiklik yalnızca çağrı
içinde doğrulanmış, kopyalanmış yapısal indeksleri paylaşır. İndeks
sonraki çağrıya taşınmaz, adaptörün nesnesi veya yeni hassas veri saklanmaz.
İlk örneğin seçimsiz yolu gereksiz indeks oluşturmaz. Harici karşılaştırma
API'si, sıralama, sınırlar, seçim doğrulama, scope/zaman kontrolü,
dünya/belge sınırları, gözlem kaybı, izin ve reset davranışı korunur.

## Tekrar üretme

Taban: 670 kaynak ağacı c6820f2895fa408743489d084acff2e3699852bb.
Taban ve adayı ayrı dizinlerde derleyin:

```sh
npm run check
npm run build
node scripts/context-delta-index-benchmark.mjs --baseline-dir /trusted/670/dist
node scripts/context-delta-index-benchmark.mjs --baseline-dir /trusted/670/dist --small-stability
```

Beş sabit tohum, her çiftte aynı tohum ve alternatif çalışma sırası,
ayrı Node işlemleri. Ana test 8 ısınma/24 ölçülen tur, küçük kontrol
32 ısınma/240 ölçülen tur; 8 veya 50 bağımsız scope. 2D/3D veri,
yer değiştirme, kayıp hedef, frame değişimi, belge sınırı, coverage
ve pencere değişimi dahil. Her çiftin UTF-8 JSON SHA-256 değeri,
byte, değişiklik, sınır ve kayıp hedef sayıları birebir eşit;
özel label/attribute/metadata canary çıktıda yok.
İki Node sürümünde toplam **45.120 eşlenmiş güncelleme**, 90.240
taban+aday JSON çıktısı (profil çalıştırmaları hariç).

## Ölçülen sonuçlar

Her satır beş tekrarın medyanı; süre ms. CPU, duvar ve RSS sadece
süreç düzeyindeki sentetik benchmark ölçümüdür (input oluşturma,
JSON ve hash maliyeti de dahil); accept p50/p95 yalnızca
StructuralContextSession.accept. RSS iki çalışma boyunca işletim
sistemi tarafından raporlanan tepe değeridir, salt indeks belleği değildir.
Paylaşımlı makinede zamanlama/gürültü değişkendir; yüzdeler genellenemez.

| Node / fixture | p50 ms taban→aday | p95 ms taban→aday | accept toplam değişim | süreç CPU değişim | tepe RSS değişim |
|---|---:|---:|---:|---:|---:|
| 24 / small | 0.089→0.081 (-9.0%) | 0.602→0.583 (-3.2%) | +3.4% | +6.8% | -0.1% |
| 24 / wide | 0.419→0.271 (-35.3%) | 2.854→2.219 (-22.2%) | -28.4% | -13.5% | +9.8% |
| 24 / high | 0.776→0.542 (-30.2%) | 3.672→3.127 (-14.8%) | -31.6% | -22.0% | +0.9% |
| 24 / small-stability | 0.070→0.053 (-24.3%) | 1.313→1.409 (+7.3%) | +5.0% | +13.7% | -1.4% |
| 22 / small | 0.083→0.076 (-8.4%) | 1.798→1.725 (-4.1%) | +11.2% | +69.4% | -0.2% |
| 22 / wide | 0.458→0.249 (-45.6%) | 2.820→1.921 (-31.9%) | -16.1% | -1.9% | -29.7% |
| 22 / high | 0.832→0.594 (-28.6%) | 4.133→4.532 (+9.7%) | -11.0% | -31.0% | -5.1% |
| 22 / small-stability | 0.080→0.066 (-17.5%) | 0.615→0.492 (-20.0%) | -9.8% | +8.1% | -6.8% |

Küçük = 8 scope × 80 nesne × 2 hedef; wide = 50×512×16;
high = 50×1024×64; small-stability = uzun küçük kontrol.

Her iki runtime'da wide/high p50 düşmüştür (Node24 yaklaşık %30–35,
Node22 yaklaşık %29–46). Wide p95 ve CPU da iki runtime'da iyileşmiştir.
Ancak Node22 high p95 artmış (%9,7), Node24 wide RSS artmış (%9,8).
Küçük kısa kontrol CPU ölçümü Node22'de %69,4 artmış; iki aşırı
gecikme koşusu gözlenmiştir. Uzun küçük kontrolde p50 her iki runtime'ın
5/5 tekrarında daha düşük; yine de CPU medyanı %13,7 ve %8,1 artış
göstermiş, Node24 p95 ve duvar süresi de kötüleşmiştir. Ayrı küçük
yol eklemek için bu değişken ölçümlerin yeterli kanıt olmadığı
değerlendirildi; tek kod yolu korunmuştur. **Genel hızlanma veya
bellek kazancı garantisi yoktur.**

Aynı 50×1024×64 tohumunun tek CPU profilinde boundedMap örneği
643→418, toplam örnek 3518→2216; örnek sayısı daha kısa toplam
çalışmadan da etkilenir, dolayısıyla nedensellik garantisi değildir.
Kamu API karşılaştırma/teşhis eşdeğerliği, farklı seçili hedef kümeleri,
mutable giriş kimlik/seçim doğrulama, başarısız kabulün baseline'ı
ilerletmemesi ve reset regresyonları eklendi. Node22.13/24.24
check/build ve 77/77 hedefli test başarılı her iki sürümde.
Gerçek adaptör yakalama maliyeti, Chromium/CDP, kullanıcı masaüstü,
model gecikmesi, ağ, eşzamanlı gerçek 50 ajan veya fiziksel cihaz
ölçülmemiştir. Tam test paketi bu bağımsız görevde çalıştırılmamıştır.
