# Roadmap — 28 December local prototype checkpoint

See [project vision in Turkish](PROJECT_VISION_TR.md) and the [current README](../README.md).
Universal AI Platform is infrastructure, not a new AI model, a platform-owned
planner, or a visual interpretation model. The user brings an AI and decides
which resources, rooms, agents and tools to use. Coordination of up to 50
agents is an eventual scale target, not a real-provider concurrency guarantee.

A checked item below is **only the explicitly described prototype scope**.
No milestone spanning local fixtures and production acceptance is declared
complete. A real engine/browser/process may run a synthetic fixture; that is
different from a real user's account, computer, external game or network.

## Milestone 0 — repository foundation

- [x] TypeScript source, Node test runner and baseline unit/HTTP tests.
- [x] CI matrix for Node 22/24 on Linux and Windows, including type check, tests and build. Recorded integration checkpoint passed all four jobs; check the exact commit and run for later changes.
- [x] Bounded JSON requests, explicit malformed/oversized errors, opt-in loopback-only development identity and production startup refusal.
- [x] Adapter health/payload validation.
- [ ] Independent production security and release qualification.

## Milestone 1 — durable core and real identity (partial)

- [x] Local SQLite storage for workspace/room membership, sessions, messages, permission grants, action records and audit events. These are records on the user's device, not a shared cloud database.
- [x] Startup recovery marks old active session records failed: previous OS processes are not assumed alive.
- [x] Exact canonical SQLite v1-to-v2 transactional migration, bounded 30-minute template retry receipts committed with their room batch, and validated backup/restore-to-new-file workflow. Disposable memory mode remains process-local. A restored backup represents its backup-time state, not later changes.
- [x] Local workspace/room membership listing, explicit role changes, and selected room-member removal through the typed SDK. Local owner/role checks are separate per scope.
- [x] Scoped room removal atomically deletes the selected membership, disables that member's room messaging, retires unstarted `CREATED` configurations to `STOPPED`, and revokes that member's and their room sessions' existing grants in SQLite, with a single owner-only audit event for actual deletion in the same transaction (no cleanup claim or event on rollback/retry). Old live sessions are then stopped by the runtime; the bounded cleanup receipt is **process-local**, not durable process termination proof. A failed cleanup returns 503; explicit retry within that process uses captured old session IDs. Re-adding is blocked while that receipt is unresolved. The typed SDK method `LocalRoomClient.removeRoomMember(roomId, actorId)` re-reads membership and returns `verified`, `membership_unverified` or `cleanup_unverified`; it does not automatically repeat the removal. Workspace membership, another room and other users' grants are not removed.
- [x] Standalone authorization decision writes exactly one audit row transactionally (no historical grant/action/audit replay). Deterministic trigger test verifies append, rollback before memory publication, unchanged grant fence, restart/order; other mutation paths still use the snapshot bridge. Not a measured latency/production guarantee.
- [ ] Focused high-write repositories and larger-dataset benchmarking; current snapshot bridge is for early local development.
- [ ] Real authenticated user identity, cross-tenant production authorization, secret-provider interfaces and secure credential storage. The optional local Bearer token fingerprint mode is not production authentication or OS isolation.
- [ ] Production disaster recovery, encryption/key management, and operational backup/retention acceptance.

## Milestone 2 — provider sessions (partial)

- [x] Supervised ACP v1 stdio JSON-RPC lifecycle: independent subprocesses, initialization/session setup, prompts, streamed updates, cancellation, stop, deadlines and unexpected-exit recovery.
- [x] Configured working-directory boundary, provider-specific environment allowlists and owner-controlled one-time permission requests. This is not a provider or OS sandbox.
- [x] Fake ACP subprocess tests for independent sessions and protocol/lifecycle errors; bounded output, idempotent stop and closed-stdin protection.
- [x] Explicitly authorized startup of a `CREATED` configuration, bounded room/session metadata and SDK lifecycle methods. Moving a `CREATED` configuration creates a new identity; it does not migrate a live process or its private history.
- [x] Native Windows CI synthetic npm-style ACP initialization/prompt/stop and tracked live ACP/MCP parent/helper process-tree cleanup. Best-effort `taskkill /T` of a live root is not a job-object sandbox or proof for detached/orphaned descendants.
- [x] Isolated local benchmark: 4/12/25/50 simultaneously live **mock ACP** processes; prompts and cleanup checked. Not a real-model latency, resource, cost or stability guarantee.
- [ ] Installed and authenticated real Codex, Claude and Gemini account smoke tests on supported host operating systems.
- [ ] Production resource limits, OS/container isolation, provider-host sandbox and real workload capacity evaluation.

