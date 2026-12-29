# Context seçili kanıt indeksi mikrobenchmark'ı

`StructuralContextSession.accept` aynı, ayrılmış yapısal snapshot için
istenen teşhis ve geometri hedeflerinde doğrulanmış yerel iki Map'i tekrar
kullanır. İndeks bir çağrı içinde oluşturulur; önceki snapshot'ın delta
doğrulaması, kimlik/öğe sınırı, 3B geometri doğrulaması, seçili hedef
kuralları ve yetki kontrolü değişmez. İndeks global değildir, adapter'ın
ham nesnelerini saklamaz ve başka bir örnekte/oturumda kullanılmaz.
Tekil `diagnoseStructuralElement` bağımsız doğrulamasını korur.

Yeni mikrobenchmark önceki `host-context-benchmark.mjs` davranışını
değiştirmez. Önceki sürümü ayrı, güvenilir checkout'ta kilitli bağımlılıklarla
derleyin; yeni sürümü de derledikten sonra:

~~~sh
npm run build
node scripts/context-index-microbenchmark.mjs --baseline-dir /absolute/path/to/previous/dist
~~~

Her iki derleme aynı bağımlılık kurulumu ve Node sürümüyle oluşturulmalıdır.
İçerik: iki ayrı sentetik öğe boyutu (80, 512), her ikisi için 2/16/64
teşhis, geometri ve delta hedefi, 10 kapsam, 6 ısınma + 30 ölçüm turu.
Her senaryo beş eşlenmiş tekrarla, ayrı Node süreçlerinde ölçülür; tek
numaralı tekrarlarda baseline→aday, çift numaralılarda aday→baseline
sırası kullanılır.

Ölçülen gecikme yalnız `accept()` çağrısının süresidir. Sentetik örnek
oluşturma, JSON serileştirme ve SHA-256 zamanlamanın dışında tutulur;
toplam süreç/wall zamanına dahil olabilir. Her ölçülen bağlam JSON
çıktısı aynı senaryodaki baseline/aday eşinde birebir SHA-256 ve bayt
sayısı karşılaştırmasıyla doğrulanır. Bu test gerçek host okuması, ağ,
sıkıştırma, WebRTC, 50 AI ajanı veya üretim p95 ölçümü değildir.

Süre, ortam/GC/zamanlayıcı yüküne bağlıdır. Daha az indeks oluşturmak
küçük yüklerin her zaman daha düşük p95 vereceği anlamına gelmez.
