# Universal AI Platform — Initial Implementation Plan

**Plan status:** active; SQLite persistence, real ACP subprocess sessions, local MCP stdio, room collaboration, and a local dashboard are implemented on the development branch. Production identity, process isolation, verified environment actions, and live host smoke tests remain open.  
**Baseline reviewed:** 2026-12-18; current implementation status was rechecked against `codex/room-session-dashboard`  
**Target branch:** `codex/room-session-dashboard` (based on the open draft PR #11 work; not merged into `main`)

This plan preserves the product boundary: Universal AI Platform is infrastructure for user-selected AI agents. It must not introduce a mandatory platform-owned planning agent.

## 1. Repository baseline and verified gaps

The development branch is a TypeScript/Node.js implementation (package version 0.2.0) with `src/`, `package.json`, `bun.lock`, documentation, tests, and GitHub Actions configuration. The older Python package descriptions were baseline findings and are no longer an accurate description of this branch.

Verified implementation limits on this branch:

- SQLite persists workspaces, rooms, memberships, sessions, messages, grants, actions, audit events, room tasks, and text artifacts. Snapshot upserts remain a migration bridge, and Node's built-in SQLite stability is still a deployment concern.
- Development identity is caller-controlled and loopback-only when explicitly enabled. Production startup rejects caller-supplied identities; no real identity provider or secure session validation exists.
- ACP uses a separate v1 stdio subprocess per session for Gemini CLI, Codex ACP, and Claude ACP. Fake-process tests cover protocol behavior, but real provider account/CLI smoke tests on the user's host remain outstanding.
- Chromium observation uses a local read-only CDP adapter. The fake transport is covered, but a real Chrome host smoke test remains outstanding.
- Touchpoint provides an optional, read-only native desktop observer. Its live UI Automation behavior remains unverified on the target Windows host.
- Local MCP stdio server configurations persist in SQLite; room owners explicitly start processes after restart. Tool discovery is separate from execution, and each tool call requires an exact room grant. MCP child processes are not OS-isolated.
- Shared tasks/artifacts, opt-in room messages, persistent MCP configurations, and an initial dashboard are implemented. The latest changes on this branch have not yet been covered by a reported CI run.
- Permission checks, audit records, and action lifecycle records exist, but they do not replace real authentication, process isolation, or a production action runner.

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

- [x] Migrate Environment contracts, adapter registration, and coordinate-frame definitions into the TypeScript runtime; the remaining coordinate test expansion is tracked below.
- [x] Implement a read-only local Chromium CDP observer for accessibility roles/states and viewport geometry, using only fixed read commands and a loopback endpoint.
- [ ] Add live Chromium smoke tests on the target Windows host and extend integration coverage beyond the fake CDP transport.
- [x] Add an opt-in Touchpoint sidecar for read-only native desktop windows, accessibility roles/states, and window-relative geometry; no actions, screenshots, descriptions, or field values are exposed.
- [ ] Run live Touchpoint UI Automation smoke tests on Windows; fake sidecar tests and Python syntax checks do not prove live desktop integration.
- [x] Keep page text, form values, cookies, storage, screenshots, and URL paths and query strings discarded after origin extraction; labels and page titles require explicit opt-in.
- [x] Expose adapter capability discovery separately from permission checks.
- [ ] Add active health probes and monitoring; the current API accepts manual health reports but does not probe adapters automatically.
- [ ] Implement an action runner that re-checks scoped policy at execution time, enforces deadlines/cancellation/idempotency, and records audit events.
- [ ] Verify actions with a fresh observation or authoritative result evidence; return succeeded, failed, unverified, or denied.
- [ ] Add a coordinate conversion test matrix covering origins, axis directions, scale factors, unknown offsets, and invalid game-world conversions.

**Partial status:** fake CDP transport tests cover semantic accessibility data, privacy defaults, explicit label/title opt-ins, viewport geometry, and loopback target checks. Fake Touchpoint sidecar tests cover native window discovery, label opt-in, privacy exclusions, and window-relative geometry. Both real-host smoke tests are still required. Browser/desktop actions and the verified action runner are not implemented.

**Exit criteria:** real Chromium integration tests pass; unauthorized actions never execute; success cannot be recorded without verification evidence.

### Phase 4 — Reusable rooms, tools, and collaboration (P2)

- [x] Add a versioned room-template catalog and atomic template instantiation for the first software-development template.
- [ ] Add room resource bindings for repositories, files, environment targets, and tools.
- [ ] Add plugin/adapter manifests with declared capabilities, provenance, version, and requested permissions.
- [x] Require explicit room-owner approval for exact MCP tool grants; support revocation.
- [x] Implement human-controlled task/artifact handoff and opt-in agent-to-agent messaging.
- [ ] Add cross-user workspace invitations and explicit consent before another user's agent can execute or share artifacts.
- [x] Build the first software-development room template (development, test/review, and bug-fix rooms).

**Exit criteria:** a user-selected AI can inspect available templates and invoke authorized room-management APIs; private session history remains private.

### Phase 5 — Context, inference, and wider environments (P2)

- [ ] Build a Context Engine that sends only relevant observations, events, and evidence to the requesting session.
- [ ] Add evidence-backed state hypotheses; do not emit confidence percentages until calibrated on labelled evaluation scenarios.
- [x] Add optional read-only desktop accessibility through the Touchpoint sidecar (Windows UIA, macOS Accessibility, Linux AT-SPI2); real Windows host smoke testing remains open.
- [ ] Add game adapters only through supported APIs, plugins, or protocol-level state access; keep world-to-screen projection explicit.
- [ ] Add optional visual perception only when structural/event data are missing or insufficient.
- [ ] Evaluate Open Computer Use, Playwright MCP, Chrome DevTools MCP, AgentTeams, and other candidate projects as optional adapters—not as a replacement planner.

**Exit criteria:** browser and at least one desktop adapter emit the same versioned observation format; inference results include evidence and measured calibration.

### Phase 6 — Dashboard, SDK, and scale (P3)

- [x] Build an initial local dashboard for workspaces, rooms, sessions, ACP permissions/events, MCP administration, task/artifact collaboration, room grants, and audit records. Production identity and deployment controls remain outside its scope.
- [ ] Publish a versioned REST API and SDK for external agents and adapter authors.
- [ ] Add durable event delivery/replay and back-pressure.
- [ ] Add quotas, scheduling, cancellation, resource-aware concurrency, and per-provider limits.
- [ ] Load-test increasing concurrency before advertising support for up to 50 agents.
- [ ] Add deployment, backup, upgrade, threat-model, and incident-response documentation.

**Exit criteria:** API/SDK compatibility is documented; dashboard operations enforce server-side policy; load-test results support the published concurrency limits.

## 4. Initial execution order (historical)

The initial implementation sequence was:

1. Fix repository/documentation mismatch and establish CI/tests.
2. Add SQLite persistence while keeping production identity blocked.
3. Replace ACP simulation with real provider subprocesses.
4. Add read-only browser and desktop observation.
5. Add room collaboration and the local dashboard.

Those items are now implemented to varying degrees on this branch. Current priority is to close the remaining production gaps below: real authenticated identity, OS-level process isolation, verified action execution, live provider/browser/desktop smoke tests, and deployment/backup guidance.

## 5. Third-party reuse and licensing

The current repository license is MIT. An initial metadata/license screening of the 89 repositories visible to the linked GitHub account is recorded in [THIRD_PARTY_REUSE_REVIEW.md](THIRD_PARTY_REUSE_REVIEW.md). This is not a complete source/dependency/legal audit. Before copying code or adding a dependency, inspect the exact upstream repository and commit, license file, notices, maintenance activity, security posture, dependency tree, and test coverage. Prefer a thin adapter over a fork. Record the upstream URL, pinned version/commit, license, changes, and attribution in `docs/INTEGRATIONS.md`. Do not assume that a repository's SPDX metadata alone is a complete legal review.

## 6. Current release gate

Do not call this project production-ready. The target branch now has baseline CI/tests, SQLite persistence, a first room template, and a fake-agent-tested ACP subprocess runtime. Production authentication, comprehensive authorization review, a stable production database choice, secret management, real provider CLI smoke tests, live browser observation, OS process isolation/resource limits, a verified action runner, and end-to-end tests remain necessary before exposing it to untrusted users or networks.

The current SQLite adapter uses Node's built-in node:sqlite module. Official Node documentation describes it as experimental on Node.js 22 and a release candidate in the Node.js 24 line. That is acceptable for validating the persistence architecture in this development branch, but it is a deployment risk that must be resolved before a production release.
