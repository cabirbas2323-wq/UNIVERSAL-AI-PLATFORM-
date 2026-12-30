# Başlatılmamış yerel AI oturumu adını düzenleme

Bu özellik yalnızca yerel oturum kaydının görünen adını değiştirir. Yeni bir ajan oluşturmaz, AI hesabına erişmez, sağlayıcıya komut göndermez, oturumun durumunu veya mesajlaşma iznini değiştirmez. Aktif, bağlanan, başarısız ve durdurulmuş oturumlar bu ilk güvenli sürümde düzenlenemez. Bir oturumun sahibi kendi **başlatılmamış (`created`)** kaydını düzenleyebilir; oda ve çalışma alanında owner/editor yetkileri gerekir. Oda sahibi başka bir kullanıcının özel oturum adını değiştiremez.

## Yerel HTTP sözleşmesi

Her iki yol da mevcut yerel kimlik doğrulamasını kullanır. Oda ve oturum kimlikleri tam ve kanonik olmalıdır; başka kapsam veya query parametresi kabul edilmez.

- `GET /api/rooms/:roomId/sessions/:sessionId/label`: güncel tam kapsam, ad ve değişiklik zamanını alır.
- `PATCH /api/rooms/:roomId/sessions/:sessionId/label`: yalnızca `{"expectedLabel":"Önceki ad","expectedUpdatedAt":"2026-01-01T00:00:00.000Z","label":"Yeni ad"}` biçimindeki tam JSON gövdesini kabul eder. İlk iki alan hemen önceki GET yanıtından aynen alınmalıdır.

200 yanıtı her iki durumda da `{"roomId":"...","sessionId":"...","label":"...","updatedAt":"..."}` biçimindedir. `Cache-Control: no-store` kullanılır. Yeni ad boş olamaz, 120 UTF-16 kod birimini aşamaz; çevre boşlukları temizlenir, kontrol ve yanıltıcı yön karakterleri reddedilir. JSON gövdesi 2 KiB ile sınırlanır, geçersiz UTF-8, yinelenen alan adları (kaçış karakteriyle gizlenenler dahil) ve bilinmeyen alanlar reddedilir. Bu yol kendi doğrulanmış yerel Bearer'ını veya fingerprint'ini metadata içinde saklamaz/yankılamaz; genel bir gizli-bilgi tarayıcısı değildir. Adlara parola, hesap numarası veya özel konuşma eklemeyin.

Eski ad ve değişiklik zamanı eşleşmiyorsa 409 döner. Değişiklik yoksa aynı kayıt döner; gerçek ad değişikliğinde zaman önceki ad değişikliğinden kesinlikle ileridir. Bu karşılaştırma mevcut kayıt görünümünü korur; ayrı bir evrensel işlem revizyonu veya tüm yaşam döngüsü değişikliklerinin geçmişi değildir. Bir değişiklikten sonra, eski adı geri yazmak için güncel kaydı alıp aynı işlemi yapabilirsiniz.

## Yetki ve doğrulama

- Erişim yetkisi yoksa 403; yetkili oda içinde başka oturum sahibine ait, bulunmayan veya başka odadaki kimlik ayırt edilmeksizin 404.
- Başlatılmamış olmayan oturumlar veya güncel olmayan metadata 409.
- Geçersiz metin/şekil 400, fazla büyük gövde 413.
- SQLite yalnızca hedef oturumun ad/zaman sütunlarını günceller; önceki tam kayıt eşleşmeli ve aynı işlem sonunda yeni tam kayıt doğrulanmalıdır. Başarısız kayıt/okuma 503 döndürür, bellek durumunu veya ilgisiz yetkileri değiştirmez. Şema migrasyonu gerekmez.

Güncellemeyi otomatik tekrarlamayın. Yanıt kaybolursa önce GET ile güncel kaydı inceleyin; ad eski değerindeyse bile yeni bir açık işlem olmadan tekrar yazmayın. Gözlemlenen ad değişikliği yalnızca yerel metadata değişikliğini gösterir; AI sağlayıcısında veya diğer cihazlarda değişiklik yapıldığı anlamına gelmez.

Bu sürüm sadece backend ve doğrulamadır. Dashboard ve typed SDK bağlantısı ayrı iş olarak yapılabilir. Sağlayıcı hesabı, canlı Cloudflare veya WAN bağlantısı kullanılmaz.

## Kullanıcı arayüzü

Odalar → alt oda yönetimi → AI ile Canlı İletişim bölümünden yerel AI kaydını
seçip **AI etiketini düzenle** düğmesine basın. Aynı düğme oda işlem menüsünde
de bulunur. Başlatılmamış, kendinize ait kayıt ve hem ana alan hem oda yazma
yetkisi gerekir. Diğer kullanıcıların kayıtları, görüntüleyiciler ve çalışan
veya bitmiş oturumlar için işlem devre dışıdır.

Form önce güncel etiketi okur, boş/değişmemiş ve güvenli olmayan girişleri
göndermez. Kaydet'e basınca bir PATCH; sonra bağımsız GET yapılır. Eşleşen
yanıt/güncel kayıt yoksa bunu başarı olarak göstermez. Ağ cevabı kaybolursa
otomatik tekrar yapılmaz; **Güncel etiketi oku** ile yerel durum ayrı
doğrulanır. Eski snapshot hâlâ gözlenirse aynı sayfadaki belirsiz işlem
otomatik açılmaz. Bu koruma tarayıcı belleğindedir, kalıcı sunucu işlem
defteri değildir.

Gerçek yerel Chromium geliştirme testi:
```sh
npm run build
UAP_RTC_LOOPBACK=1 PLAYWRIGHT_MODULE=/absolute/trusted/playwright/index.mjs CHROMIUM_EXECUTABLE_PATH=/absolute/chromium node scripts/dashboard-agent-label-smoke.mjs
```

Test sentetik yerel kimliklerle çalışır; gerçek AI hesabı veya sağlayıcı
süreci başlatmaz.

Programatik istemci için [yerel SDK rehberine](SESSION_LABEL_SDK_TR.md) bakın.
