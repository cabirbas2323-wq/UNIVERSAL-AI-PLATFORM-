# UNIVERSAL AI PLATFORM

**Project vision / Nihai proje hedefi:** [Kullanıcının tam Türkçe proje tanımı ve mevcut durum](docs/PROJECT_VISION_TR.md). The platform supplies infrastructure; the user’s own AI plans and coordinates. Each user keeps their own computer and account; only peer messages are intended to be shared between devices. This is the target, not a claim of current network support.

**Open-source, modular infrastructure for connecting existing AI agents to shared workspaces, reusable rooms, tools, and structured environment information.**

The platform is not another foundation model and does not contain a mandatory central planning agent. The user selects the AI systems (for example Codex, Claude, or Gemini); those AIs decide how to plan and coordinate. Universal AI Platform supplies sessions, rooms, permission boundaries, integrations, and environment observations.

> **Status: early local prototype / not production-ready (28 Dec development checkpoint).** SQLite, seven versioned room templates, local ACP/MCP subprocesses, local Bearer identity and role-aware dashboard are implemented. ACP lifecycle/load tests use bundled mock subprocesses, not authenticated real model accounts. Local Chromium structural observation and opt-in bounded visual fallback were tested on synthetic pages. Headless Godot 2D and opt-in 3D fixtures supply real world-coordinate structural/event samples, not screen projection. Local workerd/SQLite Durable Object signaling plus real Chromium WebRTC/WebCrypto passed on one computer, including three independent encrypted pairs with actual local TLS TURN relay transport. There is no live Cloudflare deployment, verified cross-device WAN/NAT, remote TURN provider or automatic fallback verification. Owner-local multi-pair SDK and experimental 1–8 guest owner UI are not full group mesh. GitHub Linux and Windows Node 22/24 matrix passed, including native Windows synthetic npm-style ACP initialization/prompt/stop; real installed AI providers/accounts, user-device native desktop integration, OS process sandbox, production authentication and general action execution remain unverified or unimplemented. New local SDK, host-owned application/game observations, selected context deltas, explicit action verification, and safe room workflows are covered by mock and local fixture tests.

## Current source layout

~~~text
.
├── .github/workflows/ci.yml
├── docs/
├── scripts/
│   └── touchpoint_observer.py
├── src/
│   ├── adapters/
│   ├── environment/
│   ├── sdk/
│   ├── platform/
│   │   ├── models.ts
│   │   ├── security.ts
│   │   ├── store.ts
│   │   └── sqlite.ts
│   ├── tests/
│   └── server.ts
├── package.json
├── bun.lock
└── tsconfig.json
~~~

## What works today

