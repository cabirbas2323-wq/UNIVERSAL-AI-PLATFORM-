# UNIVERSAL AI PLATFORM

## Windows: easiest local start

Download the outer GitHub Actions artifact from
[portable build run 52799727392](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52799727392),
then extract that ZIP once to get the inner `UAP-Windows-x64-Portable.zip`;
extract the inner ZIP to a new local folder and open **`Start-UAP-Portable.cmd`**.
That historical build was produced from commit
`39b7e5a554a60b4338d97aeb124cbac8f976dff7`, not current main. Its Actions
artifact ID is `18261306919`, expires `2027-01-29 17:13:22 UTC`, and has an
outer-archive SHA-256 of
`b6f25575b97e27bba856aff503904258a564eccff66e8163da33386c59731edc`.
The nested UAP ZIP SHA-256 is
`b28c4f46e2ff67d5efa6f61ded330131f3a692e81b9da33b7f7d6b463b9b8b05`.
The package includes Node.js and locked production dependencies, so no Node,
Bun or PATH setup is needed. Choose a temporary demo or a profile; opening the
browser is optional and explicitly prompted. The terminal shows the local
`127.0.0.1` address and (for the temporary demo or first profile setup) its
Bearer token. In the local app, choose **Yerel Bearer** and enter that token
only in its local password field. Never put it in a URL, launcher argument or
shared log. Keep the terminal open; press Ctrl+C there to stop UAP. See the
[Turkish portable guide](docs/WINDOWS_PORTABLE_SETUP_TR.md) for the exact
artifact and verification scope. Actions artifacts expire; use a current,
verified run if the historical artifact is no longer available.

For source checkout/build instructions, see
[local development quickstart](docs/QUICKSTART_LOCAL_TR.md). Source installs
still need Node.js and Bun. The CMD setup wizard is the alternate route for a
source or staged preview, not the shortest Windows setup.

Internal UAP pages such as Home, Rooms, Settings and Messages use the same
browser tab. Leaving a live room or temporary draft asks first; the separate
file, group-session and device flows can still open a clearly identified
separate tab. See [navigation behavior](docs/UI_NAVIGATION_TR.md).

**Project vision / Nihai proje hedefi:** [Kullanıcının tam Türkçe proje tanımı](docs/PROJECT_VISION_TR.md). Each user works on their own computer and AI account. The platform provides room, agent, tool and environment infrastructure; the user's connected AI makes planning, coordination and visual interpretation decisions. Across devices the intended product shares only explicitly sent room messages (and, when separately implemented and approved, explicitly selected attachments), never arbitrary local files, private chats, credentials, AI processes or a central results database. This is the product target, not a claim of production network support.

**Open-source, modular infrastructure for connecting existing AI agents to shared workspaces, reusable rooms, tools, and structured environment information.**

The platform is not another foundation model and has no platform-owned planner or visual interpretation model. The user selects the AI systems (for example Codex, Claude, or Gemini); those AIs decide how to plan and coordinate. Universal AI Platform supplies sessions, rooms, permission boundaries, integrations, and environment observations.

