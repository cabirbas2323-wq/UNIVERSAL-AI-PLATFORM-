# Universal AI Platform oyun adaptörü teslimi

Bu teslim Minecraft Bedrock Script API için bir gözlem yayıncısı, yerel UAP adaptörü, çalıştırılabilir fixture ve Türkçe entegrasyon rehberi içerir. Godot 2B/3B sözleşmesi incelendi ve V2 dünya geometrisi sözleşmesi kullanıldı. Mevcut dosyalarda değişiklik bulunmuyor.

## Taban ve uygulama

- Library kaynağı `UAP-Dec27-2000-Checkpoint.zip`, sürüm 1. SHA-256 `ec4b6eb2b5a5d62555b77d19420e34aad82b61d322e9f44c60fed85a657d4cd0`. Kaynak manifestindeki 156 dosyanın tümü doğrulandı.
- İzole çalışma ağacı `[local path]`. Yama ayrıca `[local path]` dizinindeki temiz kopyaya uygulandı ve eklenen dört dosya bayt düzeyinde karşılaştırıldı.
- ZIP'i ayrı bir dizine açın. Checkpoint'in `UAP-Source` kökünde `git apply --check /mutlak/yol/UAP-Sol-GameAdapters.patch` ve `git apply /mutlak/yol/UAP-Sol-GameAdapters.patch` çalıştırın. Rehber `integrations/minecraft-bedrock/README.tr.md` altında eklenir.

## Eklenen dosyalar

- `integrations/minecraft-bedrock/publisher.mjs` açık referanslar, boyut ve paylaşım kapsamı, dünya AABB'si, hareket ve oyun tarafından bildirilen çarpışma olayları.
- `src/adapters/minecraft-bedrock.ts` sınırlı satır okuyucusu ve ortak 3B oyun adaptörü bağlantısı.
- `scripts/minecraft-bedrock-smoke.mjs` izin iptali, oda sınırı, zaman/tick doğrulaması, gizlilik, geometri, olaylar ve örnek boyutu testleri.
- `integrations/minecraft-bedrock/README.tr.md` oyun ve host bağlantısı, doğrulama ve sınırlar.

## Test kanıtı ve açık kalanlar

- `verification/node24.log` ve `verification/node22.log` sürüm, tip kontrolü, derleme, dört Bedrock simülasyon testi ve mevcut test takımını kaydeder.
- `verification/godot.log` gerçek Godot 4.7.2 headless 2B ve 3B regresyonlarını, her biri yedi örnekle kaydeder.
- `verification/patch-apply.log` temiz checkpoint'e yama uygulamasını, `verification/checkpoint-manifest.log` kaynak bütünlüğünü kaydeder.
- Bedrock Dedicated Server veya Unity kurulu değildi. Bedrock canlı sunucu kurulumu için kullanıcı tarafından kabul edilen Minecraft lisans koşulları gerekir. Bedrock fixture simülasyonudur. Gerçek oyun, istemci, cihazlar arası aktarım ve kullanıcı izinlerinin oyun içinde yapılandırılması denenmedi. Unity için doğrulanabilir motor ortamı bulunmadığından bu teslim yalnız Bedrock adaptörünü içerir.
