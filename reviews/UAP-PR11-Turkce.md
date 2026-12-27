# Universal AI Platform • İlk yerel deneme ve sorun giderme

**PR #11 · 0.2.0 · Windows PowerShell ve Linux Bash**

İlk hedefiniz tarayıcıda varsayılan odayı görmek ve isterseniz yeni bir oda kaydetmek. Bu adımlar için yapay zekâ hesabı, ücretli API anahtarı veya Python gerekmez. Platform kendi modelini sunmaz. Ana sayfa birkaç API isteğini deneyebileceğiniz küçük bir araçtır. Tam yönetim paneli ve P2P bağlantısı bu sürümde kullanılamaz.

> Yalnızca güvendiğiniz, kişisel bir bilgisayarda deneyin. Yerel kimliği isteği gönderen kişi seçebilir. Sunucuyu ağa açmayın, port yönlendirmesi yapmayın. Alt süreçler bilgisayarınızdaki kullanıcı hesabının yetkileriyle çalışır.

## 1. Doğru sürümü alın

[main README](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/blob/e74e78608a1311b63276fe8fe7e588b2bafc25e3/README.md) Python, pip, packages/ ve Playwright kurulumunu anlatıyor. [İncelenen PR sürümü](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/tree/73b8b7e8d230779bcbc7fb339fd416b3abb89dab) TypeScript, Node.js, Bun ve Chromium CDP kullanıyor. İki kurulumu karıştırmayın.

[Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/) (npm dahil, en az 22.13.0, tercihen 24) ve [Bun](https://bun.sh/) kurun. Yeni terminal açın. Aşağıdaki komutları sırayla çalıştırın. Bir komut hata verirse önce onu çözün.

~~~sh
git --version
node -v
npm -v
bun --version
git clone https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-.git uap-pr11
cd uap-pr11
git switch --detach 73b8b7e8d230779bcbc7fb339fd416b3abb89dab
git rev-parse HEAD
~~~

Son satırdaki çıktı yukarıdaki uzun kodla aynı olmalı. “Detached HEAD” burada normaldir. Böylece plan/initial-implementation-roadmap dalı ilerlese bile aynı sürümü denersiniz.

## 2. Kurun ve kontrol edin

package.json ile bun.lock dosyalarının bulunduğu klasörde kalın.

~~~sh
bun install --frozen-lockfile
npm run check
npm test
npm run build
~~~

Bun kilitli bağımlılıkları kurar. Sonraki komutlar sırasıyla tür denetimi, testler ve dist/ klasörüne derleme yapar. npm run lint de aynı tür denetimini çağırır. Kaynaklar package.json ve .github/workflows/ci.yml.

## 3. Sunucuyu başlatın

Yalnızca kullandığınız terminale uygun bloğu çalıştırın. .env.example örnek ayarları gösterir. Başlangıç komutları .env dosyasını otomatik yüklemez.

**Windows PowerShell**

~~~powershell
$env:HOST = "127.0.0.1"
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
npm run dev
~~~

**Linux Bash**

~~~bash
HOST=127.0.0.1 UAP_ENABLE_INSECURE_DEV_AUTH=true npm run dev
~~~

Terminal açık kalsın. Tarayıcıda [yerel ana sayfayı](http://127.0.0.1:3000/) açın. **Quick API Inspector** altında sırayla şu düğmeleri deneyin.

1. **GET /api/health** → status alanı ok, storage alanı normalde sqlite.
2. **GET /api/workspaces** → ws_default.
3. **GET /api/workspaces/ws_default/rooms** → room_default ve General Collaboration Room.

Sonuçlar düğmelerin altında görünür. **POST /api/acp/sessions** gerçek Gemini süreci başlatmayı dener. İlk denemede bu düğmeyi atlayın.

Durdurmak için ilk terminalde Ctrl+C kullanın. Derlenmiş sürüm için aynı ayarlarla npm run dev yerine npm start çalıştırın. Önce npm run build tamamlanmış olmalı. PowerShell ayarlarını sonlandırmak için terminali kapatabilirsiniz.

## 4. İsteğe bağlı olarak oda kaydedin

Sunucu açıkken ikinci terminalde aşağıdaki bloklardan birini kullanın. Her POST yeni bir oda oluşturur. GET ile listeyi kontrol edin.

**PowerShell**

~~~powershell
$url = "http://127.0.0.1:3000/api/workspaces/ws_default/rooms"
$h = @{"x-actor-user-id"="user_owner"}
Invoke-RestMethod -Uri $url -Headers $h -Method Post -ContentType "application/json" -Body '{"name":"Deneme"}'
(Invoke-RestMethod -Uri $url -Headers $h).rooms
~~~

**Bash**

~~~bash
url=http://127.0.0.1:3000/api/workspaces/ws_default/rooms
curl -H 'x-actor-user-id: user_owner' -H 'Content-Type: application/json' -d '{"name":"Deneme"}' "$url"
curl -H 'x-actor-user-id: user_owner' "$url"
~~~

Sunucuyu aynı klasörde yeniden başlatın ve listeyi tekrar okuyun. Deneme odası varsayılan SQLite dosyasında kalır. Ana sayfadaki “In-memory” ifadesine rağmen normal kayıt yolu ./data/universal-ai-platform.sqlite olur. UAP_DB_PATH ile dosya yolunu değiştirebilirsiniz. UAP_STORAGE=memory seçerseniz kayıtlar kapanışta kaybolur. Kaynaklar src/server.ts ve src/platform/sqlite.ts.

## 5. Yapay zekâ bağlamadan önce

GET /api/acp/providers desteklenen komutları gösterir. Kurulumu veya hesap erişimini sınamaz. Yalnız kullanacağınız sağlayıcıyı seçin. Aşağıdaki paketler docs/ACP_SETUP.md içindeki kurulum örnekleridir. Sağlayıcının oturum açma ve ücret koşullarını kontrol edin.

| Sağlayıcı | İsteğe bağlı kurulum | Sunucunun çağırdığı komut |
|---|---|---|
| Gemini | npm install -g @google/gemini-cli | gemini --acp |
| Codex | npm install -g @agentclientprotocol/codex-acp | codex-acp |
| Claude | npm install -g @agentclientprotocol/claude-agent-acp | claude-agent-acp |

Seçtiğiniz aracı aynı kullanıcı hesabıyla yapılandırın ve giriş yapın. Yeni terminalde örneğin PowerShell ile Get-Command codex-acp veya Bash ile command -v codex-acp kullanarak komutun bulunabildiğini kontrol edin. Sunucuyu yeniden başlatın. Anahtarları istek gövdesine veya paylaşılan günlük dosyasına yazmayın.

- POST /api/rooms/room_default/sessions yalnız oturum kaydı açar. Gerçek süreç için POST /api/acp/sessions kullanılır. Örnek gövde `{"roomId":"room_default","provider":"codex","label":"Deneme"}`. Aynı kimlik başlığını ve JSON içerik türünü kullanın.
- Dönen oturum kimliğini id yerine koyun. POST /api/acp/sessions/{id}/prompt için örnek gövde `{"text":"Merhaba"}`. GET ile aynı oturumun /events ve /permissions yollarına bakın. Yalnız tanıdığınız işlemlere tek seferlik izin verin. POST /api/acp/sessions/{id}/stop ile kapatın.
- UAP_WORKSPACE_ROOT varsayılan olarak ./workspaces olur. workingDirectory bunun altında göreli bir yol olmalı. Bu sınır işletim sistemi yalıtımı sağlamaz. Yeniden başlatma etkin ajanları sürdürmez. Kaynak src/adapters/acp.ts.

## Sorun giderme

| Belirti | İlk kontrol |
|---|---|
| npm.ps1 çalıştırılamıyor | PowerShell’de npm yerine npm.cmd kullanın. Örneğin npm.cmd run dev. |
| package.json bulunamıyor veya packages/ görünüyor | Klasörü ve git rev-parse HEAD çıktısını kontrol edin. |
| node:sqlite bulunamıyor | node -v ile sürümü kontrol edin. Node 24 kurduktan sonra terminali yeniden açın. |
| Bağlantı reddedildi veya port dolu | Terminaldeki adresi kontrol edin. PowerShell’de başlatmadan önce `$env:PORT="3107"` ayarlayın. Bash’te başlatma satırının başına `PORT=3107` ekleyin. Adreslerde de 3107 kullanın. |
| Sağlık başarılı ama çalışma alanı 401 | Hem geliştirme bayrağı hem açık kimlik gerekir. Adres çubuğu özel başlığı göndermez. Inspector düğmeleri user_owner başlığını ekler. |
| 403 | Kullanıcının ilgili oda veya çalışma alanındaki rolünü ve araç iznini kontrol edin. |
| Sunucu başlamıyor | HOST yerel olmalı. NODE_ENV=production engellenir. NODE_ENV=test dinleyiciyi başlatmaz. Yeni geliştirme terminali kullanın. |
| Masaüstü hedefleri 503 | Özellik varsayılan olarak kapalıdır. Gerekiyorsa docs/DESKTOP_TOUCHPOINT_SETUP.md üzerinden touchpoint-py 0.3.0 ve UAP_TOUCHPOINT_PYTHON ayarını hazırlayıp UAP_TOUCHPOINT_ENABLED=true ile yeniden başlatın. |
| Tarayıcı hedefleri yok | docs/BROWSER_OBSERVATION_SETUP.md içindeki yerel Chromium hata ayıklama adımlarını ve UAP_CHROME_CDP_URL değerini kontrol edin. Varsayılan http://127.0.0.1:9222 adresidir. |

Tarayıcı ve masaüstü gözlemcileri salt okunurdur. Yerel MCP desteği stdio ile sınırlıdır. Oda sahibi güvenilir sunucuyu yeniden başlatma sonrasında tekrar kaydeder. Araç çağrısı için oturum ve araç bazında izin gerekir. Windows MCP sunucuları için .cmd ve .bat kabul edilmez. Ayrıntılar docs/MCP_SETUP.md içinde.

## Doğrulama ve önerilen sıra

Linux’ta temiz bir kaynak kopyasında Node 24.22.3, npm 11.19.1 ve npx üzerinden Bun 1.5.0 kullanıldı. Kilitli kurulum, tür denetimi, 49/49 test ve derleme geçti. npm run dev ile ana sayfanın HTML’i, sağlık, çalışma alanları, odalar, sağlayıcı ve şablon listeleri HTTP üzerinden kontrol edildi. Kimliksiz çalışma alanı isteği 401, kapalı masaüstü 503 verdi. Eklenen Deneme odası aynı SQLite dosyasını açan npm start üzerinden 3107 portunda tekrar okundu.

Windows komutları, gerçek tarayıcı düğme tıklamaları, canlı CDP, Touchpoint, harici MCP sunucusu ve gerçek sağlayıcı hesapları bu incelemede denenmedi.

1. **Önce** yerel sağlık ve oda kontrollerini tamamlayın.
2. **Ardından** yeniden başlatıp kaydı doğrulayın. Windows’ta PowerShell komutlarını ayrıca sınayın.
3. **En son** ihtiyaç varsa tek bir sağlayıcıyı ayrı bir deneme klasöründe sınayın. Gerçek kimlik doğrulama ve süreç yalıtımı sağlanana kadar ağ üzerinden kullanıma açmayın.
