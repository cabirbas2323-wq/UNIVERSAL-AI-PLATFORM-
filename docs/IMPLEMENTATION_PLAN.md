# Universal AI Platform — Initial Implementation Plan

**Plan status:** active; P0 foundation, SQLite persistence, first room template, and ACP subprocess foundation implemented on the target branch  
**Baseline reviewed:** 2026-12-18  
**Target branch:** `plan/initial-implementation-roadmap`

This plan preserves the product boundary: Universal AI Platform is infrastructure for user-selected AI agents. It must not introduce a mandatory platform-owned planning agent.

## 1. Repository baseline and verified gaps

The current `main` branch is a TypeScript/Node.js implementation (package version 0.2.0), while several README and documentation sections still describe the earlier Python package layout. The root tree currently contains `src/`, `package.json`, `bun.lock`, and `docs/`; the documented Python package paths and the documented `.github/workflows/tests.yml` were not present in the inspected tree.

Verified implementation limits:

- Platform data is held in `InMemoryPlatformStore`; it is lost when the server process restarts.
- The HTTP server accepts explicit development identity only from the `x-actor-user-id` header when development identity is enabled, with no query/body or implicit actor fallback. This is not authentication and must not be treated as a production identity boundary.
- At baseline review, the ACP manager simulated provider responses. The target branch now launches a separate ACP v1 stdio child process per session using the installed Gemini CLI, Codex ACP bridge, or Claude ACP bridge. CI exercises the protocol with a fake ACP subprocess; provider-account smoke tests on the user's host are not yet completed.
- The former Playwright stub has been replaced by an optional local Chromium CDP observer. It reads a bounded accessibility tree and viewport metrics; the fake transport is covered by tests, but a real Chrome host smoke test remains outstanding. It is not a Playwright Page adapter.
- There are no test files or CI workflow in the inspected current root tree. The current latest commit had no reported combined commit statuses.
- The existing permission and audit modules are useful foundations, but they do not replace authentication, durable storage, process isolation, or a production action runner.

The repository has an MIT license. Keep third-party dependencies optional where possible and preserve all upstream license notices when reusing code.

## 2. Delivery principles

1. Structural and programmatic environment data first; events second; visual perception as a fallback.
2. No invented coordinate conversions. Screen/window/viewport/document/application/game-world frames remain distinct.
3. A command being submitted is not proof of success. State-changing actions require post-action evidence.
4. Deny by default; separate observation permission from action permission.
5. Provider sessions and private context remain owner-scoped. Cross-agent messaging and artifact sharing are explicit opt-ins.
6. Discovering a plugin or adapter capability never grants permission to use it.
7. The user's connected AI makes planning and coordination decisions. The platform exposes capabilities, state, policy, and execution results.
8. Do not claim a milestone complete until code, tests, documentation, and observed runtime behavior agree.

## 3. Implementation phases

### Phase 0 — Repository consistency and test foundation (P0)

- [x] Align README, architecture, integration guide, and roadmap with the actual TypeScript repository.
- [x] Add a reproducible Node/TypeScript test setup and baseline unit tests for current domain modules.
- [x] Add GitHub Actions CI for Node.js 22 and 24: install, type-check, tests, and build.
- [x] Add bounded JSON request validation and consistent 400 / 413 error handling.
- [x] Make demo identity opt-in, loopback-only, and unavailable in production.

**Exit criteria:** clean install, type-check, build, and automated tests pass in CI; documentation describes the real source tree and runtime.

### Phase 1 — Durable Core and real identity (P0)

- [x] Add migration-backed SQLite persistence for workspace, room, session, message, permission, action, and audit state.
- [ ] Define real authenticated user identity; the current caller-supplied identity is permitted only in explicit local development mode.
- [ ] Audit all HTTP reads and writes for workspace/room membership and principal authorization.
- [x] Add schema version 1, transaction boundaries, uniqueness constraints, and restart/recovery tests.
- [ ] Add secret-provider interfaces; never store provider credentials in room metadata or logs.
- [ ] Replace snapshot upserts with focused repository operations before high-write production use.
- [ ] Review the Node built-in SQLite stability status and select a production-grade DB driver before deployment.

