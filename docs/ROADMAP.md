# Roadmap

Long-term coordination of many agents is a scale target, not a current performance claim. The platform must be load-tested before publishing any concurrency guarantee.

## Milestone 0 — repository foundation

- [x] Align the README and architecture description with the current TypeScript source tree.
- [x] Add a Node.js test runner and baseline unit / HTTP tests.
- [x] Add CI for Node.js 22 and 24, including type-check, tests, and build.
- [x] Bound JSON request bodies and return explicit 400 / 413 errors for malformed or oversized payloads.
- [x] Make insecure demo identity opt-in, loopback-only, and unavailable in production.
- [x] Validate adapter health timestamps and payload types.
- [x] Add a successful CI run on both supported Node.js lines.

## Milestone 1 — durable core and real identity

- [x] Add migration-backed SQLite storage for workspaces, memberships, rooms, sessions, and messages.
- [x] Persist permission grants, action records, and audit events.
- [x] Add restart/recovery tests and mark sessions from old processes failed.
- [ ] Replace snapshot persistence bridge with focused repositories before high-write production use.
- [ ] Define real authenticated user identity; do not trust caller-controlled headers/body/query in non-test deployments.
- [ ] Add production secret-provider interfaces and secure provider credential storage.
- [ ] Add migration upgrade, backup/restore, and cross-tenant HTTP tests.

## Milestone 2 — real provider sessions

- [x] Replace simulated ACP responses with supervised stdio subprocesses using ACP v1 JSON-RPC.
- [x] Implement start, initialize/session setup, streaming updates, prompts, cancellation, stop, timeouts, and unexpected-exit recovery.
- [x] Enforce a configured working-directory root, provider-specific environment allowlists, and owner-controlled one-time permission requests.
- [x] Test against a fake ACP subprocess in CI, including independent processes, streamed responses, permission approvals/rejections, invalid provider identifiers, path traversal rejection, crash recovery, and oversized protocol output.
- [x] Make ACP shutdown idempotent and prevent writes to closed child-process stdin streams.
- [ ] Run opt-in smoke tests with user-installed Codex, Claude, and Gemini CLIs on the target operating systems.
- [ ] Add OS/container process isolation, CPU/memory quotas, and platform-specific sandbox enforcement.
- [x] Preserve session independence and private context by default.

**Milestone 2 status:** ACP v1 subprocess transport is implemented and CI-tested with a fake agent. Real provider CLI smoke tests and OS-level isolation/resource limits remain open; therefore this milestone is partially complete, not production-ready.

## Milestone 3 — environment observation and safe actions

**Milestone 3 status:** read-only Chromium and optional native desktop structural observers are implemented and fake-transport tested. Native desktop observation uses the MIT Touchpoint sidecar, is disabled by default, and is not yet smoke-tested on a real Windows desktop. Live browser/desktop smoke tests, incremental browser events, safe actions, and action verification remain open.

- [x] Implement a read-only local Chromium CDP observer for accessibility roles/states and viewport geometry; CI tests the protocol with a fake target/WebSocket.
- [x] Exclude form values, page text, cookies/storage, screenshots, and URL paths and query strings are discarded after origin extraction; labels and page titles require explicit opt-in.
- [ ] Run a live Chrome smoke test on the target Windows host; the fake-CDP test is not proof of a real browser connection.
- [x] Add an opt-in, read-only Touchpoint sidecar for native desktop window discovery and accessibility roles/states/geometry; values, screenshots, and actions are excluded.
- [ ] Run a live Touchpoint UI Automation smoke test on the target Windows host; CI syntax-checks the helper but does not prove UIA works on a real desktop.
- [ ] Add environment adapter health checks and capability discovery without conflating discovery with permission.
- [ ] Implement a permission-checked action runner with deadlines, cancellation, idempotency, and audit records.
- [ ] Verify actions with fresh environment evidence; never equate command submission with success.
- [ ] Expand coordinate tests for scale, origin, axis direction, unknown offsets, and invalid game-world conversion.

## Milestone 4 — rooms, plugins, and collaboration

