# UNIVERSAL AI PLATFORM

**Open-source, modular infrastructure for connecting existing AI agents to shared workspaces, reusable rooms, tools, and structured environment information.**

The platform is not another foundation model and does not contain a mandatory central planning agent. The user selects the AI systems (for example Codex, Claude, or Gemini); those AIs decide how to plan and coordinate. Universal AI Platform supplies sessions, rooms, permission boundaries, integrations, and environment observations.

> **Status: early development / not production-ready.** This repository currently contains a TypeScript/Node.js foundation. Workspace, room, session, messaging, permission, and audit state is held in memory. Provider command profiles exist, but the ACP session manager returns simulated responses and does not launch provider processes. The Playwright adapter is currently a descriptor/stub; live browser observation is not available. Production authentication, durable storage, process isolation, and a real action runner are not implemented.

## Current source layout

~~~text
.
├── .github/workflows/ci.yml
├── docs/
│   ├── ARCHITECTURE.md
│   ├── IMPLEMENTATION_PLAN.md
│   ├── INTEGRATIONS.md
│   ├── ROADMAP.md
│   └── SECURITY.md
├── src/
│   ├── adapters/
│   │   ├── acp.ts
│   │   └── playwright.ts
│   ├── environment/
│   │   ├── coordinates.ts
│   │   ├── models.ts
│   │   └── registry.ts
│   ├── platform/
│   │   ├── models.ts
│   │   ├── security.ts
│   │   └── store.ts
│   ├── tests/
│   └── server.ts
├── package.json
├── bun.lock
└── tsconfig.json
~~~

## What works today

- In-memory workspace and room records with owner/editor/viewer membership checks.
- Independent session metadata, guarded lifecycle transitions, and owner-private session history.
- Agent-to-agent messages only when both sessions explicitly opt in and belong to the same room.
- Room-scoped action permission evaluation and audit records (also in memory).
- Coordinate-frame definitions that distinguish viewport/window/screen/game-world spaces and refuse guessed mappings.
- Adapter registration and capability discovery; discovery does not grant permission.
- An Express API and a small read-only status/inspection page.

## Known limitations

- Restarting the server loses all workspaces, rooms, sessions, messages, permissions, and audit records.
- The x-actor-user-id header, body identity, and query identity are insecure development identity inputs. They are accepted only when UAP_ENABLE_INSECURE_DEV_AUTH=true is explicitly set outside production. The server binds to loopback by default and rejects this mode on non-loopback hosts.
- Production startup is deliberately blocked until real authentication and durable storage are implemented.
- ACP responses are simulated; Codex, Claude, and Gemini subprocesses are not started.
- Live Playwright observation is not implemented; the browser endpoint returns HTTP 501.
- No desktop/game adapter, plugin approval flow, shared context engine, or production dashboard exists.

## Requirements

- Node.js 22 or 24
- Bun (used to install from the committed bun.lock)

## Install and validate

~~~bash
bun install --frozen-lockfile
npm run check
npm test
npm run build
~~~

The CI workflow runs the same checks on Node.js 22 and 24.

## Run a local development demo

Only use the insecure demo identity on a private local machine. Do not expose it to a LAN, public IP, reverse proxy, or untrusted user.

~~~bash
UAP_ENABLE_INSECURE_DEV_AUTH=true bun run dev
~~~

PowerShell:

~~~powershell
$env:UAP_ENABLE_INSECURE_DEV_AUTH = "true"
bun run dev
~~~

The server defaults to 127.0.0.1:3000. Production mode refuses to start until an authentication provider and durable storage are implemented.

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
