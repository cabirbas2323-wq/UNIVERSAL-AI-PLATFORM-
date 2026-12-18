# Roadmap

The roadmap is intentionally incremental. The stated long-term capability of coordinating up to 50 agents is a scale target, not a claim about the current implementation.

## Milestone 0 — foundation

- [x] Create a documented modular repository layout.
- [x] Define framework-independent environment coordinate, observation, adapter, and action-result contracts.
- [x] Add deterministic unit tests for coordinate conversion and contract invariants.
- [x] Add a CI workflow that runs core tests on Python 3.11 and 3.12.
- [ ] Add package publishing checks.

## Milestone 1 — environment observation and adapter runtime

- [x] Define read-only adapter contracts separate from action-capable adapters.
- [x] Add an optional Playwright browser adapter for visible interactive DOM elements and viewport geometry.
- [x] Reject screen-coordinate conversion when physical window offsets are unknown.
- [x] Add privacy tests for password fields, form values, titles, and URL data.
- [x] Define versioned environment-event schema and sequence metadata.
- [x] Add bounded incremental DOM and page event monitoring to the Playwright adapter.
- [x] Report queue overflow and document replacement explicitly.
- [x] Add fake-page, privacy, and real Chromium event-stream tests.
- [x] Add a reusable thread-safe adapter registry with exact capability discovery and externally reported health status.
- [ ] Add desktop and game event adapters.

## Milestone 2 — safe action execution

- [x] Define user, agent-session, room, and resource identities for scoped actions.
- [x] Add deny-by-default permission evaluation with room-scoped grants and explicit-deny precedence.
- [x] Add action lifecycle records with idempotency keys and terminal outcome states.
- [x] Require verification evidence before an action can be marked succeeded.
- [x] Add room-owner audit events for grants, revocations, authorization decisions, and action outcomes.
- [x] Persist permission grants, idempotent action records, and audit history with atomic grant/action audit writes.
- [ ] Connect action records to a permission-checked environment adapter runner with deadlines and cancellation.

## Milestone 3 — rooms, tools, and sessions

- [x] Add SQLite workspace and room metadata with owner/editor/viewer membership checks.
- [x] Persist Node.js workspace, room, membership, session, and opt-in message records across server restarts.
- [x] Add independent provider-neutral agent-session records and lifecycle transitions.
- [x] Add private-by-default session details and message history.
- [x] Add opt-in inter-agent messaging requiring consent from both sessions in the same room.
- [ ] Add immutable room templates, resource bindings, and explicit tool approval.
- [x] Add an ACP process adapter for native/bridged Codex, Claude, and Gemini sessions.
- [x] Connect ACP process start/prompt/stop to persistent READY/BUSY/FAILED/STOPPED session state.
- [ ] Run authenticated smoke tests against user-installed provider CLIs on supported operating systems.
- [ ] Add human-controlled task and artifact sharing between sessions.
- [ ] Implement one end-to-end software-development room.

## Milestone 4 — collaboration and scale

- [ ] Add multi-user workspaces, ownership, invitations, and per-user agent visibility.
- [ ] Add opt-in inter-agent messaging and artifact handoff.
- [ ] Add scheduling, back-pressure, quotas, and resource-aware agent limits.
- [ ] Load-test increasing concurrent sessions before setting a supported agent limit.

## Milestone 5 — more environments and public SDK

- [ ] Add desktop accessibility adapters for supported operating systems.
- [ ] Add game adapters through official APIs, plugins, or protocol-level interfaces where permitted.
- [ ] Add optional visual perception as a fallback and evidence source.
- [ ] Evaluate confidence calibration using labelled test scenarios.
- [ ] Stabilize the public API / SDK and publish adapter-authoring guidance.

## Release rule

A milestone is complete only when the code, tests, documentation, security boundaries, and observed limitations agree. A planned feature must not be described as implemented merely because its interface exists.
