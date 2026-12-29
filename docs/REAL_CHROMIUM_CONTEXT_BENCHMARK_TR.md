# UAP 623 adayında gerçek Chromium yapısal gözlem: eşleştirilmiş ölçüm

## Kaynak / yöntem
- Local tested commit 641b8e8d49961b0d12054f8b685d3a2da3079e6d / published checkpoint c8a306a58908b4b7fb5038b5a5fafcb015f79148, exact tree 4202a2594f7478225aba4086b54bca9fd34a7076; kaynak read-only git archive SHA256 975eff1ee2c0c2c39b599f4d75c70a7f0bfab4ff8c49087b04475fe43ef4eedf. Kaynak çalışma ağacı değişmedi; yalnız ayrı prova klasöründe benchmark script ve rapor.
- Node24.24.0, gerçek Chromium158.0.8127.0, tek kullanımlık profil ve sadece 127.0.0.1 fixture (48 gerçek HTML button, her adımda x koordinatı +7/−7). Gerçek CDP Accessibility/DOM geometry adapter, labels/page title/visual false, 3 seçili buton. Fixture kontrolü ayrı yerel CDP bağlantısında ve ölçüme dahil değil. Kullanıcı tarayıcısı, dış URL, hesap, yeni model veya screenshot yok.
- 3 tekrar, her birinde 4 warmup + 15 ölçülen; toplam 45 ölçülen aynı gerçek raw observation üzerinde iki bağımsız StructuralContextSession (full delta ve 3 selected delta). Sıra dönüşümlü (full-first/selected-first). Raw snapshot JSON, full context JSON ve selected context JSON boyutları ölçüldü. Yakalama süresi iki mode için ortak; CPU projection+JSON ayrı. Ağ round-trip/prod latency veya kullanıcı cihazı testi değil.
- 45/45 paired doğrulama: selected geometry (gerçek bounds, viewport frame, screen offset bilinmiyor), diagnoses, eventSummary ve seçilen full delta karşılıkları birebir eşit. Full 48 bounds change, selected 3 bounds change, 0 truncation; raw interactive element count 48. No labels/URL/image data in context. Eşleşme digest: 0ee5a0c48460a2435e48585a95b462a170bd67231147e28f6d1e8cb2842badc1 (tek run kimliği; cross-run deterministic digest iddiası yok).

## Sonuçlar (45 gözlem, UTF-8 serializasyon, sıkıştırma yok)
| Ölçüt | Ortalama | p50 | p95 |
|---|---:|---:|---:|
| Gerçek CDP capture (ortak) | 84.536 ms | 86.224 ms | 128.937 ms |
| Raw snapshot JSON süresi | 0.214 ms | 0.124 ms | 0.596 ms |
| Full context projection+JSON | 0.570 ms | 0.334 ms | 2.141 ms |
| Selected context projection+JSON | 0.410 ms | 0.223 ms | 1.568 ms |
| Raw snapshot JSON | 15,060 B | 15,060 B | 15,060 B |
| Full context JSON | 10,853.667 B | 10,854 B | 10,854 B |
| Selected context JSON | 4,778.667 B | 4,779 B | 4,779 B |

Selected context, full context'ten ortalama **%55.97** daha az byte, raw snapshot'tan **%68.27** daha az byte. Ancak raw snapshot ve context aynı işlevsel veri seti değildir: context dış metadata/ilişkisiz eleman bilgisi içermez. Seçilen delta için doğrulanmış eşitlik ayrı bir ölçüttür.

CPU projection+JSON ortalamasındaki fark yalnızca 0.160 ms; asıl maliyet ~84.5 ms gerçek browser capture. Yakalama değişmedi; bu sonuç genel hızlanma, 50 ajan veya cihaz/görev gecikmesi garantisi değildir. Per-repeat p95 full→selected: 4.426→1.581; 2.620→2.710; 0.858→1.568 ms. İkinci ve üçüncü tekrar seçili tail latency kötüleşti; tek bu deneyden latency avantajı iddia edilmez.

## Gerçek olay kapsamı ve mevcut sentetik karşıt ölçüm
45 gerçek örneğin event listesi boş: raw event array 2 B, public eventSummary 198 B. Coverage sample_only, source continuity unknown; bu durumda event özeti byte kazancı sağlamıyor. Boş örnek, ortamda hiç olay gerçekleşmediğini veya sürekli izlemeyi kanıtlamaz. Fixture geometrisi gerçek değişti ama CDP event örnek penceresinde allowlisted notification kaydedilmedi.

Mevcut synthetic 512 olay benchmark'ı bir kere ayrıca çalıştırıldı: 604,453 B input event JSON, 236 B bounded event summary, 256 olay cap ve truncated:true. Bu gerçek Chromium olayı değildir; yalnız farklı payload koşulunda projeksiyonun boyut davranışını gösterir.

## Kayıtlar ve sınırlar
- İlk iki benchmark harness denemesi global host resolver filtresinin kendi numeric loopback sayfasını da çözmemesi nedeniyle startup fixture mutation error; 127.0.0.1 explícit exception ile kendi sayfası açıldı, dış DNS bloklu kaldı. İlk 2 failure stderr ve exit kayıtları saklandı. Runtime kodunda düzeltme yapılmadı.
- raw-results.json tüm 45 paired row, repetition/summary değerleri ve gerçek capture/serialization timings içerir. Tek Node sürümü ve bu fixture, paylaşılan cloud kaynak yükü; production benchmark veya dış ağ/agent latency sonucu değildir.
- Source tree değişmedi. Bağımlılık kurulumu, push/merge/deploy, gerçek kullanıcı masaüstü veya dış uygulama, ekstra servis/hesap kullanımı yok.

## Çalıştırma (yalnız özel loopback fixture)

Build sonrası güvenilir yerel Chromium executable yolunu açıkça belirtin. Script ayrı profile ve local fixture'a bağlanır; normalde Chromium sandbox'ı açık tutar. Özel izole test konteyneri dışında sandbox kapatma opt-in kullanmayın.

~~~sh
UAP_RTC_LOOPBACK=1 CHROMIUM_EXECUTABLE_PATH=/absolute/path/to/chromium node scripts/real-chromium-context-benchmark.mjs
~~~
Önceki ham 45 ölçüm kaydı test-logs/real-chromium-context-623/raw-results.json içindedir. Scriptin repo-relative import ve açık fixture opt-in'i daha sonra uyarlanmıştır; rapordaki ölçüm yukarıdaki kesin 623 kaynağındandır. Yerel Git metadata bulunuyorsa script o anki commit/tree ve clean statusu raporlar; ZIP içinde Git metadata yoksa null bırakır. Build edilen çıktının güncel kaynaktan geldiğini kullanıcı doğrulamalıdır. Root tekrarında aynı 45/45 seçili eşleşme ve aynı JSON byte ortalamaları görüldü; ortak yakalama ortalaması 108,778 ms olduğundan cihaz veya genel hızlanma iddiası yoktur.
