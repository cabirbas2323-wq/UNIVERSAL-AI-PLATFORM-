# Maliyetler, zorluklar ve çözümler

Tarih: 2026-12-24. Fiyat ve kotalar değişebilir; kurmadan önce tekrar kontrol edin.

## Seçilen bağlantı yönü (henüz kodlanmadı)

- WebRTC ile kullanıcılar arasında doğrudan bağlantı
- Cloudflare Workers üzerinde küçük bir tanıştırma servisi (ücretsiz plan: günde 100.000 istek, hesap toplamı)
- STUN: stun.cloudflare.com (ücretsiz)
- Yedek aktarma (TURN): ayda ilk 1.000 GB ücretsiz, sonrası 0,05 $/GB

## Para gerektirebilecekler

| Konu | Ne zaman | Çözüm |
|---|---|---|
| Yapay zekâ kullanımı | Her ajan çalıştığında | Kullanıcı kendi hesabını/anahtarını kullanır |
| Kota aşımı | Kullanım büyürse | İstek sınırı, yeniden denemede artan bekleme; gerekirse ücretli plan (en az 5 $/ay) |
| Alan adı | İsteğe bağlı | Başta ücretsiz workers.dev adresi |
| Mobil mağaza | Uygulama yayınlanırsa (Google tek seferlik 25 $, Apple yıllık 99 $) | Başta web arayüzü |
| Windows kod imzalama | İndirilebilir uygulamada "bilinmeyen yayıncı" uyarısı | Açık kaynak projelere ücretsiz imza programlarını (ör. SignPath) araştır |

## Parayla değil, işçilikle çözülecek zorluklar

1. **Güvenlik (en önemlisi):** Uzaktaki biri, oda sahibinin bilgisayarında çalışan ajana komut verebilir. Kimlik doğrulama, davet kodu süresi, rol bazlı izin ve riskli işlemlerde oda sahibi onayı gerekir.
2. **Kota kötüye kullanımı:** Hız sınırı ve kısa ömürlü TURN kimlik bilgileri. Gizli anahtarlar istemciye konmaz.
3. **Oda sahibi kapalıysa oda çalışmaz:** İlk sürümde kabul edilir; sonra isteğe bağlı sürekli açık bilgisayar.
4. **Doğrudan bağlantı her ağda kurulamaz:** TURN yedeği.
5. **Veri kaybı:** SQLite veritabanının düzenli yedeği.
6. **Test ve belgeler:** main dalında Python kodu ve testler TypeScript ile değiştirilmiş; README ve ROADMAP hâlâ eskiyi anlatıyor. TypeScript testleri ve CI yazılmalı.

## Henüz doğrulanmayanlar

- Cloudflare TURN için ödeme kartı istenip istenmediği
- Bir "katılma" işleminin kaç istek harcadığı (tahmin: yaklaşık 10)
- Ücretsiz kod imzalama programının başvuru koşulları

## Sağlayıcı şartları (2026-12-24 kontrolü, hukuki görüş değildir)

- Anthropic ve OpenAI tüketici şartları, hesabı veya giriş bilgisini başkasına kullandırmayı yasaklıyor.
- Google, Gemini CLI / Antigravity girişinin üçüncü taraf araçlarla kullanılmasını ihlal sayıyor; hesap askıya alınabiliyor.
- Sonuç: Oda sahibinin kişisel aboneliği başkalarına açılmayacak. Her katılımcı kendi ajanını kendi bilgisayarında ve kendi hesabıyla/API anahtarıyla çalıştırır; odada yalnızca mesaj ve sonuçlar paylaşılır.
- ACP adaptörünün abonelik girişiyle kullanımı her sağlayıcı için ayrıca doğrulanmalı.
- İncelenecek: OpenAI "Sign in with ChatGPT" (https://openai.com/policies/sign-in-with-chatgpt-terms/).

Kaynaklar:
- https://openai.com/api/policies/terms/
- https://assets.claude.com/43c13f51a6d9755341433f79cf63c966ed9200ea.pdf
- https://www.geminicli.com/docs/resources/tos-privacy

## KVKK

Kişisel veri işlenirse aydınlatma ve veri güvenliği yükümlülükleri doğar. VERBİS kaydından muaf olmak bunları kaldırmaz.
