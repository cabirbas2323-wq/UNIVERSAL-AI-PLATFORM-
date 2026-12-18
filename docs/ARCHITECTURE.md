# Architecture and Runtime Boundaries

## Product boundary

Universal AI Platform is infrastructure around AI systems selected by the user. It does not ship a new foundation model or a mandatory autonomous planning agent. Connected AIs decide how to plan and coordinate; the platform exposes capabilities, state, resource boundaries, and execution results.

## Current TypeScript runtime

The implementation lives under src/:

- **Platform models and store:** workspace, room, membership, session, and message records. InMemoryPlatformStore is used by tests and explicit disposable-memory mode.
- **SQLite persistence:** SQLitePlatformStore maps the existing domain-store snapshots to normalized tables in a migration-backed database. SQLiteActionPolicy persists grants, actions, and audit events in the same database.
- **Platform security:** room-scoped permission grants, action lifecycle records, and audit events. The current policy denies by default and requires evidence before an action can be marked succeeded.
- **Environment:** coordinate-frame definitions, observation contracts, and an adapter registry.
- **ACP adapter:** provider command profiles for Gemini, Codex, and Claude. The current session manager simulates a provider response; it does not spawn or supervise a CLI process.
- **Playwright adapter:** publishes a read-only adapter descriptor. Live observation is not implemented in this TypeScript runtime and the HTTP endpoint returns 501.
- **HTTP server:** Express routes for the demo workspace/room/session, policy, registry, and coordinate contracts.

## SQLite persistence model

Schema version 1 stores workspaces, workspace membership, rooms, room membership, agent sessions, agent messages, permission grants, action records, and audit events. Foreign keys and role/status/effect checks protect persisted relationships and enumerated fields. Mutations run in SQLite transactions.

The first implementation uses snapshot upserts to preserve existing in-memory domain validation and authorization rules. This deliberately favors a low-risk migration over a fully rewritten repository layer. It is not yet optimized for large data sets or high write concurrency; focused repositories and explicit deletion semantics are future work.

When the platform restarts, sessions previously in connecting, ready, or busy states are marked failed and messaging consent is disabled. The database cannot prove an external process is still alive.

The current adapter uses Node's built-in node:sqlite API. Its stability level differs by Node release: it remains experimental in Node.js 22, while current Node.js 24 documentation labels it a release candidate. This is a development foundation, not a production stability guarantee.

## Room templates

The room-template catalog is versioned and returns defensive copies. The first software-development template creates Development, Test and Review, and Bug Fix rooms in one batch. It includes required-resource and capability hints only. Template instantiation does not bind repositories, start agents, or grant permissions; the user-selected AI and workspace owner decide the next steps.

Room batches are validated in memory and persisted in one SQLite transaction, so a failed batch does not leave a partial set of template rooms.

## Intended request path

~~~text
Human or user-selected AI
          |
          v
API / session gateway
          |
          v
Authenticated identity (not implemented)
          |
          v
Workspace + room membership + scoped policy
          |
          +---- Provider adapters (Codex / Claude / Gemini)
          |
          +---- Plugin and tool adapters
          |
          +---- Environment adapters (browser / desktop / game / APIs)
          |
          v
Evidence, events, and filtered context
          |
          v
User-selected AI receives results and makes the next decision
~~~

This is the target architecture, not a claim that all boxes are already implemented.

## Environment and coordinate model

The coordinate contract keeps screen, window, viewport, document, application, custom, and game-world spaces distinct. A frame declares its dimensions, unit, origin, axis directions, scale factor, and physical screen offset. A missing offset remains unknown; conversion fails rather than inventing a mapping.

Game-world coordinates require an explicit camera/projection transform. They must not be treated as screen pixels.

## Perception strategy

When an environment adapter becomes available, use the strongest useful signal in this order:

1. Structured application APIs, DOM/accessibility data, and element geometry.
2. Bounded event streams and incremental state changes.
3. Visual perception when structured data is absent or insufficient.

Sensitive content such as credentials, cookies, storage, form values, and private browser context must not be forwarded to every agent by default.

## Security and deployment boundary

Development mode can use caller-supplied identity only when UAP_ENABLE_INSECURE_DEV_AUTH=true and the server binds to loopback. Production startup remains blocked because a real authentication provider and secure identity/session validation are not implemented. SQLite persistence does not provide OS sandboxing, secret management, or provider-process isolation.

## Planned modules

Company invitations, room templates, plugin discovery and approval, Context Engine, evidence-backed inference, verified action execution, desktop/game adapters, public API/SDK, and dashboard remain future work. See the implementation plan for exit criteria.
