# Universal AI Platform — Initial Implementation Plan

**Plan status:** proposed implementation sequence  
**Baseline reviewed:** 2026-12-18  
**Target branch:** `plan/initial-implementation-roadmap`

This plan preserves the product boundary: Universal AI Platform is infrastructure for user-selected AI agents. It must not introduce a mandatory platform-owned planning agent.

## 1. Repository baseline and verified gaps

The current `main` branch is a TypeScript/Node.js implementation (package version 0.2.0), while several README and documentation sections still describe the earlier Python package layout. The root tree currently contains `src/`, `package.json`, `bun.lock`, and `docs/`; the documented Python package paths and the documented `.github/workflows/tests.yml` were not present in the inspected tree.

Verified implementation limits:

- Platform data is held in `InMemoryPlatformStore`; it is lost when the server process restarts.
- The HTTP server derives identity from `x-actor-user-id`, request body, or query parameters and falls back to a default user. This is not authentication and must not be treated as a production identity boundary.
- The ACP manager currently simulates provider responses; it does not launch Codex, Claude, or Gemini processes.
- The Playwright adapter currently exposes a descriptor but its live observation method throws because the browser driver has not been migrated into this runtime.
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

- [ ] Align README, architecture, integration guide, and roadmap with the actual TypeScript repository.
- [ ] Add a reproducible Node/TypeScript test setup and baseline unit tests for current domain modules.
- [ ] Add GitHub Actions CI for supported Node LTS versions: install, type-check, tests, and build.
- [ ] Add input validation and consistent error handling at every HTTP boundary.
- [ ] Document the current demo identity mechanism as development-only and block unsafe production deployment by default.

**Exit criteria:** clean install, type-check, build, and automated tests pass in CI; documentation describes the real source tree and runtime.

### Phase 1 — Durable Core and real identity (P0)

- [ ] Replace in-memory workspace, room, session, message, permission, action, and audit storage with a migration-backed SQLite implementation.
- [ ] Define authenticated user identity; remove trust in caller-controlled identity headers/body/query for non-test deployments.
- [ ] Enforce workspace and room membership on every read and write route.
- [ ] Add schema migrations, transaction boundaries, uniqueness constraints, and restart/recovery tests.
- [ ] Add secret-provider interfaces; never store provider credentials in room metadata or logs.

**Exit criteria:** data survives restart; unauthenticated and cross-tenant access tests are denied; migrations work from an empty database and the previous supported schema.

### Phase 2 — Real provider sessions (P1)

- [ ] Replace simulated ACP responses with supervised subprocesses using the ACP protocol.
- [ ] Implement process start, readiness handshake, streaming updates, prompt, cancellation, stop, timeout, and unexpected-exit handling.
- [ ] Store provider configuration separately from secrets; resolve executable paths safely without a shell.
- [ ] Add per-owner process isolation, working-directory allowlists, resource limits, and explicit permission-request handling.
- [ ] Add fake-agent protocol tests, then opt-in smoke tests for locally installed Codex, Claude, and Gemini CLIs.
- [ ] Keep each session independent; expose only explicitly shared task outputs or artifacts to other agents.

**Exit criteria:** two or more sessions can run independently, stream status, cancel, stop, recover from failure, and cannot read another owner's private session.

### Phase 3 — Environment observation and safe actions (P1)

- [ ] Migrate the existing Environment contracts and coordinate-frame implementation into the TypeScript runtime with tests.
- [ ] Restore a real read-only Playwright adapter: DOM/accessibility metadata, viewport geometry, and bounded incremental events.
- [ ] Keep page text, form values, cookies, storage, and full URLs excluded by default.
- [ ] Add adapter health checks and capability discovery without treating discovery as authorization.
- [ ] Implement an action runner that re-checks scoped policy at execution time, enforces deadlines/cancellation/idempotency, and records audit events.
- [ ] Verify actions with a fresh observation or authoritative result evidence; return succeeded, failed, unverified, or denied.
- [ ] Add a coordinate conversion test matrix covering origins, axis directions, scale factors, unknown offsets, and invalid game-world conversions.

**Exit criteria:** real Chromium integration tests pass; unauthorized actions never execute; success cannot be recorded without verification evidence.

### Phase 4 — Reusable rooms, tools, and collaboration (P2)

- [ ] Add versioned, immutable room-template definitions and safe template instantiation.
- [ ] Add room resource bindings for repositories, files, environment targets, and tools.
- [ ] Add plugin/adapter manifests with declared capabilities, provenance, version, and requested permissions.
- [ ] Require explicit owner approval before enabling a tool in a room; support revocation.
- [ ] Implement human-controlled task/artifact handoff and opt-in agent-to-agent messaging.
- [ ] Add cross-user workspace invitations and explicit consent before another user's agent can execute or share artifacts.
- [ ] Build one end-to-end software-development template (development, test/review, and bug-fix rooms).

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

The current repository license is MIT. Before copying code or adding a dependency, inspect the exact upstream repository and commit, license file, notices, maintenance activity, security posture, dependency tree, and test coverage. Prefer a thin adapter over a fork. Record the upstream URL, pinned version/commit, license, changes, and attribution in `docs/INTEGRATIONS.md`. Do not assume that a repository's SPDX metadata alone is a complete legal review.

## 6. Current release gate

Do not call this project production-ready. The current main branch is an early TypeScript demo foundation: persistence, real authentication, live provider processes, live browser observation, production isolation, and end-to-end tests remain necessary before exposing it to untrusted users or networks.
