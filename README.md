# UNIVERSAL AI PLATFORM

**Open-source, modular infrastructure for connecting existing AI agents to shared workspaces, reusable rooms, tools, and structured environment information.**

The platform is not another foundation model and does not contain a mandatory central planning agent. The user selects the AI systems (for example Codex, Claude, or Gemini); those AIs decide how to plan and coordinate. Universal AI Platform supplies sessions, rooms, permission boundaries, integrations, and environment observations.

> **Status: early development / not production-ready.** The current TypeScript/Node.js runtime has transaction-backed SQLite persistence, a versioned room template catalog, and a real ACP v1 stdio subprocess client for Codex, Claude, and Gemini CLI adapters. The ACP provider CLI must already be installed and authenticated on the host. Authentication is still a local development identity gate, not a real identity provider. A read-only Chromium accessibility observer is available through the local Chrome DevTools Protocol (CDP); it returns semantic controls and viewport geometry, not screenshots or page text. It requires Chrome to be started with loopback remote debugging. Real-browser host smoke tests have not yet been performed. A local development dashboard now covers room collaboration and session management, but it is not a production UI. There is no OS-level process sandbox, production action runner, or game adapter. An optional Touchpoint-based native desktop observer is now present but disabled by default; its live UI Automation smoke test remains outstanding. A room-scoped local MCP stdio client is also available for legacy MCP servers, with owner registration and per-session/per-tool grants; remote transport and modern 2026-era discovery are not yet implemented.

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
│   ├── platform/
│   │   ├── models.ts
│   │   ├── security.ts
│   │   ├── store.ts
│   │   └── sqlite.ts
│   ├── tests/
│   ├── dashboard.ts
│   └── server.ts
├── package.json
├── bun.lock
└── tsconfig.json
~~~

## What works today

- Workspace and room records with owner/editor/viewer membership checks.
- Independent agent-session metadata, guarded lifecycle transitions, and owner-private session history.
- Shared room tasks, lifecycle updates, and text artifacts linked to tasks.
- See [Room collaboration](docs/ROOM_COLLABORATION.md) for task, assignment, artifact, and API details.
- Room messages require both active (ready or busy) sessions to opt in and are stored in private session history; they do not automatically prompt providers.
- Room-scoped permission grants, action lifecycle records, and audit events.
- File-backed SQLite persistence for the records above, including tasks and text artifacts, with restore after server restart.
- A versioned Software Development room template that atomically creates Development, Test and Review, and Bug Fix rooms. Template capability hints never auto-grant access or start agents.
- Real ACP v1 stdio child processes for Gemini CLI (`gemini --acp`), Codex ACP (`codex-acp`), and Claude Agent ACP (`claude-agent-acp`).
- Provider initialization and session creation, prompt submission, streamed response events, process shutdown, timeouts, and unexpected-exit recovery.
- Session-owner-controlled ACP permission decisions surfaced in the local dashboard. Requests expire and are cancelled by default; persistent "always allow" decisions are not accepted.
- Local dashboard for workspace and room creation, task/artifact handoff, saving ACP responses as artifacts, session controls/events, permission requests, MCP server registration/start/stop/removal, tool discovery, expiring per-session MCP grants, environment adapter status, and audit.
- Separate process per session and working directories confined to `UAP_WORKSPACE_ROOT`.
- Active session records are marked failed after restart because the old provider processes cannot be assumed to still exist.
- Versioned schema migrations (v1-v3), foreign-key constraints, transaction-backed writes, and indexed room/session/task lookups.
- Coordinate-frame definitions that distinguish viewport/window/screen/game-world spaces and refuse guessed mappings.
- Adapter registration, capability discovery, and user-triggered read-only health checks; discovery does not grant permission.
- Room-scoped local MCP stdio server registration, initialization, bounded tools/list and tools/call, and legacy tools/list_changed handling. MCP configurations persist in SQLite and are manually restarted by a room owner after platform restart.
- MCP server registration/removal restricted to room owners; child processes launched without a shell, with a workspace-root-constrained working directory and explicitly selected inherited environment-variable names.
- MCP tool calls require an exact per-session/per-tool room grant, create audit/action records, and remain unverified until a separate evidence-backed verification mechanism exists.
- Optional read-only native desktop observation via the MIT-licensed Touchpoint 0.3.0 Python sidecar (Windows UIA, macOS Accessibility, Linux AT-SPI2); disabled by default, labels opt-in, no values/actions/screenshots.
- Read-only local Chromium observation via CDP: accessible interactive roles/states and viewport geometry, with labels/title disabled unless explicitly opted in. Cookies, storage, form values, page text, and screenshots are not collected; only the page origin is retained, while URL paths and query strings are discarded.
- Baseline platform, environment, SQLite restart, and HTTP security tests.

