# SQLite yetkilendirme denetim kaydı: yerel mikrobenchmark

Bağımsız `authorizeAction` artık mevcut izin/eylem/denetim geçmişini
yeniden yazmak yerine yalnız bir yeni denetim olayını transaction içinde
yazar; commit olmadan belleğe eklenmez veya karar dönülmez. Diğer mutation
yolları önceki snapshot köprüsüyle devam eder. Şema/multiwriter desteği değişmedi.

Önceki güvenilir checkout (yerel kaynak 6c530f2, GitHub
62f6efaa3bcc76652e92ffa6db9e94526d3a93b1) ile aday kaynak ayrı,
kilitli kurulum ve aynı Node sürümüyle derlenir:

```sh
npm run build
node scripts/sqlite-authorization-microbenchmark.mjs --baseline-dir /absolute/trusted/baseline/dist
```

Her ölçüm yeni geçici SQLite dosyasının aynı sentetik tabandan kopyasıyla
başlar; 2 grant, 1 bitmiş action, 10/100/500 geçmiş audit kaydı.
3 eşlenmiş tekrar, her birinde 5 ısınma + 30 ölçülen karar, eski/yeni
sırası değiştirilir. Allow/deny, reason ve audit alanları (rastgele ID ve
zaman dışında) eşleşir; grant/action geçmişi değişmez. Test sonunda
geçici dosyalar silinir.

Ayrı geliştirme kopyasında ölçülen 90 örnek/senaryo/variant için pooled
p50/p95 (ms):

| Node | Geçmiş | Eski p50/p95 | Aday p50/p95 |
|---|---:|---:|---:|
| 22.13 | 10 | 0,410 / 1,146 | 0,094 / 0,225 |
| 22.13 | 100 | 0,525 / 0,997 | 0,029 / 0,155 |
| 22.13 | 500 | 1,851 / 3,711 | 0,076 / 0,202 |
| 24.24 | 10 | 0,274 / 0,894 | 0,082 / 0,406 |
| 24.24 | 100 | 0,636 / 2,018 | 0,034 / 0,258 |
| 24.24 | 500 | 1,603 / 5,498 | 0,023 / 0,133 |

30 ölçülen kararda, kaynakta kesin yürütülen DML statement sayısı
(başlangıç/commit hariç) 10/100/500 geçmiş için sırasıyla
1005/3705/15705 → 30'dur. Ayrı gerçek SQLite trigger regresyonu eski
grant/action/audit yazımlarını yasaklayarak aynı işlemi ve rollback'i
doğrular. No-op UPSERT/INSERT denemesi fiziksel disk yazımı veya bayt sayısı
değildir; bu sayılar ağ, gerçek uygulama/AI veya üretim performansı
garantisi değildir. Bu sentetik yerel mikrobenchmark'ta zamanlama
ortama, dosya sistemine ve geçmiş boyutuna bağlıdır.

Birleşik kaynak üzerinde komut iki Node sürümünde ayrıca yeniden
çalıştırıldı. 500 satırlık senaryoda pooled p50/p95, Node22 için
1,762/2,580 → 0,076/0,199 ms; Node24 için 1,410/2,284 →
0,023/0,113 ms. Sonuçlar değişken ama bu sentetik işlemde aynı
yöndedir; gerçek yük/üretim iddiası değildir.
