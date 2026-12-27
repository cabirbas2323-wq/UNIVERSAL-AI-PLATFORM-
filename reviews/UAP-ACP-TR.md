# Universal AI Platform | Model sağlayıcıları ve ACP

**Karar önerisi** — Üç sağlayıcının ortak ACP uygulamasını koruyun. İlk değişiklikte iptal sırasını, olayların oturuma bağlanmasını ve kapanış temizliğini testlerle güvenceye alın. Ardından HTTP katmanını sağlayıcıdan bağımsız bir arayüze taşıyın. Üç profilin aynı sahte ajanla çalışması gerçek modellerin uyumluluğunu kanıtlamaz.

## Kapsam ve deney

[PR #11 için incelenen kaynak](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/tree/73b8b7e8d230779bcbc7fb339fd416b3abb89dab) · plan/initial-implementation-roadmap · 73b8b7e8d230779bcbc7fb339fd416b3abb89dab. Klonun HEAD değeri istenen sürümle eşleşti. Karşılaştırmada origin/main e74e78608a1311b63276fe8fe7e588b2bafc25e3 sürümündeki src/adapters/acp.ts süreç başlatmayı taklit ediyor. Aşağıdaki bulgular PR sürümüne aittir.

Linux ve Node 24.22.3 üzerinde ayrı bir git archive kopyası kullandım. Kilit dosyası olmadığı için npm ci çalışmadı. Bağımlılıkları bu kopyada npm install --ignore-scripts --no-audit --no-fund ile ağdan kurdum. Klonda git status --short boş kaldı.

- NODE_ENV=test ve boş HOME ile node --import tsx --test src/tests/acp.test.ts çalıştırdım. **6/6 geçti**. Geçersiz sağlayıcı, bağımsız süreçler ve olaylar, izinler, beklenmeyen çıkış, satır sonsuz büyüdüğünde durdurma ve çalışma dizini sınırı kapsanıyor. Test yardımcısı yalnız gemini profilini değiştiriyor (satır 15–33).
- Ayrıca src/server.ts içindeki Express app nesnesini 127.0.0.1 üzerinde geçici portta, bellek deposuyla açtım. Ortamı env -i ile temizledim. PATH yalnız Node ve src/tests/fixtures/fake-acp-agent.mjs dosyasının üç çalıştırılabilir kopyasını içerdi. GET /api/acp/providers 200 döndü. user_owner ile varsayılan odada her profil için POST /api/acp/sessions, ardından aynı kimlikle /prompt, GET /events ve POST /stop çağırdım.

| Profil | Kaynaktaki komut | Açılış | “merhaba” yanıtı | Olay | Kapanış |
|---|---|---|---|---|---|
| Claude | claude-agent-acp | 201 ready | 200 fake reply: merhaba | 200, 1 | 200 stopped |
| Codex | codex-acp | 201 ready | 200 fake reply: merhaba | 200, 1 | 200 stopped |
| Gemini | gemini --acp | 201 ready | 200 fake reply: merhaba | 200, 1 | 200 stopped |

HTTP deneyi yönlendirmeyi ve stdio alışverişini doğruladı. Sahte ajan komut bayraklarını doğrulamıyor. Gerçek CLI kurulumu, hesap, kota, model kalitesi, Windows, üretim kimlik doğrulaması, kalıcı depo, tarayıcı ve tam test paketi denenmedi. Test sırasında ağ işletim sistemi düzeyinde kapatılmadı. Canlı sağlayıcı ve anahtar kullanılmadı.

## Mevcut davranış

Aşağıdaki satırlar [src/adapters/acp.ts](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/blob/73b8b7e8d230779bcbc7fb339fd416b3abb89dab/src/adapters/acp.ts) dosyasındadır.

- **33–75, 183–241.** Codex ve Claude ayrı ACP köprüleri, Gemini kendi CLI komutunu kullanıyor. Ortak PATH ve HOME yanında Codex için OPENAI_API_KEY ve CODEX_HOME, Claude için ANTHROPIC_API_KEY ve CLAUDE_CONFIG_DIR, Gemini için GEMINI_API_KEY ve Google yapılandırması gibi izinli değişkenler aktarılabiliyor. POSIX kabuksuz, Windows sabit komutla cmd.exe üzerinden çalışıyor. HOME aktarımı nedeniyle testte yalnız anahtarları silmek yeterli olmayabilir.
- **298–357, 600–773.** Oturum başına ayrı süreç açılıyor. initialize yalnız protokol 1 kontrolü yapıyor, clientCapabilities boş. agentCapabilities ve agentInfo saklanmıyor. session/new için cwd ve boş mcpServers gönderiliyor. Her iki RPC için ayrı ayrı 30 saniye varsayılıyor. Sahip READY durumunda tek metin gönderebiliyor. BUSY sırasında ikinci istek çakışma yaratıyor. Varsayılan istem süresi 10 dakika. Başlatma hatası 503, istem hatası genellikle 502. Başarıda stopReason ve birleştirilmiş metin geliyor.
- **803–862, 923–1023.** Son 200 güncelleme bellekte tutuluyor. since_sequence değerinden büyük kayıtlar dönüyor. Süreç kaydı silinince geçmiş boşalıyor. Yalnız agent_message_chunk metni yanıta ekleniyor, 100.000 karakterde kesiliyor. İzinler ACP oturumu ve sahibiyle eşleştiriliyor. Yalnız allow_once ve reject_once sunuluyor. null seçim, uygun seçenek yokluğu veya 120 saniye bekleme cancelled üretiyor.
- **src/server.ts 684–748.** Sağlayıcı listesi sabit komut kataloğu. Kurulum ve kimlik doğrulama durumu bilinmiyor. Varsayılan Gemini. Olay ve izin sorgulama ayrı HTTP çağrıları. İstem iptali için bağımsız uç yok.

## Öncelik sırası ve kabul ölçütleri

**P0 — İptal ve kapanış.** Satır 367–368 önce stopping=true yapıyor. cancel tarafından çağrılan notify aynı bayrakta geri dönüyor (471–478). Böylece stop yolu session/cancel yazmadan süreci sonlandırabiliyor. HTTP 200 stopped, bildirimin ulaştığını göstermiyor. Bu çıkarım koddan yapıldı. src/server.ts 880–884 kapanışta yalnız MCP stopAll çağırıyor. Aktif turda önce yeni istemleri engelleyin, izinleri iptal edin, yazma kanalı açıkken iptal bildirimini bir kez gönderin. Asıl prompt sonucunu sınırlı süre bekleyin. Yanıt gelmezse süreci kapatın. Sunucu kapanışında tüm ACP oturumlarını da bekleyin. Test ajanın aldığı yöntemleri kaydetsin. İptal EOF öncesinde görülmeli, ikinci stop etkisiz kalmalı, açık süreç ve zamanlayıcı sayısı sıfıra inmeli.

**P0 — Olay doğruluğu.** 551–554 güncellemeyi params.sessionId kontrolü olmadan iletiyor. İzinlerdeki 949–955 kontrolünü burada da uygulayın. Süreç başına tek oturum ayrımı mevcut. Yanlış etiketlenmiş güncellemenin yanıta karışması koddan görülen risk. Başka kimlikli bir parça ne metne ne olay listesine girmeli. JSON ayrıştırmasından sonra 529 öncesinde nesne şemasını doğrulayın. Geçerli JSON olan null da kontrollü protokol hatası üretmeli.

**P1 — Hatalar ve gözlemlenebilirlik.** stderr atılıyor ancak 529–549, 692–698 ve 766–769 üzerinden RPC hata metni HTTP yanıtına taşınabiliyor. Sabit hata kodu ve izleme kimliği döndürün. Ham veriyi varsayılan olarak kaydetmeyin. Zaman aşımında aşamayı belirtin. Olay geçmişi taşınca ilk mevcut sıra ve gap, metin kesilince truncated döndürün. Sahte hassas işaretçi HTTP çıktısında ve günlükte bulunmamalı.

## Önerilen sözleşme (yalnız tasarım)

~~~ts
type Context = { signal: AbortSignal, deadlineMs: number }
type Support = "yes" | "no" | "unknown"
type Caps = Record<"text" | "image" | "resume" | "tools" | "cancel", Support>
type EventItem = { sessionId: string, turnId: string, seq: number,
  kind: "text" | "tool" | "permission" | "done" | "error", data: unknown }
interface ProviderAdapter {
  describe(): { id: string, transport: string }
  open(workspace: string, ctx: Context): Promise<ProviderSession>
}
interface ProviderSession {
  capabilities(): Caps
  run(turnId: string, text: string, ctx: Context): AsyncIterable<EventItem>
  decide(permissionId: string, optionId: string | null): Promise<void>
  cancel(turnId: string): Promise<void>
  close(): Promise<void>
}
~~~

Kayıt defteri güvenilir profil kimliğinden adaptör üretir. describe yan etkisizdir. open içinde initialize ve session/new sonuçlarını ayrıştırın. Bildirilmeyen isteğe bağlı özellikleri unknown tutun. Örneğin mevcut sahte ajan loadSession=false bildiriyor, dolayısıyla resume=no. Desteklenmeyen görsel isteğini süreç çağrısından önce reddedin. Sağlayıcı adından yetenek çıkarmayın. Kimlik doğrulama gereksinimini yeteneklerden ayrı AUTH_REQUIRED olarak bildirin.

Platform yöneticisi oda ve sahip kontrolünü, dizin çözümlemeyi, olay sırasını ve izin politikasını korusun. Adaptör RPC kimliklerini ve süreçleri yönetsin. Mevcut HTTP prompt yanıtını akışı tüketerek üretin. Yeni iptal uç noktası oturum ve tur kimliğiyle çalışsın. Her tur yalnız bir done veya error ile bitsin. Geçerli iptal sonucu gelirse READY, belirsiz sonuçta FAILED ve kapatma uygulayın. Önceki turdan güncellemeler ayrıştırılamıyorsa yeni tur için aynı süreci kullanmayın. Araç etkileri olabileceği için istemi otomatik tekrarlamayın.

## Tamamen çevrimdışı doğrulama planı

1. **Hazırlık.** Ayrı hazırlık aşamasında sürümleri kilitleyip Node ve bağımlılıkları imaja alın. Testte harici ağı kapatın, yalnız loopback kullanın. Geçici HOME, çalışma alanı ve temiz ortam oluşturun. Üç profili de açıkça enjekte edin. Eksik sahte profil gerçek komuta düşmeden testi durdursun. Mevcut 618–619 varsayılan komuta dönebiliyor.
2. **Birim.** Sahte saat ve bellek içi çift yönlü taşıma kullanın. Tek mutlak son tarih üzerinden her aşamaya kalan süreyi verin. İzin bekleme süresi kalan tur süresini aşmasın. Geç gelen RPC yanıtını yok sayın. Yarışlarda tek nihai olay ve sıfır bekleyen kayıt doğrulayın.
3. **Süreç.** Mevcut .mjs ajanına senaryo seçimi eklemeyi planlayın. Giriş yöntemleri ve kimlikleri kaydedilsin, içerik kaydedilmesin. Üç profilde aynı sözleşme testlerini çalıştırın. Ayrı testte Gemini için --acp, diğerleri için boş argüman doğrulayın.
4. **HTTP.** app oluşturucusuna yönetici enjekte edin. Yukarıdaki duman testini tekrarlayın. İzinli senaryoda prompt isteğini beklemeye alın, ikinci bağlantıdan permissions sorgulayın, karar gönderin ve ilk yanıtı doğrulayın.

| Sahte senaryo | Beklenen sonuç |
|---|---|
| Eksik komut, yanlış sürüm, boş sessionId, initialize sessiz | Sırasıyla UNAVAILABLE, PROTOCOL, PROTOCOL, TIMEOUT. READY ve artık süreç yok |
| Bölünmüş UTF-8, tek okumada iki satır, 201 olay | Metin sıralı, son 200 kayıt ve kayıp göstergesi |
| İkinci eşzamanlı istem, geç eski iptal | Çakışma, yeni tur etkilenmez |
| Yabancı kullanıcı, geçersiz seçenek, kalıcı izin, tekrar karar | Yetkisiz karar uygulanmaz, yalnız geçerli tek kullanımlık seçenek bir kez işlenir |
| İzin beklerken zaman aşımı veya stop | İzin bir kez cancelled, bekleyen liste boş |
| Süreç çökmesi, bozuk JSON, aşırı çıktı, iptali yok sayma | Kontrollü hata, sınırlı kapanış, olay akışı sona erer |

Bu matris önerilen kabul testleridir. Yürütülen kontroller ilk bölümde ayrılmıştır.
