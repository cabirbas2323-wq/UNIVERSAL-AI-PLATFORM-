# Universal AI Platform — 27 Aralık 2026 yerel checkpoint

Tam kaynak UAP-Source/ içinde. CHECKPOINT.md geliştirme döngülerini, BLOCKERS.md çözülemeyen konuları, verification/ gerçek test kayıtlarını içerir. Önceki gece yarısı kaynağına uygulanabilen kümülatif yama UAP-Dec27-Noon-from-Midnight.patch.

Node >=22.13, Bun 1.5.0: `bun install --frozen-lockfile`, ardından `node scripts/verify-local.mjs` (Linux/WSL). İsteğe bağlı genişletilmiş gerçek yerel Chromium, Godot ve workerd fixture ayrıntıları UAP-Source/docs/LOCAL_VERIFICATION_TR.md.

280/280 test her iki Linux Node sürümünde geçti; 50 eşzamanlı sahte ACP süreci ve 7 yerel smoke başarılı. Gerçek hesaplar, fiziksel cihazlar arası WAN/TURN, canlı Cloudflare ve Windows doğrulanmadı. GitHub ana dalına push, merge veya deploy yapılmadı.
