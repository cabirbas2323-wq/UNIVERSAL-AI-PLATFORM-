# Stage 3 · Pair bağlantı tanısı

Bu ara dilimde ana pair Mesajlaşma ekranına seçili WebRTC ICE yolunun kaba tanısı eklendi. Hazır bağlantıda yalnız `Doğrudan P2P yolu doğrulandı`, `TURN rölesi doğrulandı (TLS/TCP/UDP)` veya browser'ın seçili yol raporu yoksa `Bağlantı yolu doğrulanamadı` gösterilir. URL, host/IP, kullanıcı adı ve TURN parolası UI özeti/diagnostic helper tarafından yansıtılmaz. Bu özet ağ erişimini doğrulamaz; yalnız SDK'nın hazır bağlantı sırasında döndürdüğü ve sanitize edilen selected candidate pair kaydını gösterir.

Node 22.13.0 ve 24.22.3 ile `npm run check`, `npm run build`, `node --check public/messages.js`, tam test paketi (her iki Node sürümünde **522/522**) ve offline smoke geçti. Stage 2'nin önceki 521/521 kayıtları ayrıca korunur. Chromium görünürlük turu bu helper değişikliği için yeniden çalıştırılmadı. Gerçek remote device/WAN ve TURN route doğrulanmadı.

Bu değişiklik mevcut pair controller'ın `getSelectedIcePath()` sanitizer'ını kullandığı için yalnız bilgi sunar; bağlantı/permission davranışını değiştirmez. Yeni commit, tree, branch ve artifact hash'leri stage 3 teslim manifestinde yer alır.