- Workspace and room records with owner/editor/viewer membership checks.
- Independent agent-session metadata, guarded lifecycle transitions, and owner-private session history.
- Agent-to-agent messages only when both sessions explicitly opt in and belong to the same room.
- Room-scoped permission grants, action lifecycle records, and audit events.
- File-backed SQLite persistence for the records above, including restore after server restart.
- Seven versioned room templates; choose all or selected subrooms explicitly, with bounded 30-minute idempotency keys (durable across SQLite restart; process-local in disposable memory mode). Recommendations include capabilities, room names and suggested roles without granting permission.
- Permission-scoped room overview, filtered local task handoffs, and atomic CREATED agent configuration moves within one workspace (new identity; not a live process migration), explicit authorized startup of that unstarted configuration, and bounded per-owner/room handoff capacity.
- Host-owned application and game state SDK, selected 2D/3D geometry, selected context deltas and bounded evidence-based guidance; no new AI model, auto screenshot or planner.
- Local TypeScript SDKs for explicit room, MCP, ACP and structural context workflows, plus the browser-native peer SDK (host-only default; explicitly configured direct-preferred or relay-only TLS TURN). See [developer SDK entrypoints](docs/SDK_ENTRYPOINTS_TR.md) and [browser peer SDK](docs/PEER_BROWSER_SDK_TR.md).
- Real ACP v1 stdio child processes for Gemini CLI (`gemini --acp`), Codex ACP (`codex-acp`), and Claude Agent ACP (`claude-agent-acp`).
- Provider initialization and session creation, prompt submission, streamed response events, process shutdown, timeouts, and unexpected-exit recovery.
- Session-owner-controlled, one-time ACP permission decisions. Requests expire and are cancelled by default; persistent "always allow" decisions are not accepted.
- Owner-only active prompt cancellation via the local API and dashboard: the request is not treated as confirmed until the provider's original prompt response reports cancellation. Browser submissions correlate a fresh request nonce with the server run ID.
- Separate process per session and working directories confined to `UAP_WORKSPACE_ROOT`.
- Active session records are marked failed after restart because the old provider processes cannot be assumed to still exist.
- Versioned SQLite schema migration (exact v1 to v2), foreign-key constraints, transaction-backed writes, and indexed room/session lookups.
- Coordinate-frame definitions that distinguish viewport/window/screen/game-world spaces and refuse guessed mappings.
- Adapter registration and capability discovery; discovery does not grant permission.
- Room-scoped local MCP stdio server registration, initialization, bounded tools/list and tools/call, and revision-aware legacy tools/list_changed handling (mark cached catalogs stale immediately; on-demand bounded refresh; reject duplicate identifiers).
- MCP server registration/removal restricted to room owners; child processes launched without a shell, with a workspace-root-constrained working directory and explicitly selected inherited environment-variable names.
- MCP tool calls require an exact per-session/per-tool room grant, create audit/action records, and remain unverified until a separate evidence-backed verification mechanism exists.
- Optional read-only native desktop observation via the MIT-licensed Touchpoint 0.3.0 Python sidecar (Windows UIA, macOS Accessibility, Linux AT-SPI2); disabled by default, labels opt-in, no values/actions/screenshots forwarded. Real Windows UIA structural projection was verified against an isolated own WinForms fixture in GitHub CI, not a general user desktop.
- Read-only local Chromium observation via CDP: accessible interactive roles/states and viewport geometry, with labels/title disabled unless explicitly opted in. Cookies, storage, form values, page text, and screenshots are not collected; only the page origin is retained, while URL paths and query strings are discarded.
- Baseline platform, environment, SQLite restart, and HTTP security tests.

## Known limitations

- Production authentication and secure session/token validation are not implemented. Production startup is deliberately blocked.
- The current development identity accepts caller-provided identity only when UAP_ENABLE_INSECURE_DEV_AUTH=true and only binds to loopback. It is not authentication.
- SQLite persistence currently uses transactional snapshot upserts to preserve existing domain validation. This is a migration bridge, not yet optimized for high write volume or large datasets.
- The implementation uses Node's built-in node:sqlite module. It is still experimental in Node.js 22 and a release candidate in current Node.js 24 documentation; review this stability status before production use.
- The ACP runtime is implemented, but provider smoke tests require the corresponding CLI to be installed and authenticated on the host. GitHub CI exercises the protocol with a fake ACP subprocess, not paid provider accounts.
- Browser observation currently supports local Chromium/Chrome only through CDP. It does not automate page actions or run arbitrary JavaScript, and does not support Firefox/WebKit. CI exercises a fake CDP transport; opt-in local Chromium smoke also succeeded against synthetic pages. Verify your own browser/profile before relying on the observer.
- Native desktop observation is an optional, read-only Touchpoint sidecar. It is disabled by default. A native Windows own-window fixture passed on hosted CI; it has not been smoke-tested on the user's Windows host or arbitrary native apps. It exposes only window discovery and bounded accessibility roles/states/geometry; no text values, screenshots, or actions are returned. Touchpoint is Alpha, so app-specific UIA behavior may vary.
- Child processes still run under the platform server's operating-system account. A working-directory boundary and provider-specific environment allowlist are not an OS sandbox; do not expose this local-development runtime to untrusted users.
- Provider-side tool implementations are not guaranteed to request ACP permission for every action. ACP approval handling is fail-closed when a request is made, but it does not replace provider sandbox settings or OS isolation.
- MCP server registrations are currently in memory and must be added again after restart. Only local stdio and the legacy 2025-era lifecycle are implemented; remote Streamable HTTP, OAuth, the 2026-07-28 stateless protocol, resources/prompts, sampling and elicitation are not yet supported. Windows .cmd/.bat wrappers are rejected; use a native executable with explicit arguments.
- Local MCP child processes run with the platform account. Working-directory and environment controls are not an OS sandbox; use only trusted servers.
- There is no secret manager, full plugin manifest lifecycle, complete cross-environment Context Engine, universal live game or desktop action executor, or production dashboard. The host-owned game/application adapters require explicit trusted readers; real external application and game integration still needs its own verification.

