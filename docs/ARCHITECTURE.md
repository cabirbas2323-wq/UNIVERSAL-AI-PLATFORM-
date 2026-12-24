> **Note:** written for the earlier Python implementation; parts are out of date. See the README for the current state.

# Initial Architecture

## 1. System boundary

Universal AI Platform is an integration and execution platform around existing AI systems. It does not ship a new general-purpose model or an internal autonomous planner. A connected AI may request capabilities; platform services validate identity, authorization, resource scope, and execution constraints before doing work.

The high-level request path is:

~~~text
Human / Connected AI
        |
        v
API and session gateway
        |
        v
Identity + policy checks ---- Room and resource scope
        |
        v
Capability / adapter registry
        |
        +---- Environment adapters (browser, desktop, game, API)
        |
        +---- Tool and plugin adapters
        |
        v
Observation / action contracts
        |
        +---- Evidence and event store
        +---- Context filtering for the requesting AI
        +---- Post-action verification
~~~

The platform reports available capabilities and observed facts. Task planning and cross-agent coordination decisions belong to the user's selected AI unless the user explicitly invokes a platform workflow that they control.

## 2. Module boundaries

- **Core:** agent connection records, independent sessions, lifecycle, task references, events, and state transitions.
- **Company:** users, teams, membership, shared projects, and ownership.
- **Rooms:** reusable, isolated workspaces containing tools, instructions, resources, agents, and policy bindings.
- **Plugins:** discovery of tool metadata and capabilities. A plugin description is untrusted input, not an authorization grant.
- **Environment:** stable environment and adapter contracts, coordinate frames, observations, and action outcomes.
- **Perception:** browser DOM/accessibility, desktop accessibility APIs, application APIs, game state, and optional visual processing.
- **Inference:** hypotheses based on collected evidence. Confidence must be calibrated against evaluation data; arbitrary percentages are prohibited.
- **Context Engine:** filters and packages the minimum relevant observations for the requesting AI session.
- **Actions:** checks permissions, executes approved operations, observes the resulting state, and reports verified / failed / unverified / denied.
- **API / SDK:** versioned public interfaces and adapter authoring helpers.
- **Dashboard:** human-facing management and audit interface.

Modules should communicate through versioned contracts rather than importing each other's internal implementation. A module may be extracted into its own package when its boundary and compatibility policy are stable.

## 3. Environment data model

An observation identifies its environment, adapter, capture time, coordinate frames, elements, events, and evidence. Element bounds always refer to a named frame; callers must not assume that screen, window, viewport, document, application, and game-world coordinates are interchangeable.

The current coordinate contract supports:

- explicit top-left or center origins;
- explicit positive axis directions;
- pixel and device-independent units through a declared scale factor;
- a known physical screen offset, or an explicit unknown-offset state;
- deterministic point and rectangle conversion only when a valid mapping exists.

The read-only browser adapter emits viewport-relative CSS-pixel bounds. Since page-level Playwright data does not reveal the physical browser-window position, that frame has unknown screen offsets. Screen conversion fails until a separate trusted desktop/window geometry source supplies the missing mapping.

A game-world coordinate frame is deliberately not converted to screen pixels without an explicit camera/projection implementation. Guessing that world units are pixels would create false locations.

## 4. Perception strategy

Use the strongest available signal with the lowest unnecessary cost:

1. Structural signals: DOM, accessibility trees, application APIs, game state, and element geometry.
2. Event signals: navigation, resize, visibility, focus, state changes, and adapter-reported events.
3. Visual signals: screenshots and image processing when structured signals are missing, incomplete, or insufficient.

Observation updates should be incremental where the adapter supports it. The first Playwright event monitor uses a bounded MutationObserver queue and reports node additions/removals, allowlisted attribute-name changes, text-change notifications, viewport resize, scroll, and document visibility. Payloads never carry text contents, attribute values, form values, full URLs, cookies, or storage. Queue overflow and document replacement are explicit events.\n\nThe Context Engine should send only the relevant changes and evidence to an AI session, not repeatedly forward whole-screen or whole-application dumps.

## 5. Adapter contract

An adapter declares its identity, version, supported coordinate spaces, and capabilities. A read-only adapter implements observation only; a full adapter may additionally expose actions. Adapters are environment-specific; the core package must not depend on Playwright, OS automation libraries, a game engine, or a particular AI provider.

The adapter registry is not an authorization system. A capability being present does not mean a user, room, or agent is allowed to invoke it.

## 6. Action lifecycle

Every action follows this conceptual sequence:

1. Resolve the requesting user, agent session, room, target environment, and requested operation.
2. Check policy and resource scope; deny by default when authorization is missing.
3. Execute only within granted permissions and record the request.
4. Observe the environment again or obtain authoritative result evidence.
5. Return succeeded, failed, unverified, or denied with supporting evidence where available.

The Environment Core event model includes schema version 1 and an optional per-document monotonic sequence number. The Playwright event monitor drains events in bounded batches and emits explicit overflow notifications so consumers know when a full refresh is needed.\n\nThe Environment Core enforces one important data invariant: an action cannot be labelled succeeded without verification evidence. It does not itself grant permissions or execute actions.

## 7. Provider and open-source integration strategy

Prefer small, replaceable adapters over tightly coupling the platform to a large orchestration framework. Before adopting a third-party project, review its license, maintenance activity, security posture, dependencies, extension points, and whether the integration needs a fork or only an adapter. Keep upstream attribution and license notices when code is reused.

The Playwright adapter is a separate, optional package. It uses an already-created asynchronous Playwright Page and does not force the core to depend on Playwright. It is read-only and can be replaced by a different browser driver that emits the same EnvironmentObservation model.

Other initial candidates include AgentTeams for room/collaboration patterns, Chrome DevTools MCP for diagnostics, desktop accessibility / computer-use projects, and Minecraft protocol or server adapters. They remain candidates, not confirmed runtime dependencies.
