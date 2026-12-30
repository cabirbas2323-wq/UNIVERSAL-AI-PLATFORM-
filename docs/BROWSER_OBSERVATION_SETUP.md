# Local Chromium Browser Observation Setup

The platform's first real browser observer uses Chrome DevTools Protocol (CDP) to read a local Chromium page's accessibility tree and viewport geometry. It is read-only: no page JavaScript is evaluated, no clicks or input are sent, and screenshots are not captured.

> **Security warning:** Chrome's remote-debugging endpoint grants powerful access to the browser. Bind it to loopback, use a separate disposable Chrome profile, and never connect this port to a LAN, public network, reverse proxy, or an untrusted agent. Do not use a browser profile containing personal or logged-in accounts for the first test.

## 1. Start an isolated Chrome instance

Close any test instance using the chosen debugging port, then start a separate Chrome process with a temporary profile. Example PowerShell command:

~~~powershell
$profile = Join-Path $env:TEMP "uap-chrome-profile"
New-Item -ItemType Directory -Force -Path $profile | Out-Null

$chrome = (Get-Command chrome.exe -ErrorAction Stop).Source
Start-Process -FilePath $chrome -ArgumentList @(
  "--remote-debugging-address=127.0.0.1",
  "--remote-debugging-port=9222",
  "--user-data-dir=$profile",
  "https://example.com"
)
~~~

If chrome.exe is not in PATH, use the installed Chrome executable's full path. Keep the custom profile path and do not change the debugging address to 0.0.0.0.

The platform reads http://127.0.0.1:9222/json/list and requires the target's WebSocket address to match the configured loopback hostname and port and the exact `/devtools/page/<target-id>` route. A different loopback host, browser-level socket, page-ID mismatch, credentials, query or fragment is rejected before connecting. Duplicate usable identities make the list ambiguous and are rejected; the UTF-8 response is capped at 1,000,000 bytes while streaming and cancelled on failure. The observer does not follow redirects or infer authority to access another page.

## 2. Configure and start the platform

In the repository root:

~~~powershell
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
$env:UAP_CHROME_CDP_URL = "http://127.0.0.1:9222"
npm run dev
~~~

The insecure identity mode is only for local development and must not be used on a network-facing host. Production authentication is not implemented. Browser target discovery and observation require an explicit actor header for an owner of the default workspace.

## 3. List available browser tabs

In a second PowerShell terminal:

~~~powershell
$headers = @{ "x-actor-user-id" = "user_owner" }
$targets = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/browser/targets" -Headers $headers
$targets.targets
~~~

The response contains a local environment ID and the page origin. It intentionally does not return the page URL path/query or tab title.

## 4. Request a read-only observation

Select one environment ID from the previous response:

~~~powershell
$environmentId = $targets.targets[0].environmentId
$body = @{
  environmentId = $environmentId
  includeLabels = $false
  includePageTitle = $false
} | ConvertTo-Json

$observeRequest = @{
  Method = "Post"
  Uri = "http://127.0.0.1:3000/api/browser/observe"
  Headers = $headers
  ContentType = "application/json"
  Body = $body
}
$observation = Invoke-RestMethod @observeRequest
$observation.observation
~~~

Accessible names can contain user-visible data. Keep includeLabels false by default and enable it only for a task that needs names such as button labels. includePageTitle is also opt-in. Example:

~~~powershell
$body = @{
  environmentId = $environmentId
  includeLabels = $true
  includePageTitle = $true
} | ConvertTo-Json
~~~

If several tabs are open, the platform requires an explicit environmentId; it will not guess which tab the user intended.

## Observation privacy and scope

The adapter currently collects only:
- Interactive accessibility roles and a bounded set of safe state properties such as disabled, checked, selected, and focused.
- Element geometry in the CSS viewport coordinate frame.
- The page origin.

By default it does not collect:
- Accessible names/labels or the page title.
- Text field values, form contents, page body text, cookies, local/session storage, or URL paths and query strings (only the page origin is retained).
- Screenshots or pixels.

The adapter sends a fixed allowlist of CDP read commands. It does not expose a generic CDP command endpoint, evaluate arbitrary page scripts, click, type, or submit forms. Physical screen offsets remain unknown; viewport geometry must not be treated as physical screen coordinates.

This is a Chromium-only first adapter. It is not a Playwright page driver, a Firefox/WebKit integration, or a native Windows UI Automation adapter.

## Verification status

Automated tests exercise the CDP message flow with a fake local target and a fake WebSocket, including privacy defaults and loopback restrictions. A live Chrome smoke test on the user's Windows machine has not been performed by CI; verify it locally before relying on this connection.

### Belge sınırı (26 Aralık gece turu)
CDP `Page.getFrameTree` ile örneklemenin öncesinde ve sonrasında ana frame/loader kimliğini alır. Başka belgeye geçiş veya HTTP(S) dışına yönelme örneklemeyi reddeder; aynı origin'deki yeni belge de eski eleman kimlikleriyle eşlenmez. Raw loader, frame ve URL yerine yalnız SHA-256 belge parmak izi adapter metadata içinde kullanılır; bağlam API'si bu değeri dışarı vermez. Eylem doğrulaması böyle bir sınırda `unverified` döner. Bu top-level belge kontrolü, iframe/SPA değişikliklerinin tamamını veya kesintisiz olay gözlemini garanti etmez. Kaynak: https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-getFrameTree ; https://chromedevtools.github.io/devtools-protocol/tot/Page/#type-Frame