## Requirements

- Node.js 22.13 or newer (Node.js 24 recommended for evaluation)
- Bun (used to install from the committed bun.lock)

## Install and validate

~~~bash
bun install --frozen-lockfile
npm run check
npm test
npm run build
~~~

The included GitHub Actions matrix targets Node.js 22 and 24 on Linux and Windows. A 28 December checkpoint passed the four jobs, including the separate native Windows synthetic npm shim smoke. The Windows suite retains one existing POSIX-signal-specific skip and the Linux-only local MVP smoke is not a Windows acceptance test. Check the exact commit and run before relying on CI, process-tree cleanup, real provider accounts or desktop support.

## Offline smoke test (Linux or WSL)

Run `npm run smoke` after installing the locked dependencies. The command compiles the server and checks an isolated, loopback-only process using temporary SQLite and bundled fake Gemini, Codex, Claude and MCP fixtures. It does not use real provider accounts, existing project data, or external services. It validates room templates, isolated sessions, consent, permissioned tool calls, replay prevention and restart persistence. Temporary test data is removed at exit. Native Windows execution of this smoke script is not yet supported; the regular unit/integration tests remain available.

See [Türkçe yerel demo](docs/LOCAL_SMOKE_TR.md) for steps and expected results; [local verification runner](docs/LOCAL_VERIFICATION_TR.md) explains the reproducible core and optional extended checks.

## Run a local development demo

Only use the insecure development identity on a private local machine. Never expose it to a LAN, public IP, reverse proxy, or untrusted user.

~~~bash
UAP_ENABLE_INSECURE_DEV_AUTH=true npm run dev
~~~

PowerShell:

~~~powershell
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
npm run dev
~~~

Open http://127.0.0.1:3000 for the Turkish local dashboard: explicitly select a local identity mode, create workspaces/rooms or instantiate templates, manage ACP sessions, submit prompts, inspect one-time permissions, choose messaging consent, and inspect room audit/grants/MCP metadata. Starting a provider is an explicit action; the dashboard does not log in or automatically grant permissions. The server defaults to 127.0.0.1:3000 and writes its database to ./data/universal-ai-platform.sqlite. Set UAP_DB_PATH to choose another location. ACP admission defaults to 12 live/starting sessions total and 6 per room; configure UAP_ACP_MAX_SESSIONS and UAP_ACP_MAX_SESSIONS_PER_ROOM up to 50. A local 50-session **mock subprocess** benchmark passed; it is not a real-provider performance guarantee. See [ACP fixture load test](docs/ACP_LOAD_TR.md). ACP child processes use ./workspaces by default; set UAP_WORKSPACE_ROOT to change the root. A session's workingDirectory parameter must be a relative path under that root. The data/ and workspaces/ directories are git-ignored. Set UAP_STORAGE=memory only when an explicitly disposable in-memory development store is needed.

All modes bind only to loopback. Identity-dependent calls require either an explicitly enabled isolated development header or the opt-in [local Bearer credential mode](docs/LOCAL_BEARER_IDENTITY_TR.md), which derives actor identity from a configured token fingerprint. The modes cannot be combined; body/query identities and implicit default actors are not supported. Cross-origin browser requests and non-local or mismatched-port Host headers are rejected. Host-local browser/desktop observing and adapter inspection require the default workspace owner role. Local Bearer protects against missing/wrong credentials and header spoofing in the tested local context, not same-OS process isolation or production identity. Production mode refuses to start.

## Browser observation setup

See [docs/BROWSER_OBSERVATION_SETUP.md](docs/BROWSER_OBSERVATION_SETUP.md) for an isolated local Chrome profile, loopback-only debugging endpoint, and the read-only observation API. Keep the debugging port private: Chrome DevTools access is privileged even though this adapter sends only read commands.

## Native desktop observation setup

See [docs/DESKTOP_TOUCHPOINT_SETUP.md](docs/DESKTOP_TOUCHPOINT_SETUP.md) for the optional read-only Touchpoint sidecar. It requires Python 3.10+ and Touchpoint 0.3.0, and is disabled unless UAP_TOUCHPOINT_ENABLED=true.

## Local MCP server setup

See [docs/MCP_SETUP.md](docs/MCP_SETUP.md) for connecting local MCP servers over stdio, discovering their tools, granting a specific agent session access to a specific tool, and revoking that grant. External tool output is untrusted; a tool call is not reported as verified.