**Partial status:** SQLite state survives process restart and the v1 schema is created automatically. A test confirms permission/action/audit restore and interrupted sessions are marked failed. The first versioned software-development room template can be instantiated atomically and checks workspace membership. Real authentication, comprehensive route-level membership enforcement, secret handling, backup/restore, and schema-upgrade coverage remain incomplete.

### Phase 2 — Real provider sessions (P1)

- [x] Replace simulated ACP responses with supervised stdio subprocesses using ACP v1 JSON-RPC.
- [x] Implement process start, readiness handshake, streaming updates, prompt, cancellation, stop, timeout, and unexpected-exit handling.
- [x] Resolve fixed provider command profiles without passing user-controlled input through a shell; filter process environment to common runtime variables and credentials for the selected provider.
- [x] Restrict each process working directory to the configured workspace root and require owner-controlled one-time permission decisions for ACP permission requests.
- [x] Add fake-agent protocol tests for independent processes, prompt streaming, permission approval/rejection, invalid provider identifiers, path traversal rejection, unexpected process exit, and oversized stdout.
- [x] Make process shutdown idempotent and prevent writes after child stdin has ended.
- [ ] Run opt-in smoke tests for locally installed and authenticated Codex, Claude, and Gemini CLIs on the user's target OS.
- [ ] Add OS/container sandboxing, CPU/memory quotas, and provider-specific process resource limits; a workspace directory check is not an OS sandbox.
- [x] Keep each session independent; expose only explicitly shared task outputs or artifacts to other agents.

**Partial status:** two independent processes, ACP v1 initialization/session setup, prompt streaming, explicit permission approval, path boundary checks, and unexpected-exit recovery are implemented and tested with a fake agent. Real provider CLI smoke tests, OS isolation/resource limits, and validation on Windows/macOS/Linux remain open.

### Phase 3 — Environment observation and safe actions (P1)

- [ ] Migrate the existing Environment contracts and coordinate-frame implementation into the TypeScript runtime with tests.
- [x] Implement a read-only local Chromium CDP observer for accessibility roles/states and viewport geometry, using only fixed read commands and a loopback endpoint.
- [ ] Add live Chromium smoke tests on the target Windows host and extend integration coverage beyond the fake CDP transport.
- [x] Add an opt-in Touchpoint sidecar for read-only native desktop windows, accessibility roles/states, and window-relative geometry; no actions, screenshots, descriptions, or field values are exposed.
- [ ] Run live Touchpoint UI Automation smoke tests on Windows; fake sidecar tests and Python syntax checks do not prove live desktop integration.
- [x] Keep page text, form values, cookies, storage, screenshots, and URL paths and query strings discarded after origin extraction; labels and page titles require explicit opt-in.
- [ ] Add adapter health checks and capability discovery without treating discovery as authorization.
- [ ] Implement an action runner that re-checks scoped policy at execution time, enforces deadlines/cancellation/idempotency, and records audit events.
- [ ] Verify actions with a fresh observation or authoritative result evidence; return succeeded, failed, unverified, or denied.
- [ ] Add a coordinate conversion test matrix covering origins, axis directions, scale factors, unknown offsets, and invalid game-world conversions.

**Partial status:** fake CDP transport tests cover semantic accessibility data, privacy defaults, explicit label/title opt-ins, viewport geometry, and loopback target checks. Fake Touchpoint sidecar tests cover native window discovery, label opt-in, privacy exclusions, and window-relative geometry. Both real-host smoke tests are still required. Browser/desktop actions and the verified action runner are not implemented.

**Exit criteria:** real Chromium integration tests pass; unauthorized actions never execute; success cannot be recorded without verification evidence.

### Phase 4 — Reusable rooms, tools, and collaboration (P2)