Eleman kimlikleri yeni belgede yeniden üretilen opak `cdp:<sha256>` referanslarıdır; eski backend ID yeniden kullanılsa bile eski referans yeni belgeyle eşleşmez. AX `hidden`/`disabled` boolean değerleri bildirilmediyse `visible`/`enabled` null (bilinmiyor), true varsayılmaz.

### Örnek içi AX/box tutarlılık kontrolü

Yapısal gözlem CDP erişilebilirlik ağacını ve box model'lerini ayrı
çağrılarda okur, bu nedenle tek atomik DOM snapshot değildir. Gerçek yerel
fixture'da AX okumasından sonra buton disabled olup x konumu değiştiğinde
eski adapter, yeni koordinatla eski enabled bilgisini döndürebiliyordu;
üstelik Accessibility.nodesUpdated bildirimi alınmadı.

Box model okumalarından sonra bir kez daha aynı bounded AX tree metodu
çağrılır. Yalnız döndürülen seçili opak element kimlikleri, role,
visible/enabled, izinli state alanları ve yalnız opt-in label ile seçim
sayısı/kapsama bayrakları karşılaştırılır. Algılanan uyumsuzlukta 409
retry döner ve karışık semantic/geometry örneği dışarı verilmez.
Mevcut document/viewport kontrolleri korunur. Bu ek iç AX okuması yeni
bir veri erişim yöntemi değildir; backend aynı AX tree alanlarını yeniden
getirebilir, fakat ham label/value/metadata karşılaştırılmaz/aktarılmaz,
label yalnız açık opt-in ile kontrol edilir.

Geometri iki bounded paralel box-model turunda kontrol edilir; yalnız
ilk ve ikinci turun eşit sayısal dikdörtgeni dışarı verilir. İlk turda
geçersiz ya da ikinci turda değişen/kaybolan rectangle için elementin
semantik kaydı korunur, `bounds: null` döner. Geometri yokluğu gizlenme,
silinme veya hareket kanıtı değildir. Ham gözlemin `geometryCoverage`,
`geometryReconciledCount`, `geometryWithheldCount` ve
`geometryUnstableCount` metadata alanları kapsamı açıkça bildirir.
Context okuyucusunda seçili eksik geometry `geometry_unavailable` /
`local2D: null`; eylem hareket doğrulamasında sonuç `unverified` olur.

Geniş gözlem önceki 120 seçili AX node geometrisini korur (en fazla
240 box çağrısı, önceki 120 yerine; ilk geçersiz sonuç yeniden okunmaz).
Her paralel tur mevcut 5 sn CDP komut zaman aşımıyla sınırlıdır.
Seçili delta ile Context API, seçili geometry/diagnosis/delta kimlikleri
birlikte en fazla 64 ise adapter'a sadece bu opak ID'leri iletir
(en fazla 128 box çağrısı). Geniş delta veya daha büyük birleşik seçim
geniş gözlem kapsamını korur. Host SDK'nın position_changed doğrulaması
tek hedef bildirir. Bu seçim dışındaki elementler semantik olarak
korunur, geometrileri bilinmez; seçim değişirse bounds delta'sı kanıt
erişilebilirliğinin değişmesini de gösterebilir, fiziksel hareketi kanıtlamaz.
Doğrudan mevcut `POST /api/browser/observe` ve alias geniş kalır.

İsteğe bağlı yerel eşleştirilmiş benchmark: `CHROMIUM_EXECUTABLE_PATH=/absolute/trusted/chromium UAP_RTC_LOOPBACK=1 node scripts/chromium-geometry-selection-benchmark.mjs`.
Yalnız sentetik 48 düğmeli sayfada, üç seçili hedef ile geniş okumanın aynı
konum kanıtını üretmesini ve semantik kayıtların korunmasını sınar. Geniş
96 ve seçili 6 box okuması beklentisi iki turdaki kararlı düğüm sayısından
türetilir; ağ paket ölçümü değildir. Süreler tek ortamın ölçümüdür, genel
model hızı veya görev süresi garantisi değildir.

Çok hızlı move-and-return (ABA) ve son okumadan sonraki değişiklikler
hâlâ mümkün. Gerçek atomiklik, sürekli izleme, OS focus/window visibility
veya fiziksel DPI doğruluğu iddiası yok. Hızla değişen sayfalarda
geometri bilinmiyor kalabilir.

### Sınırlı olay örneklemesi
Yalnız açık, yetkilendirilmiş ve read-only CDP örnek bağlantısı sırasında dört tanınmış Page/DOM/AX bildiriminin türü kaydedilir. Ham parametreler saklanmaz, 256 olay sınırı ve `eventsTruncated` vardır. WebSocket kapandığında toplama biter; uzun süreli event stream, iframe ve Windows kapsamı henüz yok.

### Host SDK: ayrı isteğe bağlı görsel fallback
Yapısal `observe()` çağrısına screenshot özelliği eklenmedi. Sahibi ve sekmeyi açıkça izinli tutan ayrı `createVisualFallbackSession` yalnız yapısal sonuç yetersiz ve çağıran görsel opt-in verdiğinde sınırlı CDP PNG capture yapabilir. Belge kimliği ile viewport scroll/ölçek değişimi kapalı başarısızlığa yol açar; ham görüntü SDK sonucuna konmaz. Geliştirici sözleşmesi ve gerçek yerel test için [VISUAL_FALLBACK_TR.md](VISUAL_FALLBACK_TR.md).