## ACP provider setup

See [docs/ACP_SETUP.md](docs/ACP_SETUP.md) for installing Gemini CLI / Codex ACP / Claude ACP and starting a real local provider session from PowerShell. CI runs a fake ACP process; provider account smoke tests must be performed on the host where the real CLI is installed.

## Product principles

1. Bring your own AI; do not add a platform-owned planner.
2. Keep sessions private and independent by default.
3. Give rooms explicit resources, tools, and least-privilege permissions.
4. Prefer structured APIs and accessibility/DOM data, then events, then visual perception as a fallback.
5. Keep coordinate frames explicit; never infer window/screen offsets from viewport coordinates.
6. Treat tool discovery as metadata, not permission.
7. Verify state-changing actions with fresh evidence before reporting success.
8. Do not claim capabilities until code, tests, and runtime behavior demonstrate them.

## Development roadmap

See [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for the implementation sequence and [docs/ROADMAP.md](docs/ROADMAP.md) for milestone status. Security boundaries and known gaps are described in [docs/SECURITY.md](docs/SECURITY.md).

## Experimental peer messaging

The experimental peer SDK is isolated from local agent/tool execution. It uses private out-of-band invitations, HMAC/HKDF, AES-GCM, role-separated one-use signaling tickets, bounded SDP/ICE exchange, encrypted readiness and owner/guest close. The Node host and browser Web Crypto implementations interoperate in protocol tests; separate local Chromium contexts also exercise actual ICE/DTLS/SCTP and WebCrypto on loopback. Multi-device connectivity, live Cloudflare deployment and TURN remain unverified. Signaling never receives room display messages or AI results. See [peer message protocol](docs/PEER_MESSAGES.md), [host room SDK](docs/PEER_ROOM_HOST_API_TR.md) and [browser SDK](docs/PEER_BROWSER_SDK_TR.md).


## 26 Aralık yerel geliştirme ekleri (Türkçe)

- [Hazır oda kataloğu](docs/ROOM_CATALOG_TR.md) ve [yerel panel](docs/ROOM_CATALOG_UI_TR.md): yazılım, sorun giderme, araştırma, video düzenleme, tasarım, test ve yönetim için yedi sürümlü şablon. Öneriler yalnız metadata ve beyanlara dayanır; otomatik oda/ajan/izin/araç yürütme yoktur.
- [MCP katalog sınıflandırması](docs/MCP_ROOM_CLASSIFICATION_TR.md) ve [MCP öneri API'si](docs/MCP_ROOM_API_TR.md): yalnız yetkili kayıtlı MCP sunucusunun sınırlı kataloğunu kullanır, araç çağırmaz.
- [Yapısal bağlam SDK](docs/STRUCTURAL_CONTEXT_TR.md) ve [manuel HTTP uçları](docs/STRUCTURAL_CONTEXT_API_TR.md): daraltılmış veri, viewport/geometri farkları ve kanıta dayalı teşhis; manuel HTTP yapısal gözlemdir. Ayrı opt-in görsel ve Godot prototipleri aşağıdadır.
- [Eylem doğrulama SDK](docs/STRUCTURAL_ACTION_VERIFICATION_TR.md) ve [host-only doğrulama akışı](docs/HOST_STRUCTURAL_ACTION_RUNNER_TR.md): gerçek kanıt yoksa doğrulanamadı; yapısal gözlem ve yetki kontrollü mock executor testidir. Native işlem çalıştırma uç noktası yoktur.
- [Yerel Bearer kimliği](docs/LOCAL_BEARER_IDENTITY_TR.md): üretim dışı, localhost, token hash yapılandırması; OS sandbox ve gerçek hesap kimliği yerine geçmez.
- [Sahte ACP süreç yük testi](docs/ACP_LOAD_TR.md): 4/12/25/50 eşzamanlı canlı fake süreç; gerçek sağlayıcı maliyeti, yanıt hızı veya donanım kapasitesi garantisi değildir.

Tüm bu değişiklikler yerel kaynak kopyasında doğrulanmıştır. Başka kullanıcıların bilgisayarına/hesabına erişim, sunucuda AI çalıştırma, merkezi sonuç deposu, gerçek Cloudflare dağıtımı ve üretim güvenliği uygulanmış gibi değerlendirilmemelidir.
- [Cloudflare sinyalleşme referansı](docs/CLOUDFLARE_SIGNALING_TR.md) ve [deneysel P2P oda sayfası](docs/PEER_ROOM_UI_TR.md): yerel tarayıcı WebCrypto, yalnız SDP/ICE ve capability'den oluşan HTTP sinyal hizmeti; hiçbir dağıtım veya gerçek cihazlar arası bağlantı iddiası yoktur. Misafir Cloudflare hesabı kullanmaz; pilot oda açma açık operatör provisioning yetkisi ister. [Cloudflare fiyatlandırma kaynağı](https://developers.cloudflare.com/workers/platform/pricing/) Free Worker için 100.000 günlük istek bildirir; DO, yazma, CPU ve diğer kotalar ayrıca uygulanır. Uygulamanın ücretsiz çalışacağı henüz ölçülmedi.
- [SQLite yerel yedek/geri yükleme](docs/SQLITE_SNAPSHOT_TR.md): kaynak veritabanını değiştirmeden yeni, şema ve bütünlük kontrolünden geçmiş dosya oluşturur. Yedek hassas veriler içerebilir.

## Night development checkpoint (26 Dec 2026)
Independent local prototype continued from the 17:30 checkpoint. CDP document identity avoids stale IDs across reloads; bounded event samples contain only recognized notification kinds. P2P transport stops accepting new messages during disconnection and closes on persistent failure. Room viewer demotion withdraws consent and the HTTP runtime stops affected ACP sessions; messages are owner-only and paged. Local ACP/MCP RPC envelope handling rejects malformed data without crashing sibling sessions. Cloudflare is a signaling-only pilot; real device pairs, TURN, Cloudflare deployment, actual provider accounts and native Windows were not validated. See `docs/SECURITY.md`, `docs/STRUCTURAL_CONTEXT_API_TR.md`, `docs/PEER_BROWSER_SDK_TR.md` and `docs/PROJECT_VISION_TR.md`.

- Deneysel yerel 2B/3B oyun geliştirici SDK'sı: [Game State gözlem sözleşmesi](docs/GAME_STATE_SDK_TR.md). Genel oyun desteği veya ekran kontrolü değildir; açık host okuyucusu ve kullanıcı izni gerekir.
- Godot 4.x için açık opt-in 2B/3B node exporter ve gerçek motor fixture: [Godot SDK ayrıntıları](docs/GAME_STATE_SDK_TR.md#godot-4x-örnek-entegrasyonu-gerçek-motor-fixture).
- İsteğe bağlı yerel [görsel fallback SDK](docs/VISUAL_FALLBACK_TR.md): yapısal veri yetersizliğinde kaba görüntü değişimi, ham piksel aktarımı yok. Görsel anlamlandırmayı kullanıcının bağladığı AI yapar; UAP yeni görsel model geliştirmez.
- Deneysel [owner-local çoklu eş SDK](docs/PEER_OWNER_GROUP_TR.md): ayrı ikili şifreli bağlantılar ve açık hedefli fanout; misafir mesajı otomatik paylaşılmaz, tam grup mesh henüz yok.

- [Yerel dashboard rol görünürlüğü ve gerçek tarayıcı testi](docs/DASHBOARD_ROLES_TR.md): alan/oda yetkileri bağımsız ve son okunan kapsam olarak gösterilir; düzenleme işlemleri sunucuda ayrıca denetlenir.

- Cloudflare pilotunun [gerçek yerel workerd + Chromium testi](docs/CLOUDFLARE_SIGNALING_TR.md) başarılı: SQLite Durable Object üzerinden SDP, gerçek loopback RTC/WebCrypto üzerinden iki yönlü mesaj. Buluta dağıtım veya WAN/TURN testi değildir.

- Çoklu yerel P2P sahip arayüzü: `/peer-group`; en fazla 8 bağımsız misafir daveti, açık seçili alıcılara gönderim, tek misafir iptali ve sahip kapanışı. [Türkçe rehber ve yerel doğrulama](docs/PEER_OWNER_GROUP_TR.md).

### Birleşik yerel geliştirme

[Ürün kabul matrisi ve çalışma kılavuzu](docs/FULL_ROADMAP_TR.md), [oyun ortamı SDK’sı](docs/GAME_ENVIRONMENT_STREAM_TR.md) ve [ürün vizyonu](docs/PROJECT_VISION_TR.md).