- [x] Add a versioned room-template catalog and atomic template instantiation for the first software-development template.
- [ ] Add room resource bindings for repositories, files, environment targets, and tools.
- [ ] Add plugin/adapter manifests with declared capabilities, provenance, version, and requested permissions.
- [ ] Require explicit owner approval before enabling a tool in a room; support revocation.
- [ ] Implement human-controlled task/artifact handoff and opt-in agent-to-agent messaging.
- [ ] Add cross-user workspace invitations and explicit consent before another user's agent can execute or share artifacts.
- [x] Build the first software-development room template (development, test/review, and bug-fix rooms).

**Exit criteria:** a user-selected AI can inspect available templates and invoke authorized room-management APIs; private session history remains private.

### Phase 5 — Context, inference, and wider environments (P2)

- [ ] Build a Context Engine that sends only relevant observations, events, and evidence to the requesting session.
- [ ] Add evidence-backed state hypotheses; do not emit confidence percentages until calibrated on labelled evaluation scenarios.
- [ ] Add desktop accessibility adapters (Windows UI Automation first, then Linux/macOS equivalents) behind the same Environment contract.
- [ ] Add game adapters only through supported APIs, plugins, or protocol-level state access; keep world-to-screen projection explicit.
- [ ] Add optional visual perception only when structural/event data are missing or insufficient.
- [ ] Evaluate Open Computer Use, Playwright MCP, Chrome DevTools MCP, AgentTeams, and other candidate projects as optional adapters—not as a replacement planner.

**Exit criteria:** browser and at least one desktop adapter emit the same versioned observation format; inference results include evidence and measured calibration.

### Phase 6 — Dashboard, SDK, and scale (P3)

- [ ] Build a dashboard for workspaces, rooms, sessions, permissions, events, and audit records.
- [ ] Publish a versioned REST API and SDK for external agents and adapter authors.
- [ ] Add durable event delivery/replay and back-pressure.
- [ ] Add quotas, scheduling, cancellation, resource-aware concurrency, and per-provider limits.
- [ ] Load-test increasing concurrency before advertising support for up to 50 agents.
- [ ] Add deployment, backup, upgrade, threat-model, and incident-response documentation.

**Exit criteria:** API/SDK compatibility is documented; dashboard operations enforce server-side policy; load-test results support the published concurrency limits.

## 4. First execution order

The first implementation cycle should be deliberately narrow:

1. Fix repository/documentation mismatch and establish CI/tests.
2. Secure the HTTP identity boundary and add durable SQLite storage.
3. Replace ACP simulation with one real provider process end-to-end (Codex first is a reasonable initial target), then add Claude and Gemini through the same ACP adapter.
4. Restore live read-only Playwright observation.
5. Connect the permission-checked action runner and verification loop.
6. Only then expand room templates, multi-user collaboration, desktop/game adapters, and dashboard features.

This order avoids building more product surface on top of an in-memory demo server or simulated agent runtime.

## 5. Third-party reuse and licensing

The current repository license is MIT. An initial metadata/license screening of the 89 repositories visible to the linked GitHub account is recorded in [THIRD_PARTY_REUSE_REVIEW.md](THIRD_PARTY_REUSE_REVIEW.md). This is not a complete source/dependency/legal audit. Before copying code or adding a dependency, inspect the exact upstream repository and commit, license file, notices, maintenance activity, security posture, dependency tree, and test coverage. Prefer a thin adapter over a fork. Record the upstream URL, pinned version/commit, license, changes, and attribution in `docs/INTEGRATIONS.md`. Do not assume that a repository's SPDX metadata alone is a complete legal review.

## 6. Current release gate

Do not call this project production-ready. The target branch now has baseline CI/tests, SQLite persistence, a first room template, and a fake-agent-tested ACP subprocess runtime. Production authentication, comprehensive authorization review, a stable production database choice, secret management, real provider CLI smoke tests, live browser observation, OS process isolation/resource limits, a verified action runner, and end-to-end tests remain necessary before exposing it to untrusted users or networks.

The current SQLite adapter uses Node's built-in node:sqlite module. Official Node documentation describes it as experimental on Node.js 22 and a release candidate in the Node.js 24 line. That is acceptable for validating the persistence architecture in this development branch, but it is a deployment risk that must be resolved before a production release.
