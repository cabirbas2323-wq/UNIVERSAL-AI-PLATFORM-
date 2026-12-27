# Universal AI Platform oyun ortamı entegrasyonu

Bu ZIP, bağımsız bir proje kopyasını, temiz checkpoint için toplam yamayı, önceki Bedrock teslimi için ek yamayı, Türkçe SDK rehberini, iki çalışma checkpoint’ini ve doğrulama kanıtlarını içerir.

## Taban ve uygulama

İzole çalışma dizini `[local path]`. Taban, Library’deki 1. sürüm checkpoint’in doğrulanmış 156 dosyası ve önceki Bedrock yaması. Önceki dört Bedrock dosyası bayt düzeyinde aynı. Toplam 33 ek dosya var. Mevcut 156 dosya değişmedi.

- Kaynak kopyası `UAP-Source/`. Entegrasyon ve sürüm rehberi `UAP-Source/docs/GAME_ENVIRONMENT_STREAM_TR.md`.
- Yalın checkpoint’a `UAP-Sol-Game-Environment.patch` uygulanır. Önceki Bedrock yaması uygulanmış kopya için `UAP-Sol-Game-Environment-from-Bedrock.patch` kullanılır. İki yama da kendi tabanında `git apply --check` ve `git apply` ile sınandı.
- `verification/source-sha256.txt`, paketteki 189 kaynak dosyanın manifestidir. `UAP-Source/` dizininden `sha256sum -c ../verification/source-sha256.txt` ile doğrulayın.
- `checkpoints/01-local-stream` ilk yerel protokolü, `checkpoints/02-engine-fixtures` motor fixture genişletmesini kaydeder. İkinci checkpoint’in yaması birincinin üzerine uygulanır.

## Kabul ve kanıt

| Kabul alanı | Sonuç |
| --- | --- |
| Protokol ve yerel bağlayıcı | 2B/3B, açık dünya çerçevesi, zaman ve birim, snapshot/delta, kaldırma, yetki iptali, yeniden bağlanma, tek karelik geri basınç, eski Godot ve Bedrock sözleşmeleri. |
| Gerçek motorlar | Godot 4.7.2 headless 2B ve 3B’de yedişer frame. Luanti 5.10.0 gerçek sunucuda üç frame. Node 22 ve 24 üzerinden yeni bağlayıcı çalıştı. |
| Ek motorlar | Bedrock simülasyonu, Paper API Java 21 paket ve fixture aktarımı, C# Unity API simülasyonu, gerçek Luau VM üzerinde Studio API simülasyonu. |
| Node matrisi | Node 22.24.0 ve 24.22.3. Her birinde typecheck, build, 299 proje testi ve beş Bedrock fixture testi başarılı. |
| Sentetik yük | İki Node sürümünde 1, 10 ve 50 kaynak. Elli kaynakta 1.500 gözlem ve 300 dolu kutu denemesi. Temsilî fixture’da gönderilen baytlar her tur tam snapshot’a göre yaklaşık %5,36. Ham gecikme ve bellek ölçümleri JSON dosyalarında. |

Canlı motor ve taşıma sınırları `BLOCKERS.md` dosyasında. ZIP üçüncü taraf motor ikilileri, oyun verileri, hesaplar ve çalışma ortamı bağımlılık önbellekleri içermez.
