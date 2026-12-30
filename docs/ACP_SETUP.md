# ACP Provider Setup and Local Smoke Test

This guide connects locally installed provider CLIs to the Universal AI Platform ACP v1 stdio runtime.

> **Development-only warning:** the examples use the insecure local demo identity. Keep the server bound to 127.0.0.1 and do not expose it to a LAN, reverse proxy, public IP, or untrusted user. Production authentication and OS-level process sandboxing are not implemented.

## 1. Start the platform

Requirements: Node.js 22.13+ and Bun for the committed lockfile.

From the repository root:

~~~powershell
bun install --frozen-lockfile
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
$env:UAP_WORKSPACE_ROOT = ".\workspaces"
npm run dev
~~~

The server listens on `http://127.0.0.1:3000` by default.

## 2. Install the provider you want to use

You do not need to install all providers. Install only the one(s) you intend to use. The platform launches the command from the system PATH; it does not install provider software or sign in to provider accounts for you.

### Gemini CLI

Install Google's Gemini CLI using its official instructions. For a global npm installation:

~~~powershell
npm install -g @google/gemini-cli
gemini --version
~~~

The ACP runtime launches it as `gemini --acp`.

Official project: https://github.com/google-gemini/gemini-cli

**30 Aralık 2026 doğrulaması (TR):** Resmi npm paketinin belirli
`@google/gemini-cli@0.74.1` tarball'ı kayıt defterindeki SHA-512
integrity ile doğrulandı; yalnız public paket ayrı geçici dizinde
açıldı, kurulum/lifecycle betiği çalıştırılmadı. Mevcut
`gemini --acp` profili, Linux Node 22.13 ve 24.24 üzerinde boş kimlik
profili ve ağ/PID namespace içinde gerçek ACP protocol v1 initialize
başarısı döndürdü. **Session/new, prompt, OAuth veya gerçek model
isteği gönderilmedi.** Bu gerçek Gemini hesap erişimi değildir.
Paket UAP ile birlikte dağıtılmaz; namespace dosya sistemi sandbox'ı
değildir, yalnız güvenilir yerel yürütülebilir kullanılmalıdır.

Google'ın [18 Haziran 2026 geçiş duyurusuna](https://github.com/google-gemini/gemini-cli/discussions/28017)
göre ücretsiz bireysel, Google AI Pro/Ultra hesapları için eski Gemini
CLI hizmeti sona erdi; kurumsal Code Assist ve API anahtarı yolu ayrı
kaldı. Kullanıcı kendi uygun hesabını ve desteklenen CLI yolunu resmi
sağlayıcıdan doğrulamalıdır.

### Antigravity CLI (isteğe bağlı)

Ayrı `antigravity` profili Google'ın [ACP belgelerinde](https://antigravity.google/docs/ide/extensions/acp/)
belirttiği yerel stdio ACP v1 komutu `agy acp` ile tasarlanmıştır. Gemini
profilinin yerine geçmez; otomatik kurulum/göç, kimlik doğrulama, yeni izin veya
başka komut seçimi yapmaz. Yerel kullanıcı Antigravity'yi kendisi güvenilen
resmi dağıtımdan kurmalı; hesabının ve sağlayıcı kullanım koşullarının bu
üçüncü taraf entegrasyonuna izin verdiğini sağlayıcıdan doğrulamalıdır.
Belge ACP uyumunu açıklar ama UAP'nin bireysel tüketici planlarıyla
kullanımının onaylandığını kanıtlamaz.

Profil yalnız sahte `agy` stdio süreci ile sınanmıştır; gerçek Antigravity
CLI kurulmadı/başlatılmadı, giriş veya model isteği gönderilmedi.
Mevcut isteğe bağlı initialize-only probe komutu Antigravity'yi desteklemez.
Metadata doctor aday `agy` komutunu raporlayabilir; bu başlatma veya hesap
uygunluğu kanıtı değildir.

### Codex ACP bridge

~~~powershell
npm install -g @agentclientprotocol/codex-acp
codex-acp --help
~~~

The ACP runtime launches `codex-acp`. Complete the Codex authentication/configuration required by the installed CLI before starting a session.

Official bridge: https://github.com/agentclientprotocol/codex-acp

### Claude ACP bridge

