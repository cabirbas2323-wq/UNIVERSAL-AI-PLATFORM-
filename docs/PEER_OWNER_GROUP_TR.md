# Çoklu eş: deneysel owner-local SDK

`BrowserOwnerPeerGroup` (`src/collaboration/peer-owner-group.ts`) v1 iki kişilik WebRTC/WebCrypto oda sözleşmesini değiştirmeden aynı oda sahibinin birbirinden **bağımsız ve ayrı davet sırlı** 1–8 eş bağlantısını yönetir. Bu sınır insan cihazı bağlantıları içindir, 50 yerel ajan kapasitesiyle aynı metrik değildir. Her eş kendi cihazı ve AI hesabını kullanır. Sinyalleşme sağlayıcısı sadece görüşmeyi kurar/kapatır; mesaj ve sonuçlar sinyalleşme servisine gitmez.

Bu aşama tam ortak grup iletişimi/mesh değildir. Sahip, açıkça seçtiği birden çok hazır eşe kendi mesajını ayrı şifreli kanallardan gönderebilir. Misafirin mesajı yalnız bağlı sahibine gelir; otomatik misafir-misafir relay veya diğer misafirlere hesap, özel konuşma ya da mesaj açılması yok. Misafir kimliği owner-local eş bağlantısının opak adıyla bağlanır; mesajdaki iddia kimliği değiştirmez. Gerçek kullanıcı kimliği/kimlik doğrulama ve ileri gizlilik için ayrı inceleme gerekir.

## Kullanım (host tarafı)
```ts
const group = new BrowserOwnerPeerGroup({
  maxMembers: 3,
  roomOptions: { rtcConfig: { iceServers: [] } },
  onGuestMessage: ({memberId, text}) => {
    // Sadece yerel sahibin izinli ekranına iletin; otomatik relay yok.
  }
});
const invite = await group.invite("local-peer-a", signalingForPeerA);
// Daveti yalnız seçilmiş kişiye verin. group.list() gizli davetleri içermez.
// Her peer için yeni tek seferlik signaling create/provision çağrısı gerekir.
// Hazır üye için:
const results = await group.send(["local-peer-a"], "Merhaba");
// Yetki kaldırma:
await group.remove("local-peer-a");
// Sahip ayrılınca:
await group.close();
```

Her gönderim çağrısı açık, tekil hedef listesi ister; durumlar: transport_accepted (yerel taşıma kabulü, uzak teslim kanıtı değil), not_ready, busy, failed, closed. Kısmi sonucu saklamaz veya otomatik tekrar göndermez. Aynı eşte paralel şifreleme yoktur. Ayrılma/iptal yalnız seçilen eşin transport/mailbox'ını kapatır; sahip kapanınca tüm eşler geçersiz kılınır, gecikmiş davet sonuçları kapanır. Close hatası olursa yerel grup kapanmış kalır ve doğrulanamayan cleanup hatası döner. Kapalı veya bağlanmamış eşten yeni mesaj aktarılmaz.

## Gerçek yerel test (opsiyonel)
```sh
npm run build
PLAYWRIGHT_MODULE=/mutlak/playwright/index.mjs \
CHROMIUM_EXECUTABLE_PATH=/mutlak/chromium \
UAP_RTC_LOOPBACK=1 node scripts/peer-owner-group-live-smoke.mjs
```
Sadece izole loopback test ortamında, güvenilir Chromium (sandbox açık) ve sentetik medya aygıtıyla (gerçek medya yok): 4 ayrı tarayıcı bağlamı, 3 bağımsız RTCDataChannel/WebCrypto çifti, owner fanout, guest-private mesaj, tek eş yetki kaldırma, sahibin tamamını kapatması, yalnız SDP sinyalleşmesi. WAN, NAT, TURN, ayrı fiziksel cihazlar, Cloudflare canlı deployment, grup mesh/üyelik kriptosu ve dashboard yönetimi henüz doğrulanmadı. Normal proje bağımlılığına Chromium eklenmedi.