## Known limitations

- Production authentication and secure session/token validation are not implemented. Production startup is deliberately blocked.
- The current development identity accepts caller-provided identity only when UAP_ENABLE_INSECURE_DEV_AUTH=true and only binds to loopback. It is not authentication.
- SQLite persistence currently uses transactional snapshot upserts to preserve existing domain validation. This is a migration bridge, not yet optimized for high write volume or large datasets.
- The implementation uses Node's built-in node:sqlite module. It is still experimental in Node.js 22 and a release candidate in current Node.js 24 documentation; review this stability status before production use.
- The ACP runtime is implemented, but provider smoke tests require the corresponding CLI to be installed and authenticated on the host. GitHub CI exercises the protocol with a fake ACP subprocess, not paid provider accounts.
- Browser observation currently supports local Chromium/Chrome only through CDP. It does not automate page actions or run arbitrary JavaScript, and does not support Firefox/WebKit. CI exercises a fake CDP transport; run the documented local Chrome smoke test before relying on a real browser connection.
- Native desktop observation is an optional, read-only Touchpoint sidecar. It is disabled by default and has not been smoke-tested on the user's Windows host. It exposes only window discovery and bounded accessibility roles/states/geometry; no text values, screenshots, or actions are returned. Touchpoint is Alpha, so app-specific UIA behavior may vary.
- Child processes still run under the platform server's operating-system account. A working-directory boundary and provider-specific environment allowlist are not an OS sandbox; do not expose this local-development runtime to untrusted users.
- Provider-side tool implementations are not guaranteed to request ACP permission for every action. ACP approval handling is fail-closed when a request is made, but it does not replace provider sandbox settings or OS isolation.
- MCP server configurations are stored in SQLite, but their processes are not auto-started after a platform restart. A room owner must start them again from the dashboard. Only local stdio and the legacy 2025-era lifecycle are implemented; remote Streamable HTTP, OAuth, the 2026-07-28 stateless protocol, resources/prompts, sampling and elicitation are not yet supported. Windows .cmd/.bat wrappers are rejected; use a native executable with explicit arguments.
- Local MCP child processes run with the platform account. Working-directory and environment controls are not an OS sandbox; use only trusted servers.
- There is no secret manager, complete plugin manifest lifecycle, Context Engine, game adapter, or production action executor. The local dashboard supports MCP administration, but process isolation, real authentication, and production deployment controls remain incomplete.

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

GitHub Actions runs Node.js 22 on Linux and Windows, and Node.js 22 and 24 on Linux.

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

The server defaults to 127.0.0.1:3000; open http://127.0.0.1:3000 for the local dashboard. It writes its database to ./data/universal-ai-platform.sqlite. Set UAP_DB_PATH to choose another location. ACP child processes use ./workspaces by default; set UAP_WORKSPACE_ROOT to change the root. A session's workingDirectory parameter must be a relative path under that root. The data/ and workspaces/ directories are git-ignored. Set UAP_STORAGE=memory only when an explicitly disposable in-memory development store is needed.

Production mode refuses to start until real authentication and secure identity handling are implemented.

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