~~~powershell
npm install -g @agentclientprotocol/claude-agent-acp
claude-agent-acp --help
~~~

The ACP runtime launches `claude-agent-acp`. Complete the Claude authentication/configuration required by the installed bridge before starting a session.

Official bridge: https://github.com/agentclientprotocol/claude-agent-acp

Claude köprüsü haricen kullanıcı tarafından sağlanır. Köprünün bir
bağımlılığı olan Anthropic Agent SDK kendi
[Commercial Terms lisansına](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md)
tabidir; SDK veya native companion UAP paketine dahil edilmez.
İncelenen resmi köprü sürümünde initialize sırasında ayrıca otomatik
auth-status kontrolü başlatılabildiğinden, bu turda mevcut Linux
network/PID namespace'i tek başına yeterli dosya sistemi izolasyonu
değilken gerçek Claude yürütülmedi. Gerçek Claude hesabı ve model
oturumu doğrulanmadı.

### Gerçek Codex köprüsü tanı sınırı (TR)

30 Aralık yerel Linux denemesinde resmi `@agentclientprotocol/codex-acp`
2.18.0 ve Codex CLI 0.180.0 kullanıldı. Ayrı ve boş bir HOME/CODEX_HOME ile
(açık bir profil dizini mevcut, hesap bilgisi yok) ACP `initialize`
yanıtının protokol 1 ile alınabildiği görüldü. `session/new` ise sağlayıcı
yetkilendirmesi reddi döndürdü; UAP kaydı failed kaldı, canlı süreç
rezervasyonu kalmadı. Hiçbir model istemi gönderilmedi. Bu sonuç gerçek
hesapla AI kullanımının doğrulandığı anlamına gelmez.

Özel CODEX_HOME kullanıyorsanız güvenilir yerel dizinin varlığını ve
yazılabilirliğini kendi terminalinizde kontrol edin. Hesap girişini resmi
Codex CLI'da kendi hesabınızla tamamlayın; CLI/ACP komutları UAP'nin
çalıştığı ortamın PATH'inde bulunmalıdır. Parola, token veya gizli oturum
dosyasını UAP sohbet ekranına ya da model sohbetine yapıştırmayın.
Başlatma tanıları bilinen protokol uyumsuzluğu, zaman aşımı, erken kapanma,
ilk bağlantı reddi ve yetkilendirme reddini yalnız doğrulanabilen kanıt
olduğunda ayırır. İlk bağlantı reddi, her zaman giriş hatası değildir.

### İsteğe bağlı offline ACP initialize tanısı (yalnız Linux)

PATH metadata doctor'ından farklı olarak bu açık komut yalnız zaten
kurulu, **güvendiğiniz** tek ACP komutuna protokol v1 `initialize` isteği
gönderir. Oturum açmaz, `session/new` / `session/load` / prompt,
MCP/FS izni veya model çağrısı göndermez. Yeni paket indirme/kurulum yok.

```sh
npm run build
node scripts/acp-initialize-probe.mjs --trusted-local-executable --offline-namespace \
  --provider codex --executable /trusted/codex-acp \
  --codex-path /trusted/codex --timeout-ms 5000
```

İki absolute path'i kendi güvenilir mevcut komutlarınıza göre değiştirin.
Codex bridge'in altındaki Codex executable da açıkça belirtilir.
`claude` veya `gemini` için yalnız bridge executable verilebilir
(`--codex-path` kullanılmaz); bu iki gerçek sağlayıcı bu fixture'da
doğrulanmamıştır. Sabit launcher argümanları runtime profilinden alınır;
kullanıcı komut string'i/shell veya key girmez.

Linux util-linux `unshare` ile user (mevcut UID eşlemesi), network ve PID
namespace zorunludur; ön kontrol başarısızsa sağlayıcı çalıştırılmaz,
unsafe fallback yoktur. Boş atılabilir HOME, config/cache/temp ve çalışma
dizini; inherited credential, proxy, orijinal HOME ve PATH aktarılmaz.
**Namespace dosya sistemi sandbox'ı değildir:** yalnız güvendiğiniz
yerel exe, link hedefi ve bağımlılıklarla kullanın. Başka hesap
dosyalarını elle bağlamayın. Windows/macOS için bu offline probe
desteklenmez; PATH doctor ve normal kurulum rehberi ayrı kalır.

