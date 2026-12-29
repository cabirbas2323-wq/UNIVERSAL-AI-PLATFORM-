# Yerel ajan mesaj geçmişi — sayfalama performansı

Kapsam: UAP yerel profilinde sahip-özel, mevcut ajan mesaj geçmişinin
`listAgentMessagePage` okuması. P2P, Cloudflare, dosya, sağlayıcı
oturumları, SQLite append/write yolu ve schema bu değişikliğin dışında.

Önceki yol tüm mesajları filtreliyor ve ilgili geçmişin tamamını her
sayfada sıralıyordu. Yerel SQLite bu store okumasını bellekten kullanır.
Mevcut SQL sender/recipient indeksleri olmasına rağmen SQL BINARY sırası
ile JS `localeCompare` arasında özellikle eski/arbitrary kimliklerde
eşdeğerlik garanti edilmez. Bu nedenle durable SQL sorgusu/indeksi yerine
çağrı-içi seçim yapıldı. Toplam geçmiş ≤256 mesaj ise önceki sayfalama
yolu aynen korunur (120 mesaj ölçüldü; 256/257 sınırları ayrıca test edildi;
eşik evrensel optimum iddiası değildir). Büyük geçmişte latest sayfa
için en fazla 2×(limit+1) aday tutulur, stable sıralama ile en eski fazla
adaylar çıkarılır. Cursor varsa önce yalnız ilgili oturumun referansları
bir kez filtrelenir; önceki full sort yerine ilk sıralı cursor
bulunur ve bundan eski en güncel limit+1 aday seçilir. Cursor yolu
ilgili tüm oturum referanslarını çağrı içinde tutar; global tarama
hala yapılır. Çağrılar arasında yeni cache/indeks, veri saklama/silme,
DB yazısı veya kullanıcı erişim genişletmesi yok.

Sahip doğrulaması ve hata biçimi, eski locale-sensitive timestamp/ID
sırası, stable source-order tie, duplicate legacy ID'nin ilk sıralı
eşleşmesi, exclusive cursor, nextBefore, sayfa sınırları, çıktının
kopyalanması korunur. Consent withdrawal pending iken sahibi geçmişini
okuyabilir (eski davranış); yeni mesaj göndermek yine engellenir.
Yetkisiz/başka oturum cursor ve geçmiş reddedilir. Mevcut full history
API'si aynı sonucu verir. Başarısız append geçmişe eklenmez; SQLite restart mevcut geçmişi korur
ve eski aktif oturumu FAILED yapar. Geçmiş okuma owner-private kalır.

## Tekrar üretim

Taban published702, commit 4c90ac2fc5d4c95aa43541db8473998235584c88,
tree 328bf137d4ef0b32cb2e898800a743370e48be38. Ayrı taban/adayı derleyin:

```sh
npm run build
node scripts/sqlite-agent-message-page-benchmark.mjs --baseline-dir /trusted/702/dist
```

Gerçek yerel SQLite dosyasına yalnız sentetik history seed, ardından
ayrı kopyalarda gerçek runtime açılır. Ölçülen okuma her iki taraf için
aynı SQLite seed, sabit sorgu tohumları/sırası, 1/20/100 limitleri,
latest, orta ve başa yakın exclusive cursor; 4 ısınma turu, 5 eşleşmiş
tekrar, çift sırası dönüşümlü. Küçük 1 oda/2 oturum/120 mesaj (240
ölçülen sorgu/tekrar), wide 25 oda/50 oturum/12.500 mesaj (800 sorgu),
busy 25 oda/50 oturum/16.600 karışık sırada mesaj, bir odada 7.000
yoğun history (1.120 sorgu). Busy ayrıca yoğun oturum çifti sorgularını
artırır. Gerçek model süreçleri değil, sentetik oturum ve tarihçe.

