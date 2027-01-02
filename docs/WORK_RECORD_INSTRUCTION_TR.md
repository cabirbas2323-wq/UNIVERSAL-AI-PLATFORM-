# Otomatik yerel çalışma kaydı talimatı

**Varsayılan kapalı.** Ayarlar → İstemler ve izinler → Otomatik çalışma kaydı talimatı. Yalnızca yerel platform sahibi kendi AI oturumları için etkinleştirebilir. Tercih yalnız bir aç/kapa değeridir; kalıcı yerel profilde mevcut veri dosyasının yanında ayrı küçük ayar meta verisi olarak saklanır. Geçici bellek modunda sunucu kapanınca sıfırlanır.

## Ne yapar?

- UAP, kullanıcı tarafından onaylanan bir sonraki ACP görev istemine kısa çalışma kaydı talimatını otomatik ekler. Sonraki istemlere de ekler; bağlanırken tek başına model çalıştırmaz, ek istek/kredi tüketen ayrı ajan veya zamanlayıcı başlatmaz.
- Kullanıcının kendi AI'sı izinli yerel çalışma alanında kısa bir not dosyası oluşturmayı, önemli işlemleri, kararları, hataları ve kaldığı noktayı kaydedip gerektiğinde tekrar okumayı üstlenir. UAP not dosyası oluşturmaz, içerik okumaz, güncellemez, silmez veya sunucuya göndermez.
- Her bağımsız ACP oturumu için farklı rastgele not anahtarı; UAP'nin mevcut, doğrulanmış sağlayıcı oturumu sürdürme yolunda aynı anahtar kullanılır. Sağlayıcı kendi alt ajanlarını oluşturursa talimatı devretmesi ve ayrı anahtar seçmesi istenir.
- Notlar kısadır; gizli bilgiler ve ilgisiz veriler yazılmamalı, notlar Git'e eklenmemeli veya paylaşılmamalıdır. Dosya erişimi yoksa AI bunu belirtir; yetkiyi genişletmez.
- Kapatınca önceki talimatı almış etkin oturumlara bir sonraki kullanıcı isteminde durdurma talimatı gönderilir. Mevcut notlar silinmez; devam eden bir sağlayıcı işlemine otomatik müdahale edilmez.
- Tercih kaydedildiği halde ağ yanıtı kaybolabilir. Böyle bir durumda kontrol belirsiz ve devre dışı görünür; ikinci yazma isteği otomatik gönderilmez. **Tercihi yeniden oku** ile gerçek açık/kapalı durum doğrulanır.

## Destek ve doğrulama sınırları

| Yol | Durum |
|---|---|
| UAP yerel ACP: Codex, Claude, Gemini ve isteğe bağlı Antigravity profilinin ortak `session/prompt` yolu | Talimat aktarımı desteklenir; gerçek hesap ve model davranışı doğrulanmadı. |
| Dashboard istemi, SDK ACP istemi, kullanıcının kabul ettiği ACP görev aktarımı | Aynı yetkili oturum yöneticisi üzerinden otomatik talimat. |
| UAP'deki bağımsız ikinci/üçüncü ACP oturumları | Ayrı rastgele anahtar ve ayrı talimat. |
| Bir sağlayıcının kendi dahili alt ajanları | Yalnızca aktarım talebi gönderilir. UAP dahili ajanların talimatı gerçekten aldı veya dosya oluşturdu diye garanti vermez; bu köprüde alt ajan başlatma protokolü yok. |
| Yapılandırma kaydı, yalnız mesajlaşma, MCP eklentileri, dış sohbetler veya başka cihazdaki AI | Otomatik aktarım yok. |

ACP talimatı bir görev istemiyle taşınır, değişmez sistem talimatı veya modelin uyacağına dair kanıt değildir. Kullanıcı kendi sağlayıcısının dosya izinlerini yönetir. Testler sahte ACP sürecinin gerçek stdio protokolünde aldığı metni, bağımsız oturum anahtarlarını, seçili kabul edilmiş görev aktarımını, ayar kapatma davranışını ve SDK yolunu kontrol eder; gerçek sağlayıcının yazdığı not dosyalarını veya iç alt ajanlarını kontrol etmez. Dört sağlayıcı kimliği de çevrimdışı stdio fixture ile ayrı ayrı doğrulanır; gerçek yerel sunucu yeniden başlatma testi aç/kapa tercihini ve yeni profilin varsayılan kapalı olmasını denetler. Aynı not anahtarı, yalnızca mevcut doğrulanmış ACP sürdürme akışında korunur; sunucu yeniden başlatıldığında eski sağlayıcı konuşmasını sürdürme garantisi yoktur.

Mevcut profil yedekleme SQLite veri dosyası içindir; ayrı ayar meta verisi ve AI'nın kendi notları yedeğe otomatik dahil edilmez. Yeni cihazda veya yeni profilde tercih varsayılan kapalıdır.