Sabit JSON durumları: `protocol_v1`, `initialize_rejected`,
`protocol_invalid`, `timeout`, `launch_failed`,
`isolation_unavailable`, `cleanup_unconfirmed`. Raw provider hata,
path, token, agent metadata veya stderr çıktı verilmez. Protocol v1
yalnız el sıkışmasıdır; hesap doğrulandı, oturum oluşturuldu veya
model hazır anlamına gelmez. Başarı yalnız child cleanup sonrası
raporlanır; zaman aşımı ve normal SIGINT/SIGTERM ile namespace
sonlandırılır. İşletim sisteminin sert/ani süreç ölümünde cleanup
garantisi yoktur, doğrulanamayan durum başarı sayılmaz.

30 Aralık Linux fixture: resmi Codex ACP 2.18.0, mevcut yerel Codex
CLI ile ayrı ağ/PID namespace ve boş profile gerçek initialize v1
başarıyla döndü; **session/prompt gönderilmedi, hesap doğrulanmadı**.
Ayrı sentetik fixture aynı namespace'te host loopback erişiminin
olmadığını, default route bulunmadığını, boş HOME/credential
dışlamasını, timeout/SIGTERM'de detached descendant'ın durmasını
ve unsolicited provider RPC reddini doğruladı. Windows veya dış
kullanıcı hesabı testi değildir.

Sentetik offline fixture, Linux namespace destekleyen atılabilir
test ortamında açık opt-in ile çalıştırılabilir:

```sh
UAP_ACP_INIT_PROBE_FIXTURE=1 node scripts/acp-initialize-probe-smoke.mjs
```

## 3. Check which providers are installed

From the repository root in a second terminal (Windows, Linux or macOS),
when you trust your PATH directories and symbolic-link targets to be local:

~~~powershell
node scripts/acp-provider-doctor.mjs --trusted-local-path
~~~

This opt-in doctor checks only the fixed candidate names using filesystem
metadata. It never starts a provider, installs software, reads credentials or
checks a remote account. Use `--json` for a shareable report containing no
PATH entries, file paths or raw filesystem errors. The doctor does not prove
physical filesystem locality or actual shell command selection: do not run
it with untrusted or network-mounted PATH entries/link targets. The explicit
`--trusted-local-path` flag is required before scanning.

