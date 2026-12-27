# Kalan engeller / doğrulanmayanlar (15.31 TRT)

- Windows/macOS gerçek masaüstü, gerçek Codex/Claude/Gemini hesapları, OS process sandbox ve üretim kimlik doğrulaması yok; gerçek 50 model yerine 50 mock ACP doğrulandı.
- Cloudflare canlı deployment/TLS/alarmlar/kota/maliyet, iki fiziksel cihaz WAN, NAT, gerçek TURN yok; öğlen yerel workerd ve Chromium WebRTC fixture'ları doğrulandı, bu ilk akşam turunda tekrar çalıştırılmadı.
- Godot 3B yerel opt-in geliştirici fixture'ı gerçek motorla çalıştı; kullanıcı oyunu, Roblox/Minecraft/Unity, kamera projeksiyonu, sürekli güvenli IPC ve oyun eylemleri doğrulanmadı. Görsel anlamlandırmayı kullanıcının AI'ı yapar; mevcut fallback ham ekran veya semantik çıktı aktarmıyor.
- Genel eylem yürütme, oda/ajan taşıma ve resume, gerçek sağlayıcı/multi-user kimlik izolasyonu, full-mesh oda UI, modern remote MCP ve plugin otomasyonu kısmi. GitHub ana dalına yazılmadı.

## 16.00 TRT
- Yeni sahip grup arayüzü en fazla 8 pair misafir; tam guest↔guest mesh, 50 gerçek model ya da üretim kimlik güvenliği değil. Bir üye çıkarıldığında owner-local geçmiş silinir; browser kapanışında pagehide temizliği best-effort, fiziksel bağlantı kopuşunda anında uzak kapanış garanti değil.
- Yerel gerçek workerd + gerçek iki RTC pair, sentetik HTTPS interception; gerçek Cloudflare dış DNS/TLS, WAN/NAT/TURN/iOS/Windows/hesap dağıtımı hâlâ yapılmadı. Operatör provision anahtarı her davet için manuel, public anonymous create/provisioning ve maliyet/retention politikası tamam değil.

## 17.00 TRT
- İptal API'si ACP notification ve özgün prompt cevabına dayalıdır; sağlayıcının gerçek iptal/geri alma davranışı ya da tüm alt araçların durduğunun kanıtı değildir. Provider notification yok sayabilir; mevcut timeout/stop gerekir. Gerçek hesaplar ve Windows doğrulanmadı. Dashboard'da henüz iptal düğmesi yok. Kalıcı provider native session/load ve resume hâlâ eksik.
- Sol'un bağımsız Bedrock/çok motorlu Goal çıktıları bu pakete entegre edilmedi; çakışmayı önlemek için ayrı tutulur.

## 18.00 TRT
- Dashboard iptal düğmesi artık yerel panelden başlatılan etkin istem için var. Farklı istemci/yeniden bağlanma sonrası native prompt id takibi ve provider resume yok. Gerçek AI hesaplarında iptal, alt süreçlerde rollback, Windows ve ekran okuyucu canlı testi doğrulanmadı.
- Sol'un 17.24 ayrı teslimi birleştirilmedi: Godot/Luanti fixture gerçek, Minecraft Java paketli, Bedrock/Unity/Roblox simülasyonları; gerçek Minecraft/Unity/Roblox oturumu yok.
