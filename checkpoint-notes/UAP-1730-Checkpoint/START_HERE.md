# Universal AI Platform — 26 Aralık 17.30 teslimi

**Bu bir geliştirme prototipi, nihai platform değildir.** Ayrı bir yerel kopya; GitHub'a push/merge/deploy yapılmadı, mevcut Codex çalışmalarına müdahale edilmedi.

## Dosyalar
- UAP-Source/: 119 tam kaynak dosyası.
- UAP-1730-from-noon.patch: önceki öğlen UAP-Noon-Checkpoint.zip içindeki UAP-Source kaynak ağacına göre 80 dosyalık artımlı yama.
- UAP-1730-from-PR11.patch: PR #11'in tam 73b8b7e8d230779bcbc7fb339fd416b3abb89dab tabanına göre 98 dosyalık birikimli yama. Farklı main/başka Codex dalına doğrudan uygulamayın.
- CHECKPOINT.md, BLOCKERS.md, verification/: değişiklikler, çalışma sınırları ve gerçek test logları.

## Çalıştırma (yeni klasörde)
Bun 1.5.0 ve Node 22.13+ gerekir. Linux Node 22.13.0 ve Node 24.24.0 üzerinde temiz kurulumdan ayrı ayrı 219/219 test / derleme / 6/6 offline demo geçti.
```sh
cd UAP-Source
bun install --frozen-lockfile
npm run check
node --import tsx --test src/tests/*.test.ts
npm run build
npm run smoke
```
Offline smoke Linux/WSL'de geçici SQLite ile sadece sahte sağlayıcıları kullanır; Windows native smoke yok. İsteğe bağlı fixture yük testi: derlemeden sonra node scripts/acp-load-smoke.mjs --sessions=50 (4,12,25,50 desteklenir, yeterli RAM gerekir). 50 canlı sahte süreç ve temiz kapanış iki runtime'da doğrulandı; gerçek modeller değil.

### Yerel panel
- Güvenilir localhost geliştirme için: Linux UAP_ENABLE_INSECURE_DEV_AUTH=true npm run start; Windows PowerShell: $env:UAP_ENABLE_INSECURE_DEV_AUTH="true"; npm run start. Bu kip kimlik taklidini engellemez; gerçek kullanıcı ağına açmayın.
- Daha güçlü yerel token kipi için docs/LOCAL_BEARER_IDENTITY_TR.md; dev-auth true olmamalıdır.
- http://127.0.0.1:3000: panel. Hazır odalar, MCP araç önerileri, yetkili ortam bağlamı. http://127.0.0.1:3000/peer-room ayrı deneysel P2P ekranı; Cloudflare endpoint'i deploy edilmeden gerçek cihazlar arası işe hazır değildir.
- docs/PROJECT_VISION_TR.md: kullanıcının tam sekiz bölümlük hedefi, P2P şartları ve son durum. README'den tüm modüllere bağlantı vardır.
- docs/CLOUDFLARE_SIGNALING_TR.md ve wrangler.example.toml: **sinyalleşme pilotu örneği**, etkin değil, hiçbir gerçek Cloudflare hesabı/anahtar/dağıtım yok.
- docs/SQLITE_SNAPSHOT_TR.md: yalnız yeni dosyaya doğrulanan yerel yedek ve restore; yedek hassas mesajlar içerebilir.

Üretim ve ağ güvenliği, gerçek cihaz/WebRTC/TURN/Cloudflare, gerçek hesap ve Windows testleri, oyun/visual adapter, kapsamlı otomatik oda yönetimi açık. Yerel test sonuçlarını üretim kapasitesi veya tüm nihai proje tamamlandı diye yorumlamayın.

## Codex'in başka yerel dalıyla güvenli birleştirme

Codex'teki şu anki entegrasyon dalı (ör. uap/integration / 62431c3) bu teslimde erişilebilir değildi. Bu paket o dalın üzerine test edilmedi. İki paketteki gelişmeleri kaybetmemek için **doğrudan main'e yama uygulamayın**, iki farklı yamayı peş peşe kullanmayın ve başka Codex'in çalışan kopyasında işlem yapmayın.

Codex'e bu ZIP'i verip aşağıdaki görevi tek başına yeni bir yerel çalışma kopyasında yaptırabilirsiniz:

1. Repo'nun mevcut durumunu ve kayıtlı son commit'i doğrula, değişiklikler varsa çalışan kopyayı değiştirme.
2. Yalnız öğlen paketi kaynakları birebir mevcutsa artımlı UAP-1730-from-noon.patch'i seç. PR #11'in tam 73b8b7e8d230779bcbc7fb339fd416b3abb89dab kaynak kopyasıysa birikimli UAP-1730-from-PR11.patch'i seç. İkisi alternatif yoldur.
3. Seçilen yamayı yeni, izole temiz kopyada önce git apply --check ile doğrula. Başka tabana uygulanamıyorsa körlemesine --reject ile zorlamayı bırak, dosya değişiklikleri ve commit tabanını karşılaştır.
4. Mevcut Codex geliştirmeleriyle çakışmaları API sözleşmelerini ve testleri koruyarak ayrı bir entegrasyon dalı/kopyasında uzlaştır. Özellikle SQLite, kimlik, P2P ve server.ts değişikliklerini iki ayrı kaynaktan olduğu gibi üst üste uygulama.
5. Bun kilitli kurulum, TypeScript, tüm testler, derleme, offline demo ve isteğe bağlı 50 fake ACP yük testini yeni birleşik kopyada çalıştır. Sonuçlar yeni kopyaya aittir; bu paketin 219 testini yeni dal için otomatik başarılı varsayma.
6. Çakışma, başarısız test ve çözülemeyenleri ayrı raporla. Kullanıcı incelemeden ana dala push, merge veya deploy yok.

Bu dosya mevcut Codex dalına yapılmış bir entegrasyon değil, iki geliştirme kopyasını güvenli karşılaştırma talimatıdır.