## Milestone 3 — structural observation and safe actions (partial)

- [x] Local Chromium CDP read-only structural observer: accessibility roles/states, viewport geometry, opt-in labels/title, URL origin only. No browser values, cookies, storage or arbitrary code/actions exposed by the observer.
- [x] Fake CDP regression and actual isolated local Chromium on synthetic pages: selected geometry, viewport resize, bounded structural change and event evidence. Not an arbitrary user browser/profile or external site test.
- [x] Optional Touchpoint 0.3.0 read-only window/accessibility sidecar. Default disabled; no values, actions or screenshots in its returned structural projection.
- [x] Actual native Windows hosted-CI UIA diagnostic on an owned synthetic C# WinForms window (pinned sidecar, own PID/HWND/challenge, bounded roles/states/geometry, cleanup). See [recorded own-window evidence](DESKTOP_TOUCHPOINT_SETUP.md). Not a test of the user's desktop, all apps or arbitrary window tracking.
- [x] Coordinate/frame validation, scale/origin/axis definitions and selected 2D/3D geometry. Unknown mappings remain unknown.
- [x] Environment capability/health registry and explicit discovery boundary; discovering a capability does not authorize actions.
- [x] Host-only permission-checked structural action runner and evidence-backed postcondition results, tested with trusted injected mock drivers, synthetic owned-engine observations and fixed host callbacks with actual fresh local Chromium CDP evidence. Fresh before/after scope and target identity are required; missing/contradictory evidence remains `unverified`.
- [ ] User-host live Chrome/desktop acceptance, Firefox/WebKit and other native environments; broader reliable incremental/event coverage.
- [ ] Approved general browser/desktop/game action execution, OS-specific adapters and production isolation. The platform does not expose an arbitrary native action endpoint, and sending a command does not itself prove success.

## Milestone 4 — rooms, plugins and collaboration (partial)

- [x] Seven versioned ready-room templates, explicit all/selected room instantiation, atomic retries and a software-development template with development/test/review/bug-fix rooms.
- [x] Caller-declared capability recommendations and bounded host-owned generic plugin descriptor registry outside MCP: immutable local reader, revision, registration/unregistration, exact hints, unsupported/unknown labels and separate unverified permission review. This is not plugin installation, loading, probing, live discovery or automatic room/agent placement.
- [x] Room-scoped local stdio MCP registry and owner-only registration/removal. Bounded legacy initialization, tools/list pagination, tools/call, notifications/tools/list_changed invalidation and refresh; tests use fake MCP subprocesses.
- [x] Separate MCP execution from discovery: exact per-session/per-tool grants, separate explicit allow/deny, expiry/revocation and action/audit records. Tool results alone remain unverified.
- [x] Local opt-in same-room agent messages and human/AI-initiated task handoff with two-party consent, explicit recipient acceptance/completion, sender withdrawal and bounded process-local retry receipts. Handoff limits are 256 tasks / 256 retry markers, 64 per originating owner and 128 per room in each set; no eviction of existing proof. No remote task/result storage.
- [x] Explicit room-shared repository/fork URL metadata, owner-only mutations and readback, local SQLite v5, no GitHub network/access or verified fork claim.
- [ ] Full room resource bindings (repositories, files, apps, environments) and plugin manifest provenance, actual capability discovery, install/uninstall, permission lifecycle and independent security validation.
- [ ] Remote MCP Streamable HTTP/OAuth/credential lifecycle, 2026-07-28 stateless discovery/subscriptions, resources/prompts and optional sampling/elicitation.
- [ ] Opt-in selected real third-party MCP servers and their actual host credentials.
- [ ] Production human identity/invitation lifecycle and explicit cross-device collaboration acceptance. No peer gets access to another user's OS, files, AI account or tool execution.

## Milestone 5 — context, inference and wider environments (partial)

