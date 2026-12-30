# Universal AI Platform SDK giriş noktaları
Projenin amacı yeni bir AI modeli ya da merkezi planner yapmak değildir. Kullanıcının bağlı AI'sı, sahip olduğu açık yetkilerle oda/ajan/araç ve ortam mekanizmalarını çağırır.

## Kur ve doğrula
Depo kökünde:

```sh
bun install --frozen-lockfile
npm run build
node scripts/sdk-entrypoints-smoke.mjs
npm test
```

Bu geliştirme paketi özel (private) yerel Node.js paketidir. npm registry'ye yayımlanmamıştır. Derleme JavaScript ve TypeScript `.d.ts` bildirimlerini üretir. Kaynak kopyası içinde package self-reference ile iki subpath kullanılabilir.

```ts
import { LocalRoomClient, createStructuralContextClient, guideStructuralContext } from "universal-ai-platform/sdk";
import { HostApplicationAdapter, StructuralContextSession, AdapterRegistry } from "universal-ai-platform/environment-sdk";
```

- [LocalRoomClient](LOCAL_ROOM_CLIENT_TR.md): oda kataloğu, seçili şablon, yerel oturumlar, ajan yapılandırmasını taşıma, handoff, MCP ve ACP çağrıları. Kullanıcı kimliği açık verilir. Her yan etkili yöntem ayrı çağrıdır; otomatik izin/oda/agent veya planner yok.
- [Context API ve TypeScript client](STRUCTURAL_CONTEXT_API_TR.md): yetkili observe/reset, seçili koordinat/delta/teşhis, hata ve scope kontrolü.
- [ACP sağlayıcı aday ön kontrolü](ACP_PROVIDER_PREFLIGHT_TR.md): yalnız açık, güvenilen host metadata callback’i ve yerel operatör yetkisi; PATH taraması, süreç, kurulum veya hesap doğrulaması yok.
- [Yerel eklenti bildirim kataloğu](PLUGIN_DESCRIPTORS_TR.md): MCP dışı açık host beyanları, salt-okuma önerileri, ayrı izin incelemesi; eklenti yükleme/çalıştırma yok.
- [Yapısal karar desteği](STRUCTURAL_CONTEXT_GUIDANCE_TR.md): kanıta dayalı nedenler; kullanıcının AI'sı sonraki adımı belirler.
- [HostApplicationAdapter](HOST_APPLICATION_SDK_TR.md), [oyun SDK](GAME_ENVIRONMENT_STREAM_TR.md): açık host-owned read-only reader ve izinler. Kullanıcının bilgisayarındaki uygulama/oyun gerçek erişimi henüz ayrı entegrasyon gerektirir.
- [Eylem sonucu doğrulaması](STRUCTURAL_ACTION_VERIFICATION_TR.md): host-only, ayrı izin, taze önce/sonra gözlem; komut göndermek başarı değildir.

Bu paketler mevcut yerel API ve host developer sözleşmelerini kullanır. Gerçek provider hesabı başlatmaz, görsel algılama modeli içermez, fiziksel cihazlar arası P2P veya canlı Cloudflare/TURN bağlantısı oluşturmaz. SDK kullanmadan önce local runtime ve seçili adaptör izinleri kurulmalıdır. Üretim kimlik doğrulaması ve OS izolasyonu tamamlanmamıştır.


## Browser-native peer SDK

universal-ai-platform/peer-sdk, açıkça sağlanan signaling sağlayıcısıyla
host-only, direct-preferred veya relay-only TLS TURN bağlantılarını kurmak için
tarayıcı ortamına uygun ayrı giriş noktasıdır. Paket import'u bağlantı açmaz,
otomatik STUN/TURN sunucusu kullanmaz; TURN credential yalnız host tarafından
açıkça sağlanır. Seçilen aday türleri ve yerel relay protokolü, adres veya
credential içermeyen anlık kanıt olarak döner. Aday seçimini tarayıcı yapar.
Ayrıntı ve gerçek yerel deney için PEER_BROWSER_SDK_TR.md'ye bakın. Doğrudan
seçim ve karma TLS relay kanıtı fiziksel WAN/NAT veya kesinti sonrası otomatik
yeniden bağlanma garantisi değildir.

### Yerel oda profili

`LocalRoomClient.getRoomProfile(roomId)` yalnız açıkça seçilen odanın adını,
açıklamasını ve revision değerini döndürür. Oda üyeleri okuyabilir.
`updateRoomProfile(roomId, { name, description, expectedRevision })`
önce güncel profili okur; sürüm değişmişse hiçbir PATCH göndermez
(`profile_conflict`). Sunucu güncel oda sahipliği ve workspace yazma
yetkisini tekrar denetler, yarışta HTTP 409 verebilir. Tek PATCH ve
bağımsız GET okuması aynı değişiklik/sürümle eşleşirse `verified`
döner. Değişmeyen profil sürümü artmaz. Diğer belirsiz sonuçlarda
`unknown`; otomatik tekrar veya başka odaya düşme yoktur.
Hesap anahtarı veya özel metin oda profiline eklenmemelidir; SDK kendi
Bearer/fingerprint yansımalarını reddeder. Bu yerel metadata yönetimidir,
AI planlama/oda seçimi ya da kullanıcılar arası paylaşım değildir.