A detected candidate means neither the executable's authenticity nor actual
launch, version, login, ACP protocol compatibility or provider availability
has been verified. Multiple candidates are ambiguous; missing or invalid
candidates may need local installation/PATH repair. An indeterminate result
is not evidence of absence. Close and reopen your terminal after changing
its PATH. See [Turkish doctor guidance](ACP_PROVIDER_PREFLIGHT_TR.md#kullanıcı-için-yerel-path-doktoru)
for precise candidate/status semantics.

The provider catalog endpoint describes supported launch profiles; it does not guarantee that a provider CLI is installed or authenticated:

~~~powershell
Invoke-RestMethod http://127.0.0.1:3000/api/acp/providers
~~~

### Yerel işlem kapasitesini kontrol et (TR)

Ana ekran > Bağlı Yapay Zekâlar > Yönet menüsünde bir alt oda seçip
**Yerel kapasiteyi kontrol et** düğmesine açıkça basabilirsiniz. Bu işlem
yeni süreç başlatmaz. Yalnız yerel platform sahibine, erişebildiği oda için
`GET /api/rooms/:roomId/acp-capacity` üzerinden toplam ve odaya özel
yapılandırılmış sınırı, rezervasyonları ve kullanılabilir slotları gösterir.
Başlatılmakta veya kapanmakta olan süreç de rezervasyon tutabilir; bunlar
“çalışan doğrulanmış AI hesabı” sayısı değildir.

Varsayılan toplam sınır 12, oda başına en fazla 6'dır. Host operatörü
`UAP_ACP_MAX_SESSIONS` (1–50) ve `UAP_ACP_MAX_SESSIONS_PER_ROOM`
(1–toplam sınır) ile başlatmadan önce değiştirebilir. Limit 50 olduğunda
her cihazın veya model hesabının 50 gerçek eşzamanlı oturumu kaldıracağı
anlamına gelmez. Donanım, sağlayıcı kotası ve yerel kullanıcı yetkileri
ayrı sınırlar olmaya devam eder. Kapasite sonucu bir izin/rezervasyon
garantisi değildir; başlatma anında sınır yeniden denetlenir.

## 4. Start one real provider session

This example starts Gemini. Change `provider` to `codex` or `claude` after installing the corresponding bridge.

~~~powershell
$headers = @{ "x-actor-user-id" = "user_owner" }
$body = @{
  roomId = "room_default"
  provider = "gemini"
  label = "Gemini test"
} | ConvertTo-Json

$startRequest = @{
  Method = "Post"
  Uri = "http://127.0.0.1:3000/api/acp/sessions"
  Headers = $headers
  ContentType = "application/json"
  Body = $body
}
$started = Invoke-RestMethod @startRequest

$started
$sessionId = $started.session.sessionId
~~~

A successful start means the provider executable was found, the ACP v1 initialize request succeeded, and the agent created an ACP session. It does not mean every tool operation is safe or sandboxed.

## 5. Send a prompt and read streamed events

~~~powershell
$prompt = @{ text = "Explain the files in this project. Do not modify anything." } |
  ConvertTo-Json

$promptRequest = @{
  Method = "Post"
  Uri = "http://127.0.0.1:3000/api/acp/sessions/$sessionId/prompt"
  Headers = $headers
  ContentType = "application/json"
  Body = $prompt
}
Invoke-RestMethod @promptRequest

Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/acp/sessions/$sessionId/events" -Headers $headers
~~~

The prompt response includes the text chunks accumulated for that turn and the ACP stop reason. The events endpoint returns the bounded session event history.

## 6. Approve or reject an ACP permission request

When the provider asks for permission, the prompt request remains pending. In another terminal, inspect the pending request:

~~~powershell
$pending = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/acp/sessions/$sessionId/permissions" -Headers $headers
$pending.requests
~~~

Review the tool name, title, and raw input carefully. Choose only a one-time option that appears in the response. To allow once:

~~~powershell
$permissionId = $pending.requests[0].permissionId
$decision = @{ optionId = "allow-once" } | ConvertTo-Json
$decisionRequest = @{
  Method = "Post"
  Uri = "http://127.0.0.1:3000/api/acp/sessions/$sessionId/permissions/$permissionId"
  Headers = $headers
  ContentType = "application/json"
  Body = $decision
}
Invoke-RestMethod @decisionRequest
~~~

Use `reject-once` to reject the request. Requests expire to cancelled by default, including outstanding requests when the current prompt returns. A request belongs only to its currently active prompt; a room role or session-authority change also invalidates it even if the role is restored before the response arrives. The platform cannot retract content already disclosed or guarantee that an external provider operation has been undone. Persistent "always allow" choices are not accepted by the platform. To keep requests bounded and unambiguous, at most 16 permission requests may be outstanding per session; excess requests are cancelled. At most 32 options are accepted, each with a unique nonempty exact ID (up to 128 characters). Ambiguous duplicate outstanding JSON-RPC request IDs terminate the offending local process. Oversized location payloads are omitted with a truncation marker; the platform does not silently shorten approval IDs.

## 7. Stop the session

~~~powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/api/acp/sessions/$sessionId/stop" -Headers $headers
~~~

### Seçili oturumları oda içinde toplu durdurma

`POST /api/rooms/:roomId/acp/stop-selected`, istemcinin açıkça seçtiği 1–50
oturum kimliğini aynı oda içinde işler. Gövde tam olarak `permission:
"stop-selected-sessions"`, `confirm: true` ve `sessionIds` alanlarını içermelidir.
Tekrarlanan, boşlukla farklılaştırılmış veya 50'den fazla kimlik reddedilir.
Sunucu oturum taramaz; tüm oturumları durdurma, otomatik başlatma/devam ettirme,
zamanlayıcı veya istem/yeniden çalıştırma davranışı yoktur.

Her kimlik için güncel oda eşleşmesi ve var olan ACP durdurma yetkisi kontrol
edilir: oda üyeleri kendi oturumunu, oda sahibi ise odadaki başka bir üyenin
oturumunu durdurabilir. Oda dışındaki ve yetkisiz kimlikler `denied` döner;
oda dışı kimlikten gizli oturum bilgisi verilmez. İstek sıralı çalışır; bu,
kapasiteyi sınırlar ve her durdurma çağrısından önce yetkiyi tekrar kontrol
etmeye imkân verir. Yetki geri çekilirse sonraki sağlayıcı çağrıları yapılmaz.

Yanıt her seçili kimlik için tam bir sonuç içerir: `stopped` yalnızca ACP
sağlayıcı kapanışı ve kalıcı `STOPPED` durumu doğrulandığında; `already_stopped`
ACP yöneticisi tekrar çağrılıp temizleme ve önceki resume yetkisinin iptali
doğrulandıktan sonra, önceden terminal durumdaysa; `unverified` sağlayıcı kapanışı veya durum kaydı
doğrulanamadıysa; `denied` güncel erişim reddedildiyse kullanılır. `unverified`
sonucu için aynı kimlikle açık bir stop retry yapılabilir. Bu retry yalnızca
temizleme yapar; resume izni üretmez ve bir istemi tekrar çalıştırmaz. HTTP
sonucu dışındaki çağrı hataları da başarı sayılmaz. Bu uç nokta işletim sistemi
duraklatması sağlamaz; mevcut ACP yöneticisinin kalıcı stop/close doğrulamasını
kullanır. Tekil `stopAcpSession` çağrılarının olağan resume davranışı değişmez.

SDK örneği:

```ts
const receipt = await client.stopSelectedAcpSessions(roomId, selectedSessionIds, true);
```

Bu API bir kontrol sözleşmesidir; son kullanıcı onay arayüzü uygulama katmanının
sorumluluğundadır.

## Start an existing unstarted configuration

A room session created as configuration (including the new destination ID returned by an unstarted-session move) can be explicitly launched using `POST /api/acp/sessions/:sessionId/start` with an empty JSON object. Only its current owner with a room owner/editor role may start it, and bearer mode independently requires the host's local process operator. The provider and room are taken from the configuration, with the destination room's default working directory. Command, provider, path, resume and identity overrides are not accepted. This launches a new provider session: it does not copy a moved source's messages, event history, permissions or provider session ID. The source's terminal ID is never restarted. Concurrent starts and moves reject while CONNECTING; role or authority changes during startup block a not-yet-dispatched new/load after the handshake and prevent READY, even if access is restored. A failed startup requires a new configuration (or the existing separate resume flow where eligible), not reopening a FAILED/STOPPED ID. The success response contains only the configuration session, not provider process or path details. The existing-configuration start route returns only an exact fixed installation, local execution permission, or provider login diagnostic when the manager identifies one of those categories; unrelated 503 failures remain generic. No upstream error, command location, working directory, credential or login verification is exposed. The room UI explains the selected provider's required local command before registration, and retains the safe diagnostic while requiring explicit refresh before any retry. A failed/uncertain start is never treated as ready.

## Runtime boundaries

- Each agent session has its own operating-system child process and ACP session.
- The default working directory is generated under `UAP_WORKSPACE_ROOT`. The optional `workingDirectory` field must be a relative path under that root.
- The child process receives common runtime variables and an allowlist of credentials for its selected provider.
- This is not an OS sandbox. The provider process runs with the platform server's operating-system account privileges and may be able to access files beyond its working directory.
- Provider CLIs may have their own sandbox and permission settings. Configure and test those separately.
- Event history retains at most 200 updates per live session; updates exceeding 16 KiB are replaced by a small `truncated: true` marker. A bounded text response is retained separately. This is not a complete provider audit log.
- On Windows, explicit stop attempts `taskkill /T` against a live root before closing stdin, avoiding an EOF-before-tree-enumeration race. The separate native Windows `scripts/acp-mcp-windows-tree-smoke.mjs` exercises a synthetic live parent and background helper with PID-existence and heartbeat checks. This is best-effort local cleanup, not a job-object sandbox or a guarantee for detached/already-orphaned processes.
- The native Windows npm-shim smoke (`node scripts/acp-windows-shim-smoke.mjs`, after build, Windows only) is separate from the portable loopback test. It uses isolated PATH and synthetic .cmd, no provider override or credentials. It reports bounded command-resolution, shim invocation, Node invocation, ACP prompt/stop and cleanup flags only. The earlier Windows SDK PATH fixture failed; a Windows run of this standalone check is required before claiming built-in npm shim launch works.
- CI uses a fake ACP agent so the protocol path is testable without provider accounts. Live Codex/Claude/Gemini and optional Antigravity account smoke tests, only when separately authorized by the user and permitted by provider terms, must be performed on the machine where those CLIs are installed.

Generic PATCH /api/sessions/:sessionId/status cannot change the state of an ACP session managed by this running runtime, except requesting stopped (which delegates to real process shutdown). Both the session owner and room owner may stop a session; private prompts, events and permission approvals remain restricted to the session owner. A stopped request waits for local process closure. A manual session record is not a live provider process.

### Local capacity

Defaults: 12 simultaneously admitted ACP sessions total, 6 per room. Configure `UAP_ACP_MAX_SESSIONS` and `UAP_ACP_MAX_SESSIONS_PER_ROOM` to integers 1–50 before startup. The per-room limit cannot exceed the total limit. Admission includes startup and processes that have not closed their stdio; over-limit requests receive 429, without creating a session record or spawning a provider. The maximum setting is not a performance claim. Real 50-agent workload, resource profiling, provider quota and OS-level isolation still require host validation.


### Etkin bir istemi oturumu kapatmadan iptal etme (yerel API)

Bir istem yürürken, aynı yerel kimlikle başka bir istek üzerinden
`GET /api/acp/sessions/:sessionId/active-prompt` çağırın. Sonuç
`activePrompt: null` veya tek etkin `promptRunId` ve `cancelRequested` alanıdır.
`POST /api/acp/sessions/:sessionId/cancel-prompt` gövdesinde tam olarak bu
`{"promptRunId":"..."}` kimliğini gönderin. Yalnızca oturum sahibi ve geçerli
oda editor/owner rolü bunu yapabilir. Eski kimlik yeni istemi iptal edemez.

HTTP 202 yalnız bildirim sıraya alındı demektir; `verifiedCancelled: false`.
Asıl istemin cevabındaki sağlayıcı `stopReason: "cancelled"` iptal beyanıdır;
`end_turn` iptal doğrulaması değildir. İstem tamamlanana kadar BUSY kalır,
ikinci istem gönderilemez. İptal beklerken izin istekleri iptal edilir ve
yenileri reddedilir; süreç kontrolü veya OS geri alma garantisi değildir.
Sağlayıcı iptali görmezden gelirse mevcut istem zaman aşımı veya açık stop
işlemi devrededir. Gerçek sağlayıcı davranışı test edilmedi; sahte ACP
fixture'ları doğrular. Dashboard üzerinden de bu panelden gönderilen kendi etkin isteminizi
iptal edebilirsiniz. Panel, benzersiz UUID v4 `clientRequestId` ile kendi istemini
doğrular; farklı bir eşzamanlı istemi iptal etmez. Bağlantı/kimlik değişince
önceki istemin kontrolü ve sonucu temizlenir. İstem tamamlanmadan iptal başarısı
gösterilmez. API istemcileri bu isteğe bağlı korelasyon alanını kullanabilir;
server tarafından oluşturulan `promptRunId` ayrı kalır.

### Prompt failure and resume safety

If a prompt fails, permission decisions are closed before shutdown. The local
provider process is stopped even if persisting the failed state also fails.
An unresolved state write or shutdown leaves the session blocked until an
explicit stop reconciles it; a failed cleanup is not reported as successful.
Provider and persistence exception text is not exposed by the prompt failure
response. Only a confirmed process close frees its live capacity slot.

An eligible session-owner stop can create a short-lived, one-use resume grant
only after its terminal STOPPED state has committed. The grant is bound to the
continuous room/session authority revision. A downgrade followed by promotion
never restores the old grant, and a room-owner forced stop also revokes an
already-stopped grant or vetoes one from a concurrent graceful stop. A fresh
provider session remains possible when the owner has valid permissions. These
are local runtime safeguards, not proof that a remote provider erased old data.

Explicit stop closes the permission window before persisting consent
revocation. A failed consent write cannot postpone local provider shutdown.
If the provider closes and the final `STOPPED` transaction also confirms
messaging disabled, that terminal state reconciles the earlier failure; it does
not create a resume grant from uncertain consent continuity. Otherwise the
runtime returns a bounded error and retains the stopping fence until an
explicit retry confirms terminal state. This runtime fence is process-local;
it is not a durable OS-level containment or remote-side cancellation guarantee.

### Accepted task handoff execution safety

An execution attachment is restricted to the recipient session owner and its
exact UUID prompt run ID. A terminal provider response must match that run
and use a defined ACP v1 stop reason before any completion metadata is
written (see the [ACP v1 prompt turn specification](https://agentclientprotocol.com/protocol/v1/prompt-turn#stop-reasons)).
An unknown provider reason is not copied to response or durable metadata;
previous-version malformed receipt metadata is returned as unverified with
the raw field omitted. `completed` indicates a verified end of the correlated
provider turn, not independent proof that the requested task succeeded; the
stop reason, including refusal or limits, remains important.

Live receipt reads re-check the same authority/consent/stop fences as the
local task. Cancellation and local suppression do not wait for a durable
revocation/failure write that might fail. When storage is unavailable, bounded
process-local revocation markers keep affected receipts hidden; a session-wide
failed cleanup blocks new handoffs in that scope until consent revocation is
retried (or the bounded receipt window expires). Exact expired/invalidated task
receipt cleanup is retried on receipt access. An execution with unrecorded
failure stays unverified locally; an idempotent read can reconcile a stale
running/reserved ledger record without ever rerunning the prompt. No prompt or
response text is placed in the durable record by these paths. A restart still
recovers reserved/running executions as unverified. The extra local revocation
markers cannot survive a crash if their durable revocation never committed;
these safeguards do not claim durable retroactive erasure or remote cancellation.

Room member removal tombstones the member's durable handoff receipts in both
sender and recipient directions inside the same SQLite membership/consent/
permission-revocation transaction. A restart before in-process queue cleanup
and later re-add cannot resurrect those receipts. Other members/rooms retain
their own relevant receipts, and normal shutdown still recovers unfinished
executions as unverified. The transaction must commit before removal succeeds;
this does not erase previously shared data or guarantee external process
cancellation after abrupt host loss. An explicit editor-to-viewer room-role downgrade likewise checks the prior
role and tombstones only the affected member's same-room durable receipts
inside its role/consent snapshot transaction. A new or unchanged viewer,
editor reaffirmation, and ordinary shutdown are not downgrade events.
Explicit user opt-out via the messaging route uses a distinct owner-validated
operation. SQLite commits disabled messaging and same-session handoff
receipt tombstones atomically before applying memory state. Internal false
state transitions and graceful stopAll/restart retain their existing recovery
semantics. A failed explicit write returns sanitized 503, not a durable
withdrawal confirmation: the last committed session projection can remain
unchanged. A process-local pending-withdrawal fence blocks both-direction
messages, handoffs, receipt/result access and re-enabling until the owner
successfully retries the explicit withdrawal. Local task suppression and
correlated cancellation do not issue a second durable write after rollback.
This fence cannot guarantee persistence after abrupt process loss when the
transaction failed; retry is required. Explicit provider stop semantics are
unchanged, and previous external effects are not erased.


### Shared provider shutdown attempt and explicit retry

Startup failure cleanup, prompt failure cleanup, protocol-abort cleanup and
explicit stop share one bounded in-flight process-close attempt per managed
ACP client. Concurrent callers wait for that same actual close, rather than
a separate shorter timer. The first permanent stop fence also rejects held
RPC requests, whose cleanup then waits on that same bounded attempt; it does
not wait for the original long prompt/startup RPC deadline or claim a
provider-confirmed result after closing the response window. If termination
is not confirmed, the session remains fenced and its live capacity reserved; a later explicit stop retry
can escalate termination again. A retry after any previously unresolved
stop/authority fence is cleanup-only and cannot mint a resume grant, including
an owner retry of an earlier room-owner-forced stop. This does not guarantee
containment of independently detached descendants or remote provider effects;
Windows tree termination remains best effort, and confirmed local close is
still required before reporting STOPPED. Each process-close deadline removes
its own waiter immediately on timeout; confirmed child close drains every
remaining waiter, so repeated uncertain cleanup attempts do not retain old
close observers indefinitely.