Toplam 21.600 eşleşmiş sorgu / 43.200 taban+aday JSON çıktısı, her
çiftte SHA-256, byte, dönen kayıt sayısı ve tüm deterministic sayfalar
birebir eşit. Fixture her sayfayı eski full-history referansına karşı
ayrıca doğrular, sahip/eksik ve yabancı cursor reddini sınar.
Ölçülen okuma aralığında her koşuda SQLite total_changes=0 ve
WAL büyümesi=0; startup/seed yazıları ölçülmez.

## Beş tekrarın medyanı

p50/p95 yalnız read method süresi (ms). Süreç CPU/duvar ölçümü
doğrulama ve JSON/hash maliyetini içerir; peak RSS tüm fixture/SQLite
process tepe belleğidir, seçici aday listesi belleği değildir.

| Node / fixture | all p50 ms | all p95 ms | cursor p50 ms | hot p50 ms | CPU değişimi | tepe RSS değişimi |
|---|---:|---:|---:|---:|---:|---:|
| 24 / small | 0.037→0.035 (-5.4%) | 0.317→0.177 (-44.2%) | 0.038→0.035 (-7.9%) | — | -24.1% | +0.1% |
| 24 / wide | 0.783→0.471 (-39.8%) | 5.005→3.970 (-20.7%) | 0.783→0.414 (-47.1%) | — | -9.8% | +2.8% |
| 24 / busy | 3.734→1.484 (-60.3%) | 40.008→9.054 (-77.4%) | 3.713→1.615 (-56.5%) | 18.705→3.096 (-83.4%) | -75.0% | +1.4% |
| 22 / small | 0.030→0.029 (-3.3%) | 0.125→0.094 (-24.8%) | 0.031→0.029 (-6.5%) | — | -6.2% | -0.2% |
| 22 / wide | 0.610→0.312 (-48.9%) | 2.212→1.827 (-17.4%) | 0.611→0.273 (-55.3%) | — | -53.1% | +0.4% |
| 22 / busy | 3.097→1.178 (-62.0%) | 28.059→6.177 (-78.0%) | 3.027→1.178 (-61.1%) | 14.960→2.264 (-84.9%) | -72.0% | +0.7% |

Wide/cursor ve busy/hot performansı iki runtime'da ölçülebilir biçimde
iyileşti. İlk prototipte iki global cursor taraması wide cursor
p50'yi %10,8 artırdı; bu yaklaşım elendi. Son sürüm cursor filtresini
bir kez yapar ve küçük yolu tamamıyla korur. İki prototip ve
taban-vs-taban ölçümünün tamamı kanıtta tutulmuştur. Küçük yol aynı
algoritmadır; gürültüye bağlı % küçük değişiklikler performans garantisi
değildir. Örneğin Node22 küçük latest p50 0,026→0,028 ms (+%7,7),
cursor toplamı +%13,1; aynı zamanda küçük all p95 −%24,8 ölçüldü.
Wide/hot tepe RSS bazı koşullarda artmıştır; hafıza tasarrufu iddiası
yoktur. Global history taraması hala O(N), cursor için ilgili history
referansı kopyası tutulur; kalıcı index/cache yok. **Genel UAP/AI
hızlanma, ağ gecikmesi veya gerçek 50 model performansı garantisi yok.**

Yeni iki semantic test eski ve yeni uygulamada da PASS (bu bir
işlevsel hata uydurmadan yapılan ölçülebilir optimizasyondur):
0/120/256/257 threshold, 607+ karışık sıra/tie/legacy duplicate ID,
foreign/eksik cursor, output kopyası, pending withdrawal/read-only,
rollback/restart. Node22.13/24.24 check/build ve 38/38 hedefli
platform/SQLite/room/handoff testleri iki runtime'da PASS. Tam
suite bu bağımsız görevde çalıştırılmadı. İlk prototipte testte
readonly alana mutasyon cast eksikliği derleme hatası doğurdu;
cast düzeltilmiş ve final dual check/build geçmiştir.