- [x] Add a versioned room template catalog and atomic template instantiation API.
- [ ] Add room resource bindings for repositories, files, environments, and tools.
- [ ] Add plugin manifests, provenance, capability declarations, explicit owner approval, and revocation.
- [x] Add a room-scoped local stdio MCP client/registry. Room owners register and remove local processes; remote Streamable HTTP remains open.
- [x] Implement the legacy MCP 2025-11-25 lifecycle and earlier supported revisions: initialize, tools/list pagination, tools/call, notifications/tools/list_changed, message bounds, and timeouts.
- [x] Separate discovery from execution: tool listing is not permission; execution requires an exact per-session/per-tool room grant, with owner-controlled allow/deny, expiry, revocation, and audit.
- [x] Add fake MCP stdio subprocess tests and Windows/Linux CI coverage for initialization, tool listing/calling, list-changed refresh, permission denial/allow, owner-only registration, environment passthrough boundaries, and process shutdown.
- [ ] Add remote Streamable HTTP transport, OAuth, and credential lifecycle.
- [ ] Add opt-in support for the 2026-07-28 stateless server/discover and subscriptions/listen protocol era.
- [ ] Add resources/prompts and server-initiated sampling/elicitation support if required by selected room workflows.
- [ ] Run smoke tests with selected third-party MCP servers (GitHub, Godot, Colab) and their real credentials on the target host.
- [ ] Add human-controlled task/artifact handoff and opt-in agent messaging.
- [ ] Add multi-user invitations and explicit consent before cross-user agent execution or artifact sharing.
- [x] Provide a software-development template with development, test/review, and bug-fix rooms.

## Milestone 5 — context, inference, and wider environments

- [ ] Build a Context Engine that supplies only relevant observations and evidence to the requesting session.
- [ ] Add evidence-backed state hypotheses; do not expose confidence percentages until calibrated on labelled scenarios.
- [x] Add an optional Touchpoint-based desktop accessibility sidecar (Windows UI Automation, macOS Accessibility, Linux AT-SPI2); it is read-only and disabled by default.
- [ ] Run native UIA smoke tests on Windows and decide whether a direct native adapter is still needed.
- [ ] Add game adapters through supported APIs, plugins, or protocol-level state access.
- [ ] Use visual perception only as a fallback when structured/event signals are insufficient.

## Milestone 6 — dashboard, SDK, and scale

- [ ] Build a dashboard for workspaces, rooms, sessions, events, permissions, and audit.
- [ ] Publish a versioned REST API and SDK.
- [ ] Add durable event replay, back-pressure, quotas, scheduling, and resource-aware concurrency.
- [ ] Load-test increasing agent concurrency before publishing a supported limit.
- [ ] Add deployment, backup, upgrade, threat-model, and incident-response guidance.

## Release rule

A milestone is complete only when code, tests, documentation, security boundaries, and observed runtime behavior agree.

### Remote message-only collaboration (experimental)
- [x] Isolated two-peer encrypted display-message protocol and in-process ordered-channel tests (not production authentication).
- [x] Offline signaling provider contract and bounded two-peer SDP mailbox tests (no deployment).
- [ ] Real WebRTC data channel, network/cloud signaling adapter and direct/TURN validation.
- [ ] Room-scoped authenticated invitation consumption/revocation, membership and group key lifecycle.
- [ ] Explicit opt-in display-message integration; never expose local tool execution or account credentials to peers.


## 26 Dec local follow-up (prototype-level accomplishments)
- [x] Seven versioned room-template workflows; deterministic registered MCP catalog-based recommendations, manual confirmation and no implicit permissions. Real semantic plugin discovery/room-resource binding still open.
- [x] Opt-in static token fingerprint identity for loopback and corresponding dashboard mode. No production auth or OS-level sandbox.
- [x] Structural snapshot delta and evidence-referenced diagnostics SDK, plus explicit owner-only manual HTTP context routes. No live browser/desktop/game or automatic event subscription validation.
- [x] Host-only evidence-backed structural action verification/permission wrapper tested with injected mock driver. No native action execution endpoint; generic client cannot forge runtime-managed outcomes.
- [x] Host and browser-native crypto/RTC-compatible two-peer room SDK, owner/guest close and strict bounded signaling contracts, mock RTC tests; live network remains open.
- [x] Isolated local benchmark with 50 simultaneously live mock ACP subprocesses (also 4/12/25), all fake prompts and cleanup verified; real providers and hardware-dependent supported limit remain open.
- [x] Cloudflare-compatible signaling-only worker reference and browser/host HTTPS client; fake atomic storage + local HTTP tests. No actual deployment, WAN/ICE/TURN, operator provisioning or production load test.
- [x] Verified local SQLite snapshot and restore-to-new-file tool; source never overwritten. No production recovery guarantee, native Windows/old Node versions remain unverified.