- [x] Local structural context SDK and manual observe/reset endpoints; selected coordinate/delta/diagnosis, evidence references and bounded selected-target context watch. No broad automatic surveillance.
- [x] Evidence-backed local guidance and explicit unknown outcomes; user's AI decides next steps. No invented confidence percentages or platform planner.
- [x] Host-owned application/game SDK and selected state stream (snapshot/delta with scoped publisher/readers, sequence, freshness and permission checks). Real headless Godot 4.8 2D/3D and local Luanti 5.10.0 synthetic worlds validated selected geometry, movement and removed-object evidence. Fixture-recorded six-unit Godot movement verified a five-unit threshold and failed a seven-unit threshold; absence remains unverified rather than proving deletion or success.
- [x] Game adapter SDK fixtures for Minecraft Bedrock, Minecraft Java Paper API compilation, Unity C# and Roblox Luau. These are not live Bedrock/Java servers, Unity Editor or Roblox Studio acceptance tests.
- [x] Permission-gated, opt-in local coarse visual change fallback, tested against synthetic Chromium; not continuous screenshot capture, raw image sharing, or semantic interpretation. The user's connected AI performs visual interpretation.
- [ ] Broader real game/application APIs and event adapters, user-owned integration tests, platform coverage and reliable evidence calibration on real labelled scenarios.

## Milestone 6 — dashboard, SDK and scale (partial)

- [x] Turkish local prototype dashboard for workspaces, rooms, sessions, role-aware actions and permissions; owner-local peer UI.
- [x] Typed local Node SDK subpath exports and browser-native peer SDK, type declarations, local room/session/membership/MCP/ACP/context and generic plugin reader workflows.
- [x] Reproducible local verification and opt-in extended fixture runners, Linux/Windows CI including known POSIX-only skip on Windows.
- [ ] Polished packaged desktop experience for normal users, versioned public SDK release and production auth.
- [ ] Durable event replay where needed, resource-aware scheduling infrastructure, real-provider workload and hardware-specific limits. Scheduling/coordination decisions remain with the user's AI.
- [ ] Deployment, upgrade, retention, threat-model, incident-response and independent security acceptance.

## Remote message-only collaboration (experimental, partial)

Target: each participant uses their own device and AI account. A user opens a
room and sends a private invitation; the short-lived Cloudflare signaling
service **only introduces peers** using bounded SDP/ICE/connection
information. Room display messages go through encrypted peer transport.
When owner closes the room, its guest connections close. If direct
connectivity fails, an explicitly configured TLS TURN relay may carry
encrypted packets. No server-hosted AI sessions, AI results, private prompts,
credentials or automatic cross-device tool execution. Local SQLite is on
each person's device; signaling records are not the message/result database.

- [x] Bounded encrypted display-message protocol, private out-of-band invites, one-use role signaling tickets and two-peer local ordered-channel tests. Not production identity or full group key management.
- [x] Browser-native real Chromium WebRTC/WebCrypto using isolated local contexts; real local workerd/SQLite Durable Object signaling and actual host–host / mixed host–TLS relay / relay-only TLS selected paths through local coturn. Three independent encrypted owner-to-guest pairs exercised on one host, not three physical device pairs. Two simultaneous independent owner rooms also exercised on one host: targeted traffic isolation and closing one owner leaves the other room ready.
- [x] Owner-local multi-pair SDK and experimental owner UI for up to eight guest invitations, explicit selected-recipient fanout, per-guest revocation and owner close. Not group mesh or automatic guest-to-guest forwarding.
- [x] Signaling-only Cloudflare-compatible worker reference; local mailbox revocation and absence of room messages/results/TURN secrets in tested signaling payloads. The signaling record may include network metadata; retention/security and quota behavior need deployment validation.
- [ ] Independently verify the owner-reported manually deployed Cloudflare pilot against this source, HTTPS endpoint, intended branch/configuration and operator provisioning; validate abuse protection, production retention/logging and measured Free plan capacity. The owner's reported unauthorized HTTP 403 is not proof of the full invitation or P2P workflow.
- [ ] Actual two-device WAN/NAT and remote TURN validation, network-change recovery and automatic ICE restart/fallback.
- [ ] Production invitation authentication, revocation/group lifecycle, independent protocol security evaluation and actual user acceptance. No assumption of real account isolation beyond the local prototype's documented boundaries.

## Release rule

Release-ready status requires code, tests, documentation, explicit security
boundaries and observed target-runtime behavior to agree. See the README
verification matrix, [local verification](LOCAL_VERIFICATION_TR.md) and
[full Turkish roadmap](FULL_ROADMAP_TR.md). Current local tests and real
synthetic fixtures are useful evidence, not production completion.
