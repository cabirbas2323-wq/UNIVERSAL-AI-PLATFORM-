# Architecture and Runtime Boundaries

## Product boundary

Universal AI Platform is infrastructure around AI systems selected by the user. It does not ship a new foundation model or a mandatory autonomous planning agent. Connected AIs decide how to plan and coordinate; the platform exposes capabilities, state, resource boundaries, and execution results.

## Current TypeScript runtime

The current implementation lives under src/:

- **Platform models and store:** workspace, room, membership, session, and message records. The current InMemoryPlatformStore is volatile and is not a production database.
- **Platform security:** room-scoped permission grants, action lifecycle records, and audit events. These are also held in memory.
- **Environment:** coordinate-frame definitions, observation contracts, and an adapter registry.
- **ACP adapter:** provider command profiles for Gemini, Codex, and Claude. The current session manager simulates a provider response; it does not spawn or supervise a CLI process.
- **Playwright adapter:** publishes a read-only adapter descriptor. Live observation is not implemented in this TypeScript runtime and the HTTP endpoint returns 501.
- **HTTP server:** Express routes for the demo workspace/room/session, policy, registry, and coordinate contracts.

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

The current server uses an in-memory store and has no production authentication provider. An insecure development identity mode is opt-in and must bind only to loopback. Production startup is blocked until real authentication and durable storage are implemented. This does not provide OS sandboxing or isolate provider processes.

## Planned modules

Company/workspace collaboration, room templates, plugin discovery and approval, Context Engine, evidence-backed inference, verified action execution, desktop/game adapters, public API/SDK, and dashboard remain future work. See the implementation plan for exit criteria.