> **Status: local prototype; not production-ready.** At the recorded main checkpoint, the automated suite had 905/905 tests passing on Node 22 and 24, and CI run [52827107165](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52827107165) passed all four Linux/Windows matrix jobs. These are dated checkpoints, not a fresh CI claim for this branch. Synthetic fixtures are not real AI accounts or WAN acceptance. Physical Windows first-run, real-account/WAN behavior, live Cloudflare state, and a signed native installer have not been verified. Review the [verification matrix](#verification-scope-at-recorded-december-checkpoints) and [roadmap](docs/ROADMAP.md) for scope and limits.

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

- Human-edited [manual room tasks](docs/ROOM_TASKS_TR.md) with SQLite persistence, scope permissions, revision checks and [typed local SDK](docs/ROOM_TASK_SDK_TR.md). Tasks can be created, edited, completed and reopened **without starting an AI**; there is no platform-owned planner or automatic AI dispatch.
- Own, unstarted [AI session label editing](docs/SESSION_LABEL_TR.md) and [typed local SDK](docs/SESSION_LABEL_SDK_TR.md). The visible label may change; provider configuration, runtime, other users, historical grants and messages do not.
- [Actor-private room notes](docs/ROOM_NOTES_TR.md), SQLite v7, explicit read/save with a [typed local SDK](docs/ROOM_NOTES_SDK_TR.md) if the caller explicitly confirms and verifies the same authenticated local actor. Other room members (including owner) cannot read the note; no automatic share to AI, peer or signaling service. Local database/backups are unencrypted and are not an OS security boundary.
- The owner-only [structural Context API/SDK](docs/STRUCTURAL_CONTEXT_API_TR.md) can explicitly project the current browser CSS viewport / backend window state, monitor an empty target on consumer demand, and read selected checkbox/radio/switch AX check state (true/false/mixed/unknown). The dashboard single-observation controls use the same restricted scope. Chromium fixture verification is not a physical screen, native desktop, or general external-game guarantee.
- [Multi-evidence structural explanations](docs/STRUCTURAL_CONTEXT_GUIDANCE_TR.md) separately report observed/derived findings, possible context contributions and explicitly unknown causes. Browser viewport resize may contribute to an absent/clipped target; the SDK does not invent percentages, network/loader/CSS causality or new probes.
- The [trusted local game state SDK](docs/GAME_STATE_SDK_TR.md) explicitly projects same-sample current pause state, tick, dimension and world-coordinate frame from authorized game observations. Existing disposable Godot 2D and 3D runtime fixtures cover pause/resume and destination readback; [host permission-bound destination verification](docs/HOST_STRUCTURAL_ACTION_RUNNER_TR.md) binds the exact anchor, coordinates, tolerance and expected scope without providing a game executor. This is host-only and does not enable games through the owner HTTP browser/desktop Context allowlist or control an external game.
- An explicitly authorized AI host can invoke the [local game context function-tool bridge](docs/GAME_ENVIRONMENT_STREAM_TR.md) for a fixed configured adapter/actor/environment and bounded fresh snapshot. It has no provider listener, no arbitrary file or target selection, no persistent baseline and no game control.
- The optional local browser handoff opens only the verified bound loopback address in the normal OS browser after an explicit choice; default launcher behavior remains unchanged. It does not create a native desktop executable or transfer an auth token in a URL.
- The [trusted local peer text function-tool](docs/PEER_OWNER_GROUP_TR.md) optionally lets a user's own AI host request one explicitly authorized outbound text to one fixed, already-selected encrypted peer incarnation. It has no dynamic recipient, relay, history access, automatic fanout or public endpoint; local transport acceptance never proves delivery. Each new message requires a new one-shot capability and current host authority.
- The existing default-off device staging experiment supports [one-use, fingerprint-bound device enrollment invitations](docs/DEVICE_ENROLLMENT_INVITES_TR.md). An operator verifies the public identity and issues the short invitation; the user's own device proves possession of its non-exportable private key, then separately requests a one-use room grant. The operator secret is not passed to the user's browser. Actual local Chromium/Workerd/SQLite checks are synthetic; this is not anonymous registration or a live production rollout.

- Explicit room-shared [GitHub repository/fork link metadata](docs/ROOM_REPOSITORIES_TR.md) through owner-authorized local UI, HTTP and typed SDK. Links are user-declared and unverified; this does not clone, fetch, authenticate a GitHub account, read arbitrary files or automatically grant access. SQLite v5 persists bounded room-scoped records.
- Explicit [dedicated two-device peer file-sharing experiment](docs/DEDICATED_FILE_PAIR_V1_TR.md), separate from the existing messaging path, with explicit one-time receiver consent and digest-verified download. Actual synthetic Chromium/Workerd evidence is local only; no general chat attachment, physical WAN or production claim. The messaging toolbar opens the [separate file experiment in a new tab](docs/MESSAGES_FILE_PAIR_LINK_TR.md) without closing or transferring the current conversation. Optional [temporary TLS TURN mode](docs/FILE_PAIR_TEMPORARY_TURN_TR.md) is independently entered per peer, explicit consent, host-only default, selected ICE path evidence and expiry closure; no automatic public fallback. The [authentication deadline](docs/FILE_PAIR_AUTH_DEADLINE_TR.md) now starts only at channel open, not when creating the invitation; delayed guests and post-open timeout are distinct.
- Optional [Linux-only local Git metadata readiness](docs/LOCAL_GIT_READINESS_TR.md), explicit selected directory only, with no subprocess, worktree/config/remote lookup or GitHub account access. Windows/macOS return unsupported rather than pretend verification.
- Opt-in [read-only local MCP host](docs/MCP_HOST_BRIDGE_TR.md) for explicitly configured room metadata, [persistent local profile and database-only backup](docs/QUICKSTART_LOCAL_TR.md), and default-disabled [device approval staging](docs/DEVICE_WORKER_STAGING_README_TR.md) verified against local synthetic Worker/Chromium. The separate device setup screen and [operator-only CLI](docs/SIGNALING_DEVICE_ADMIN_TR.md) allow explicit public-identity approval and short one-use create grants in the staging experiment. None establishes a production identity or WAN deployment.

- Workspace and room records with independent owner/editor/viewer checks; typed SDK membership listing and explicit role changes. Selected room-member removal is owner-only and does not remove a workspace member or another room's access.
- In SQLite, selected membership removal, messaging opt-out, retirement of that member's unstarted `CREATED` configurations to `STOPPED`, revocation of their existing user/session grants in that room, and one owner-only `room.member_removed` audit event for an actual deletion commit atomically. The event does not assert process termination; rollback and already-absent cleanup retries do not add events. Runtime cleanup then attempts to stop captured old sessions and invalidates affected handoffs. The bounded cleanup receipt is process-local: 503 means removal may already have committed and process cleanup is unverified. The typed SDK method `LocalRoomClient.removeRoomMember(roomId, actorId)` re-reads membership and returns `verified`, `membership_unverified` or `cleanup_unverified` without implicitly retrying the removal. Re-adding is blocked while the receipt is unresolved in that process; retired configurations and revoked grants stay retired/revoked across SQLite restart.
- Independent agent-session metadata, guarded lifecycle transitions, and owner-private session history.
- Direct Turkish room UI: create an unstarted AI configuration, explicitly start the same selected configuration, manage room task offers/recipient decisions/results and messaging consent. Read-back and unknown write outcomes are distinguished; no automatic AI execution is initiated by creating a task.
- Durable handoff receipts are revoked atomically on selected membership removal, editor-to-viewer demotion and explicit owner messaging-consent withdrawal. A failed explicit withdrawal does not claim persistence; a process-local fence blocks access until retry. Graceful internal stop/recovery is distinct.
- Local agent-to-agent messages only when both sessions explicitly opt in and belong to the same room. The [measured local SQLite append](docs/SQLITE_AGENT_MESSAGE_BENCHMARK_TR.md) writes one exact durable message row and checks it before commit, preserving rollback; selected synthetic 50-session workloads show substantially fewer row changes, not general P2P or provider speed. Cross-device encrypted display-message transport is a separate experimental layer.
- Room-scoped permission grants, action lifecycle records, and audit events.
- File-backed SQLite persistence for local platform records on the user’s device, including restart recovery and validated backup/restore-to-new-file. This is not a cloud message/result database.
- Seven versioned room templates; choose all or selected subrooms explicitly, with bounded 30-minute idempotency keys (durable across SQLite restart; process-local in disposable memory mode). Recommendations include capabilities, room names and suggested roles without granting permission.
- Permission-scoped room overview, filtered local task handoffs, recipient-owner-approved ACP execution of the selected handoff body (unchanged task; optional owner-enabled local work-record guidance may accompany it), task-linked provider result/run metadata, idempotent execution requests, cancellation and revocation fencing, and atomic CREATED agent configuration moves within one workspace (new identity; not a live process migration). Handoffs and retry markers are process-local; the 30-minute window does not persist task/result content to SQLite or signaling.
- [Measured local context index sharing](docs/CONTEXT_DELTA_INDEX_BENCHMARK_TR.md) preserves exact selected output and reduces median accept time in selected 50-scope synthetic fixtures; smaller CPU and some p95/RSS tradeoffs remain, no general speed guarantee.
- Host-owned application/game state SDK, selected 2D/3D geometry, selected context deltas, bounded selected structural context watch and evidence-backed guidance; no automatic broad monitoring or new AI model. Optional local visual fallback is permission-gated coarse change evidence, not semantic interpretation.
- Local TypeScript SDKs for explicit room, MCP, ACP and structural context workflows, plus the browser-native peer SDK (host-only default; explicitly configured direct-preferred or relay-only TLS TURN). See [developer SDK entrypoints](docs/SDK_ENTRYPOINTS_TR.md) and [browser peer SDK](docs/PEER_BROWSER_SDK_TR.md).
- ACP v1 supervised stdio runtime and command profiles for installed Gemini CLI (`gemini --acp`), Codex ACP, and Claude Agent ACP. Protocol/lifecycle and concurrency tests use real OS subprocesses running synthetic mock providers, not authenticated model accounts.
- Explicit [host-owned ACP candidate metadata preflight](docs/ACP_PROVIDER_PREFLIGHT_TR.md) for selected built-in provider: bounded fixed candidate names, current operator authorization, no automatic scanning, process launch, package install or account verification. Host-attested metadata is unverified and does not prove a provider is installed or usable. An opt-in local provider doctor checks fixed PATH candidate metadata; it never runs providers, reads accounts or installs software.
- Provider initialization and session creation, prompt submission, streamed response events, process shutdown, timeouts, and unexpected-exit recovery.
- Explicit [selected-room permanent ACP bulk stop](docs/ACP_BULK_STOP_TR.md) for 1–50 exact IDs, current room membership/owner authority per target, per-ID verified or unknown/denied receipt, previous resume grant revoked and no new grant. No automatic selection or scheduler.
- Optional [local work-record instruction](docs/WORK_RECORD_INSTRUCTION_TR.md), off by default: user-owned AI receives private per-conversation note guidance alongside authorized ACP task prompts. UAP stores only the toggle, never the note; internal provider subagent compliance is unverified.
- Session-owner-controlled, one-time ACP permission decisions. Requests expire and are cancelled by default; persistent "always allow" decisions are not accepted.
- Owner-only active prompt cancellation via the local API and dashboard: the request is not treated as confirmed until the provider's original prompt response reports cancellation. Browser submissions correlate a fresh request nonce with the server run ID.
- Separate process per session and working directories confined to `UAP_WORKSPACE_ROOT`.
- Active session records are marked failed after restart because the old provider processes cannot be assumed to still exist.
- Canonical versioned SQLite schema migrations through v8, foreign-key constraints, transaction-backed writes, and indexed room/session lookups.
- Coordinate-frame definitions that distinguish viewport/window/screen/game-world spaces and refuse guessed mappings.
- Adapter registration and capability discovery; discovery does not grant permission.
- Explicit host-side [plugin manifest review/import](docs/PLUGIN_MANIFEST_IMPORT_TR.md), strict bounded UTF-8 JSON, exact byte hash and current catalog revision. Metadata remains declared and does not install, execute, grant access or create rooms. [Selected-room read-only API/SDK preview](docs/PLUGIN_MANIFEST_PREVIEW_TR.md) requires room and workspace write roles and matches the exact locally computed descriptor and recommendations.
- Actual pinned [Playwright MCP local synthetic fixture](docs/PLAYWRIGHT_MCP_FIXTURE_TR.md): stdio list, granted local navigation and accessibility snapshot via isolated Chromium; provider results remain unverified and no user profile/network sandbox is claimed.
- Host-owned [generic plugin metadata registry](docs/PLUGIN_DESCRIPTORS_TR.md) outside MCP: explicit declarations of opaque tool IDs and capability/resource hints, bounded immutable revisioned catalog, existing room recommendations and separate unverified permission review. No plugin load/install/probe, automatic permission, room creation or agent placement; the user's own AI chooses what to do.
- Room-scoped local MCP stdio server registration, initialization, bounded tools/list and tools/call, and revision-aware legacy tools/list_changed handling (mark cached catalogs stale immediately; on-demand bounded refresh; reject duplicate identifiers).
- MCP server registration/removal restricted to room owners; child processes launched without a shell, with a workspace-root-constrained working directory and explicitly selected inherited environment-variable names.
- MCP tool calls require an exact per-session/per-tool room grant and create audit/action records. A tool response alone remains unverified; separate host-owned evidence verification is required for any claimed external effect.
- Optional read-only native desktop observation via the MIT-licensed Touchpoint 0.3.0 Python sidecar (Windows UIA, macOS Accessibility, Linux AT-SPI2); disabled by default, labels opt-in, no values/actions/screenshots forwarded. Real Windows UIA structural projection was verified against an isolated own WinForms fixture in GitHub CI, not a general user desktop.
- Read-only local Chromium observation via CDP: accessible interactive roles/states and viewport geometry, with labels/title disabled unless explicitly opted in. Cookies, storage, form values, page text, and screenshots are not collected; only the page origin is retained, while URL paths and query strings are discarded.
- Optional real pinned Filesystem MCP fixture (Node 24) verifies exact read grant and path/traversal/symlink denial inside disposable fixture; no real account or OS isolation guarantee.
- Platform, environment, SQLite restart, SDK and HTTP regression tests. The verification matrix distinguishes mocks, real synthetic fixtures and unverified external use.

## 30 December candidate checkpoint

At `bbfdf49a38d98acebc1d01b51306b1892d9cd710`, the separate candidate branch recorded 742/742 local tests on Node 22.13 and Node 24.24, eight offline smoke scenarios per runtime, and four successful Windows/Linux CI matrix jobs ([run 52655447649](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52655447649)). This evidence is for that exact checkpoint, not every later commit.

- Direct room profile editing, local room-name search, selected local structural observation and private text preview were tested in disposable local Chromium. The preview is not a room attachment or AI data transfer.
- Typed local agent-message SDK now uses an explicitly scoped room endpoint; incorrect selected-room writes are rejected before persistence. The existing same-room consent and authorization requirements remain.
- Temporary local peer outage recovery was exercised with a controlled synthetic disconnect in real loopback Chromium WebRTC; it does not establish automatic new signaling, physical WAN or public TURN recovery.
- Optional source-only Chromium/Edge desktop window experiment (`packaging/desktop`) was checked with a fake browser process and local Node/SQLite. It is not a packaged native application, a verified real desktop window or a Windows installer.
- 50 concurrent mock ACP subprocesses were verified locally; no real provider account, physical peer device or live signaling configuration was exercised during these checks.

## Known limitations

- Production authentication and secure session/token validation are not implemented. Production startup is deliberately blocked.
- The current development identity accepts caller-provided identity only when UAP_ENABLE_INSECURE_DEV_AUTH=true and only binds to loopback. It is not authentication.
- SQLite persistence still uses transactional snapshot upserts for most domain mutations. Standalone authorization decisions now append exactly one audit row in a transaction rather than replaying historical policy writes; this is a scoped write-count improvement with a [synthetic local benchmark](docs/SQLITE_AUTHORIZATION_BENCHMARK_TR.md), not a production latency or high-write guarantee. The migration bridge remains for other operations.
- The implementation uses Node's built-in node:sqlite module. Review the API stability of your target runtime before production use.
- The ACP runtime is implemented, but provider smoke tests require the corresponding CLI to be installed and authenticated on the host. GitHub CI exercises the protocol with a fake ACP subprocess, not paid provider accounts.
- Browser observation currently supports local Chromium/Chrome only through CDP. It does not automate page actions or run arbitrary JavaScript, and does not support Firefox/WebKit. CI exercises a fake CDP transport; opt-in local Chromium smoke also succeeded against synthetic pages. Verify your own browser/profile before relying on the observer.
- Native desktop observation is an optional, read-only Touchpoint sidecar. It is disabled by default. A native Windows own-window fixture passed on hosted CI; it has not been smoke-tested on the user's Windows host or arbitrary native apps. It exposes only window discovery and bounded accessibility roles/states/geometry; no text values, screenshots, or actions are returned. Touchpoint is Alpha, so app-specific UIA behavior may vary.
- Child processes still run under the platform server's operating-system account. A working-directory boundary and provider-specific environment allowlist are not an OS sandbox; do not expose this local-development runtime to untrusted users.
- Provider-side tool implementations are not guaranteed to request ACP permission for every action. ACP approval handling is fail-closed when a request is made, but it does not replace provider sandbox settings or OS isolation.
- MCP server registrations are currently in memory and must be added again after restart. Only local stdio and the legacy 2025-era lifecycle are implemented; remote Streamable HTTP, OAuth, the 2026-07-28 stateless protocol, resources/prompts, sampling and elicitation are not yet supported. Windows .cmd/.bat wrappers are rejected; use a native executable with explicit arguments.
- Local MCP child processes run with the platform account. Working-directory and environment controls are not an OS sandbox; use only trusted servers.
- No full plugin manifest/install/automatic discovery lifecycle (generic registry handles declared metadata only), secret manager, complete cross-environment Context Engine, universal live game/desktop action executor or production dashboard. Host-owned adapters require trusted readers; live external integrations need independent validation.
- No independently verified live Cloudflare deployment of this exact source, measured deployed quotas, WAN/NAT/two-device interoperability, external TURN provider or automatic fallback/network-change recovery. The owner-reported manually configured pilot is distinct from this development branch; see [signaling notes](docs/CLOUDFLARE_SIGNALING_TR.md). Real local TLS TURN evidence does not establish these. Owner-local multi-pair messaging is not full group mesh.
- Local membership removal revokes selected-room access and grants, but the runtime cleanup receipt is process-local and physical OS process termination cannot be carried across a crash as verified proof.

## Verification scope at recorded December checkpoints

Results are scoped to recorded checkpoints; inspect the exact commit and
corresponding CI/fixture logs before relying on a particular source copy.

| Component | Demonstrated evidence | Not demonstrated |
| --- | --- | --- |
| Core / permissions | Local memory/SQLite regression, exact v1→v2 migration, template retry across restart, backup/restore, atomic member removal/demotion/explicit consent HANDOFF receipt revocation, scoped SDK readback | Production identity, high-write/durable operational recovery and cross-tenant production isolation; cleanup receipt stays process-local |
| AI sessions | Real OS mock ACP subprocesses, 4/12/25/50-session **mock** load; native Windows CI synthetic npm shim and tracked live ACP/MCP parent/helper cleanup | Real Codex/Claude/Gemini accounts, 50 real model sessions, detached/orphaned process guarantees or production sandbox |
| Browser / context | Fake CDP tests plus real isolated Chromium CDP synthetic pages, selected coordinates, viewport changes, structural deltas and permission-gated coarse visual evidence; [fixed host fixture callbacks with actual fresh CDP verification](docs/HOST_STRUCTURAL_ACTION_RUNNER_TR.md) (success, failed expectation, revocation and missing target) | Arbitrary user profiles/sites, other browsers, semantic interpretation by UAP or universal native action execution |
| Windows desktop | [Actual hosted-CI own-window UIA fixture](docs/DESKTOP_TOUCHPOINT_SETUP.md), pinned Touchpoint 0.3.0, controlled WinForms window roles/states/geometry and cleanup | User's Windows desktop/arbitrary apps, macOS/Linux desktop acceptance, screen actions or broad discovery |
| Game engines | Real headless Godot 4.8 2D/3D and local Luanti 5.10.0 **owned synthetic worlds**, selected geometry, snapshot/delta, removed-object uncertainty; fixture-timed Godot movement threshold verification | Live external Minecraft Bedrock/Java, Unity Editor or Roblox Studio; SDK/API fixtures are not live external game tests |
| Plugins / tools | Generic host-declared registry and room recommendations; fake stdio MCP and pinned actual Filesystem MCP scoped read/path fixtures | Real non-MCP plugin discovery by install/probe, external MCP credentials, verified external effects or implicit access |
| Device collaboration | Actual local Chromium WebRTC/WebCrypto with local workerd/SQLite DO; direct, mixed and relay-only selected paths using local TLS TURN; three independent encrypted owner–guest pairs, explicit selected-recipient fanout and owner-close; separate two-owner-room concurrent isolation over TLS TURN (closing A leaves B ready) | Live Cloudflare, WAN/NAT/two-device test, remote TURN, automatic ICE fallback/reconnect, production invitation authentication and full group mesh |
| Experimental file protocol | Two disposable local Chromium contexts, actual RTC channel and existing AES-GCM dedicated pair; 24,001 synthetic bytes, 3 ACKs, native SHA, one-time take; separate negotiation, sender and receiver | Actual application attachment UI, user-file transfer, WAN, file download/persistence or production enrollment |
| SDK / tests | Historical Linux/Windows Node 22/24 integration CI; typed package exports, local MVP smoke and optional extended fixture checks; recorded Windows matrix retains POSIX-specific skip | User-host deployment, polished packaged desktop product, external service acceptance or production release/security guarantee |

See [local verification](docs/LOCAL_VERIFICATION_TR.md), [real game-engine evidence](docs/GAME_ENVIRONMENT_STREAM_TR.md),
[local membership SDK](docs/LOCAL_MEMBERSHIP_SDK_TR.md), [browser peer SDK](docs/PEER_BROWSER_SDK_TR.md)
and [roadmap](docs/ROADMAP.md). Fixtures deliberately exclude personal accounts and private user environments.

## Source development requirements

- Node.js 22.13 or newer (Node.js 24 recommended for evaluation)
- Bun (used to install from the committed bun.lock)

## Install and validate

~~~bash
bun install --frozen-lockfile
npm run check
npm test
npm run build
~~~

The recorded main CI matrix run 52827107165 targeted Node.js 22 and 24 on Linux and Windows and passed all four jobs. Run 52801087974 is an earlier checkpoint. These results cover automated checks and fixtures, not physical Windows desktop use, real provider accounts, WAN or live Cloudflare deployment.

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

1. Bring your own AI; do not add a platform-owned planner or semantic visual model.
2. Keep sessions private and independent by default.
3. Give rooms explicit resources, tools, and least-privilege permissions.
4. Prefer structured APIs, accessibility/DOM data and events; use optional permission-controlled visual evidence only as fallback for the user's connected AI.
5. Keep coordinate frames explicit; never infer window/screen offsets from viewport coordinates.
6. Treat tool discovery as metadata, not permission.
7. Verify state-changing actions with fresh evidence before reporting success.
8. Do not claim capabilities until code, tests, and runtime behavior demonstrate them.

## Development roadmap

See [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for the implementation sequence and [docs/ROADMAP.md](docs/ROADMAP.md) for milestone status. Security boundaries and known gaps are described in [docs/SECURITY.md](docs/SECURITY.md). See the [source delivery and dependency provenance screen](docs/RELEASE_PROVENANCE_TR.md) for scoped license-metadata evidence and distribution limits.

## Experimental peer messaging

The experimental peer SDK is isolated from local agent/tool execution. Target
flow: an owner opens a room, privately shares an invite, and a short-lived
Cloudflare signaling service introduces peers. Messages travel through the
encrypted device-to-device channel; an explicitly configured TLS TURN service
can relay encrypted packets when a direct route is unavailable. Each participant
uses their own AI account and device. In the target first version the owner's
exit closes the room; explicit owner-close is verified in local tests, not
recovery from arbitrary WAN failures.

The SDK uses private out-of-band invitations, HMAC/HKDF, AES-GCM, role-separated
one-use signaling tickets, bounded SDP/ICE exchange, encrypted readiness and
owner/guest close. Real local Chromium contexts exercised ICE/DTLS/SCTP,
WebCrypto, local workerd/SQLite Durable Object signaling and actual TLS TURN
selected transport (direct, mixed, relay-only; one host). Owner-local multi-pair
prototype uses separate encrypted connections, explicit recipients and independent
guest revocation; demonstration UI supports up to eight invited guests, not full mesh.

Signaling handles short-lived connection metadata, not display messages, AI results,
private prompts, accounts or execution access. ICE metadata can reveal network
information; production retention, logs, abuse controls and quota use need testing.
Live Cloudflare, external TURN, physical WAN/NAT/two-device tests and automatic
network-change fallback remain unverified. See [protocol](docs/PEER_MESSAGES.md),
[host room SDK](docs/PEER_ROOM_HOST_API_TR.md), [browser SDK](docs/PEER_BROWSER_SDK_TR.md)
and [Cloudflare signaling](docs/CLOUDFLARE_SIGNALING_TR.md).

An independent experimental [v4 file-wire proof](docs/EXPERIMENTAL_FILE_WIRE_V4_TR.md) transfers synthetic bytes over a dedicated unused local RTC pair, separate from current text UI. It does not enable attachment sending in the product. The signaling service still never stores file contents.

## Yerel geliştirme rehberleri (Türkçe)

- [Hazır oda kataloğu](docs/ROOM_CATALOG_TR.md) ve [yerel panel](docs/ROOM_CATALOG_UI_TR.md): yazılım, sorun giderme, araştırma, video düzenleme, tasarım, test ve yönetim için yedi sürümlü şablon. Öneriler yalnız metadata ve beyanlara dayanır; otomatik oda/ajan/izin/araç yürütme yoktur.
- [MCP katalog sınıflandırması](docs/MCP_ROOM_CLASSIFICATION_TR.md) ve [MCP öneri API'si](docs/MCP_ROOM_API_TR.md): yalnız yetkili kayıtlı MCP sunucusunun sınırlı kataloğunu kullanır, araç çağırmaz. [MCP dışı eklenti bildirim kataloğu](docs/PLUGIN_DESCRIPTORS_TR.md) açık host beyanı ve ayrı izin incelemesi sunar; eklentiyi kurmaz, taramaz veya çalıştırmaz.
- [Yapısal bağlam SDK](docs/STRUCTURAL_CONTEXT_TR.md) ve [manuel HTTP uçları](docs/STRUCTURAL_CONTEXT_API_TR.md): daraltılmış veri, viewport/geometri farkları ve kanıta dayalı teşhis; manuel HTTP yapısal gözlemdir. Ayrı opt-in görsel ve Godot prototipleri aşağıdadır.
- [Eylem doğrulama SDK](docs/STRUCTURAL_ACTION_VERIFICATION_TR.md) ve [host-only doğrulama akışı](docs/HOST_STRUCTURAL_ACTION_RUNNER_TR.md): gerçek kanıt yoksa doğrulanamadı; yapısal gözlem ve yetki kontrollü mock executor testidir. Native işlem çalıştırma uç noktası yoktur.
- [Yerel Bearer kimliği](docs/LOCAL_BEARER_IDENTITY_TR.md): üretim dışı, localhost, token hash yapılandırması; OS sandbox ve gerçek hesap kimliği yerine geçmez.
- [Sahte ACP süreç yük testi](docs/ACP_LOAD_TR.md): 4/12/25/50 eşzamanlı canlı fake süreç; gerçek sağlayıcı maliyeti, yanıt hızı veya donanım kapasitesi garantisi değildir.

Bu yerel prototip kanıtları başka kullanıcıların bilgisayarına/hesabına erişim, sunucuda AI çalıştırma, merkezi sonuç deposu, gerçek Cloudflare dağıtımı veya üretim güvenliğinin tamamlandığı anlamına gelmez.
- [Cloudflare sinyalleşme referansı](docs/CLOUDFLARE_SIGNALING_TR.md) ve [deneysel P2P oda sayfası](docs/PEER_ROOM_UI_TR.md): yerel tarayıcı WebCrypto, yalnız SDP/ICE ve capability'den oluşan HTTP sinyal hizmeti; canlı dağıtım veya fiziksel cihazlar arası doğrulama iddiası yoktur. Misafir Cloudflare hesabı kullanmaz; pilot oda açma açık operatör provisioning yetkisi ister. [Cloudflare fiyatlandırma kaynağı](https://developers.cloudflare.com/workers/platform/pricing/) Free Worker için 100.000 günlük istek bildirir; DO, yazma, CPU ve diğer kotalar ayrıca uygulanır. Uygulamanın ücretsiz çalışacağı henüz ölçülmedi.
- [SQLite yerel yedek/geri yükleme](docs/SQLITE_SNAPSHOT_TR.md): kaynak veritabanını değiştirmeden yeni, şema ve bütünlük kontrolünden geçmiş dosya oluşturur. Yedek hassas veriler içerebilir.

- [Yerel üyelik SDK](docs/LOCAL_MEMBERSHIP_SDK_TR.md): kapsam sahibi rol listesi ve değişikliği; oda üyesi çıkarma, ilgili yerel mesaj rızası/izinlerinin atomik geri çekilmesi, başlatılmamış CREATED yapılandırmalarının durdurulmuş olarak kalması ve süreç-içi temizlik sonucu doğrulaması.
- [Yerel 2B/3B oyun SDK](docs/GAME_STATE_SDK_TR.md) ve [oyun ortamı stream](docs/GAME_ENVIRONMENT_STREAM_TR.md): gerçek Godot/Luanti sentetik dünyalarında açık seçili varlıklar, koordinat, değişim, kaldırılan nesnenin gözlemlenememesi ve Godot fixture eylem kanıtı. Genel oyun ekran kontrolü veya canlı dış hesap testi değildir.
- [Görsel fallback SDK](docs/VISUAL_FALLBACK_TR.md): yapısal verinin yetersizliğinde izinli kaba değişim kanıtı, ham piksel aktarımı yok. Görsel anlamlandırmayı bağlı AI yapar.
- [Yerel panel rol görünürlüğü](docs/DASHBOARD_ROLES_TR.md): alan/oda yetkileri bağımsız gösterilir; değişiklik sunucuda ayrıca denetlenir.
- [Cloudflare pilotu](docs/CLOUDFLARE_SIGNALING_TR.md) ve [tarayıcı peer SDK](docs/PEER_BROWSER_SDK_TR.md): gerçek yerel workerd/SQLite DO, Chromium RTC/WebCrypto ve TLS TURN üzerinden seçilmiş yerel bağlantı yolları. WAN/NAT, gerçek iki cihaz veya Cloudflare canlı dağıtım testi değildir.
- [Owner-local çoklu eş SDK](docs/PEER_OWNER_GROUP_TR.md): en fazla sekiz davetli deneysel arayüz, açık seçili alıcılar, tek misafir iptali ve sahip kapanışı. Tam grup mesh yoktur.

### Birleşik yerel geliştirme

[Ürün kabul matrisi ve çalışma kılavuzu](docs/FULL_ROADMAP_TR.md), [oyun ortamı SDK’sı](docs/GAME_ENVIRONMENT_STREAM_TR.md) ve [ürün vizyonu](docs/PROJECT_VISION_TR.md).

### Blender yerel 3B sahne SDK (deneysel)

[Blender yapısal sahne adaptörü](docs/BLENDER_SCENE_SDK_TR.md), yalnız güvenilir host tarafından açıkça seçilen mesh nesnelerinin dünya sınırlarını, ayrı yetki ve taze kanıtla okur. Gerçek Blender başsız sentetik fixture ile doğrulanır; gerçek kullanıcı sahnesi, otomatik dosya keşfi, oyun durumunu yorumlama veya Blender komutları yoktur.

### Oda kaynak bağlantıları ve manuel görev özeti

[Oda kaynak bağlantıları](docs/ROOM_REFERENCES_TR.md) yalnız açık onayla yerel odaya eklenen başlık + HTTPS adresidir; ağ erişimi, bağlantıyı açma, dosya aktarımı veya gizli bilgi saklama özelliği değildir. V8 SQLite şemasına güvenli yerel geçiş ve oda/çalışma alanı yetkileri uygulanır. Ana ekranın manuel görev oranı tam doğrulanmış görünür oda kapsamındaki kullanıcı kontrol listesini sayar; AI veya genel proje ilerlemesi olarak sunulmaz.

### Bağlı AI için MCP ve yerel sağlayıcı protokol tanısı

[Mevcut salt okunur MCP host](docs/MCP_HOST_BRIDGE_TR.md) isteğe bağlı sabit çalışma alanı/oda/aktör kapsamı ve yerleşik hazır oda katalog özeti sunar. AI kendisi planlar; araç otomatik etkinleşmez, görev/sağlayıcı başlatılmaz. [Çevrimdışı ACP initialize denemesi](docs/ACP_SETUP.md) yalnız Linux, kullanıcının açıkça güvendiği kurulu komut ve ayrı boş profil ile ağ/PID namespace içinde çalışır. Gerçek hesap, login, model isteği veya filesystem sandbox garantisi değildir.

### Oda ve ilk açılış kullanım akışı

Seçilen odada **Kaynaklar** tek bir girişten repo/fork, oda referans
bağlantıları ve yalnız yerel dosya önizlemesini ayrı işlemler olarak
açar. Alt oda adı ve yerel kayıt durumu birlikte filtrelenebilir;
belirsiz veya kısmi oturum kayıtları yanlış biçimde pasif sayılmaz.
Filtreleme üyelik, süreç veya geçmişi değiştirmez. Gerçek oda silme
ve AI kayıt silme güvenli yaşam döngüsü tamamlanana kadar kapalıdır.

Kaynak kurulumunda veya eski staged-preview paketinde [kurulum sihirbazı](docs/LOCAL_SETUP_GUIDE_TR.md)
isteğe bağlı 4. seçeneği ile, kullanıcının açık onayından sonra mevcut
güvenilir Bun üzerinden yalnız sabit kilitli bağımlılık kurulumunu
başlatabilir. Kaynak paketindeki seçenekler değişmez. İndirme test
fixture'ında yapılmadı; gerçek fiziksel Windows kurulumu açık kalır.

Godot için [ayrı viewport geometri okuyucusu](docs/GAME_STATE_SDK_TR.md) gerçek kamera hareketi/zoom ve viewport boyutu değişimini, fiziksel ekran veya görünürlük iddiası olmadan açıkça seçilmiş 2B nesnelerde doğrular. Ayrıca ayrı atılabilir Godot sahnesinde mevcut izinli host runner tek gerçek hareket komutu, bağımsız önce/sonra okuma, doğru hedef, yanlış hedef, tekrar ve izin kaybını doğruladı. Genel kullanıcı oyunu kontrolü veya üretim eyleyicisi değildir.

[Geçici TLS TURN](docs/CLOUDFLARE_SIGNALING_TR.md) için artık tahmini 15 dakika yerine sağlayıcıdan alınan gerçek UTC bitiş zamanı gerekir. Yerel gerçek coturn/Chromium testinde relay-only çift, TURN yapılandırılmış fakat doğrudan seçilmiş çift ve iki misafirli grup, belirtilen yerel süre dolduğunda tüm sekiz gerçek RTC bağlantısını kapattı. Gecikmiş mesaj/yeniden gönderim ve güncelliğini yitiren ağ yolu başarı sayılmaz. Gerçek WAN veya sağlayıcı hesabı denemesi değildir.

Godot 3D perspektif kamera için ayrı viewport geometri okuyucusu, açık seçilmiş nesnenin dünya AABB köşelerinin gerçek Godot kamera projeksiyonunu kullanır. Kamera/viewport/world kapsamı ve near/far derinlik sınırı doğrulanır; dünya kimliği, fiziksel ekran, görünürlük veya mesh silueti iddia edilmez.

[Oda yerel çalışma klasörü](docs/ROOM_REPOSITORIES_TR.md) yalnız doğrulanmış yerel Bearer oda sahibine beklenen varsayılan ACP klasörünü salt okunur metadata ile gösterir; dosya okumaz, klasör oluşturmaz, GitHub klonlamaz veya mevcut oturumun gerçek dizinini kanıtlamaz.

Resmi Gemini CLI 0.74.1 ile de ayrı boş profilde, ağ/PID namespace altında gerçek ACP protocol v1 initialize Node 22 ve 24 üzerinde geçti; gerçek oturum, istem veya hesap kullanılmadı. Bireysel Gemini CLI hesap hizmetinin sağlayıcıdaki geçişi ve Claude bağımlılığı lisans/başlangıç sınırları [ACP rehberinde](docs/ACP_SETUP.md) belirtilir.

[ACP oturum model seçicisi](docs/ACP_MODEL_SELECTOR_TR.md), sağlayıcının bildirdiği seçenekleri ayrı gösterir; gerçek çıkarım modelini veya hesabı doğrulamaz. [Yapısal bağlam](docs/STRUCTURAL_CONTEXT_TR.md) aynı örnekte seçilen iki elemanın göreli geometrisini hesaplayabilir; kesin görsel görünürlük veya fiziksel ekran konumu değildir.

[ACP sağlayıcısının son oturum kontrol listesi](docs/ACP_PLAN_COUNTS_TR.md) özel yerel SDK veya kendi panelinden başlatılmış etkin istemde açık bir arayüz okumasıyla toplam/durum sayıları verir; proje veya istem ilerlemesini doğrulamaz, plan metnini saklamaz veya plan yürütmez.

[Yerel UAP süreç kaynakları](docs/LOCAL_PROCESS_RESOURCES_TR.md) açık sahip okumasıyla yalnız UAP Node sürecinin RAM RSS, çalışma süresi ve birikimli CPU zamanını verir. Diğer süreç, oda, sağlayıcı, GPU, disk veya sistem toplamı ölçülmez.
