# Universal AI Platform

**A shared environment runtime for AI agents — not another agent chat application.**

Universal AI Platform is being built around one core idea: an agent should understand a digital environment through the best evidence that environment exposes, not be forced to guess everything from pixels.

The runtime normalizes structured state, event streams, visual observations, and explicitly marked inferences. It gives adapters one contract, applies deny-by-default capability permissions, and verifies actions against the environment after execution.

> This repository is an early foundation, not a finished universal automation product. It now includes a browser adapter, Windows UI Automation, Linux AT-SPI and macOS Accessibility readers, plus a read-only Minecraft adapter for MCP Fabric.

## Design principles

1. **Native evidence first.** Prefer an environment's supported API, object model, accessibility tree, DOM, editor API, or plugin interface.
2. **Visual fallback, not visual dependence.** Use screenshots and vision when native structure is absent, incomplete, or insufficient.
3. **Keep evidence types distinct.** Structured state, events, visual observations, and model inferences must never silently become interchangeable facts.
4. **Least privilege.** An adapter advertises capabilities; the runtime denies actions unless the capability is explicitly allowed. Write and destructive actions require approval.
5. **Verify outcomes.** An action is not reported as verified merely because an adapter returned success. The runtime asks the adapter to check the resulting state.
6. **Adapters, not one-off integrations.** Agents use a common runtime contract while each environment adapter speaks its native protocol.

## Current implementation

- Typed environment, capability, observation, action, execution, and verification models.
- Adapter interface and registry for multiple environments.
- Observation provenance and confidence metadata.
- Synchronous event bus with a bounded event history.
- Deny-by-default permission policy with mandatory approval for write/destructive capabilities.
- Action execution with separate post-action verification.
- In-memory example adapter and standard-library unit tests.
- **Playwright browser adapter:** DOM and optional ARIA accessibility-tree snapshots, bounded metadata, lifecycle events, read-only default, and approval-gated clicks.
- **Desktop adapters:** Windows UIA, Linux AT-SPI, and macOS AXUIElement read-only providers with bounded trees and omission of text/value contents.
- **Minecraft adapter:** read-only MCP Fabric bridge client for native game status, player state, nearby entities, a bounded block region, time/weather, and untrusted game events.
- **Adapter SDK:** manifests and a conformance validator for third-party integrations.
- **Collaboration core:** persistent SQLite workspaces, workspace memberships, public/private rooms, room roles, personal/shared agent records, session metadata, and task lifecycle management.
- **Plugin catalog:** strict manifest validation, room-type recommendations, and manager-approved plugin metadata attached to rooms. Plugin code is never auto-imported or executed.
- **Provider integration:** a provider-neutral session lifecycle interface, explicit registry, session coordinator, and a local Codex CLI adapter. Codex runs with a read-only sandbox by default, owner-scoped workspace allowlists, resumable thread IDs, bounded timeouts, and isolated Codex profiles for multi-account hosting. Claude and Gemini adapters are not implemented yet.
- **HTTP API and dashboard:** optional FastAPI endpoints for authenticated workspace, room, agent-record, task, plugin-manifest, and registered-provider session operations, plus room-scoped Server-Sent Events for collaboration lifecycle updates. An initial browser dashboard provides workspace/room selection, agent registration, task creation, provider-session controls, registered-provider discovery, and live room events. The host must inject a real authentication resolver; the dashboard does not implement login.
- **Coordinate SDK:** shared screen/window/viewport/element coordinate frames with explicit origins, offsets, unit labels, scale transforms, and reversible point/rectangle conversion. Adapters must provide measured transforms; the SDK does not guess them.

## Quick start

Requires Python 3.11 or newer.

Install the package and the optional integrations you need:

    python -m pip install -e ".[test,browser,mcp]"

Install the Playwright browser binary (one-time setup):

    python -m playwright install chromium

Run the tests:

    python -m unittest discover -s tests -v

Run the in-memory reference example:

    python examples/quickstart.py

The in-memory example makes no network calls and requires no model credentials.

Install the optional HTTP API and ASGI server with:

    python -m pip install -e ".[api]"

The API requires a trusted identity resolver from your host application's authentication system. After the host authenticates a user, open `/dashboard` for the initial workspace/room control panel. See [docs/http-api.md](docs/http-api.md) before exposing it to a network. It intentionally has no insecure default login or user-ID header authentication.

The collaboration service uses SQLite from the Python standard library:
```python
from uair import CollaborationService, RoomVisibility, AgentVisibility

store = CollaborationService("uair.sqlite3")
workspace = store.create_workspace(owner_user_id="user-1", name="My Team")
room = store.create_room(
    actor_user_id="user-1",
    workspace_id=workspace.id,
    name="Software",
    kind="software",
    visibility=RoomVisibility.PRIVATE,
)
agent = store.register_agent(
    actor_user_id="user-1",
    workspace_id=workspace.id,
    name="Local Codex",
    provider_id="codex-cli",
    visibility=AgentVisibility.PERSONAL,
)
store.attach_agent_to_room(
    actor_user_id="user-1", room_id=room.id, agent_id=agent.id
)
task = store.create_task(
    actor_user_id="user-1",
    room_id=room.id,
    title="Implement API",
    assigned_agent_id=agent.id,
)
store.close()
```

This creates collaboration records; it does not launch Codex. A concrete provider adapter must be registered by the host application to start or resume a real AI process. The local Codex CLI adapter is included; see [docs/codex-provider.md](docs/codex-provider.md) for setup and its security limits.

## Browser adapter

The adapter accepts an existing **synchronous Playwright Page**. It does not launch a browser, log in, or take control of a user's browser profile for you.

    from playwright.sync_api import sync_playwright
    from uair import AdapterRegistry, EnvironmentRuntime, PermissionPolicy
    from uair.adapters import PlaywrightAdapter

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page()
        page.goto("https://example.com")

        adapter = PlaywrightAdapter(
            page,
            environment_id="example-browser",
            allowed_origins=["https://example.com"],
            allow_interactions=False,
        )
        registry = AdapterRegistry()
        registry.register(adapter)
        runtime = EnvironmentRuntime(
            registry=registry,
            policy=PermissionPolicy(
                allowed_capabilities=frozenset({"browser.read"})
            ),
        )

        adapter.events.subscribe(
            "browser.navigation",
            lambda event: print("Navigation:", event.payload["url"]),
        )
        snapshot = runtime.observe("example-browser")[0]
        print(snapshot.data["title"])
        print(snapshot.data["interactive_elements"])
        browser.close()

For an explicitly controlled test page, click actions can be enabled using allow_interactions=True, browser.click in the runtime allowlist, and approved=True on the action request. The action must provide an expected_url and/or expected_text so the postcondition can be checked. Only one visible element may match the selector. External link/form targets and new-tab targets are blocked.

The adapter uses the page's DOM and, with Playwright 1.49 or newer, captures the ARIA accessibility tree as a separate evidence field. A missing/failed ARIA snapshot does not discard the DOM evidence. This is not a guarantee that every DOM element is visible to the user, and it does not capture canvas/WebGL/game rendering. A page's script can still initiate navigation or network activity. Use a disposable browser context and enforce network egress restrictions for untrusted pages; the origin check is not a full browser sandbox.

## Desktop adapter

Windows: install python -m pip install -e ".[desktop]". Linux: install python3-pyatspi and at-spi2-core from your distribution. macOS: install python -m pip install -e ".[macos-desktop]" and grant Accessibility permission to the host process. All three providers are read-only. See docs/desktop-adapter.md.

## Minecraft adapter

For a local MCP Fabric installation, install the optional integration with python -m pip install -e ".[game]" and pass a loopback bridge URL plus its read-only token to MCPFabricHTTPClient. It cannot modify the game. See docs/minecraft-adapter.md.

## Adapter SDK

Third-party developers can publish a bounded JSON AdapterManifest, load it explicitly, validate adapter metadata/observations, and register only valid adapters. Try python examples/register_memory_adapter.py. No untrusted Python entry points are auto-imported. See docs/adapter-sdk.md.

## MCP server for AI hosts

The optional MCP bridge exposes read-only environment discovery, structured observations, and recent events to compatible AI hosts:

    python -m pip install -e ".[mcp]"
    python examples/mcp_memory_server.py

The server uses stdio for local hosts. It does not expose action execution yet; AI agents cannot self-approve clicks or writes. See docs/mcp-integration.md.

## Architecture

    User-provided AI / agent host (decision-maker)
                |
        Provider lifecycle API
                |
     Workspace / Rooms / Tasks / Plugin catalog
                |
          Environment Runtime
       +--------+---------+
       |        |         |
    Observe   Policy    Verify
       |        |         |
       +---- Adapter API -+
                |
    Browser / Desktop / Game / Editor / API
                |
      Native state + events + visual fallback

The platform does not include its own autonomous planner. The connected AI decides what work should be done and which available rooms, agents, and tools it needs. The platform stores collaboration state and enforces membership, capability, and room boundaries.

See docs/architecture.md, docs/adapter-contract.md, docs/collaboration-core.md, and docs/coordinate-frames.md.

## Planned adapters

- Browser: DOM, accessibility tree, browser events, and Playwright integration. Initial DOM adapter implemented.
- Desktop: Windows UIA read adapter implemented; Linux/macOS accessibility providers and visual fallback remain future work.
- Games: Minecraft/MCP Fabric read adapter implemented; other game/mod/plugin APIs and visibility information remain future work.
- Creative tools: scene graphs, layers, nodes, objects, and application events.
- Developer tools: syntax trees, symbols, diagnostics, terminal/task results, and editor APIs.

An adapter must report only data it is authorized and technically able to access. Multiplayer game restrictions, application policies, anti-cheat boundaries, and user permissions remain in force.

## Collaboration core

The collaboration service is a persistent metadata layer. It supports workspaces, membership roles, workspace-wide/private rooms, room access grants, personal/shared agent records, provider session records, task assignment, and explicit task-state transitions. It does not call an AI model or make planning decisions.

See [docs/collaboration-core.md](docs/collaboration-core.md) for setup, usage, and current security boundaries.

## Roadmap

- [x] Runtime contracts and evidence model
- [x] Capability policy and action verification flow
- [x] In-memory reference adapter and tests
- [x] Playwright DOM and ARIA snapshot adapter with fake-page contract tests
- [x] Browser main-frame navigation/load events forwarded to the runtime event bus
- [ ] Browser screenshot/visual evidence transport to vision-capable AI hosts
- [ ] Browser accessibility tree and richer network/event-stream integration
- [ ] Persistent event/state store and streaming transport
- [x] Windows UI Automation read adapter
- [x] Linux AT-SPI and macOS Accessibility read adapters (fake-provider CI tests; live OS smoke tests pending)
- [x] Adapter manifest SDK and contract validator
- [x] Minecraft MCP Fabric read-only integration
- [x] Read-only MCP bridge for environment discovery, observation, and events
- [ ] Human approval channel and audited action tools
- [x] Persistent workspace, room, agent-record, session-metadata, and task lifecycle core
- [x] Provider-neutral lifecycle contract and explicit provider registry
- [x] Validated plugin manifest catalog and room-type recommendations
- [x] Manager-approved plugin metadata attachment to rooms
- [x] Local Codex CLI provider adapter (read-only default, resumable sessions, isolated account profiles)
- [ ] Claude / Gemini provider adapters and authenticated account consent flow
- [x] Authenticated REST API foundation (host-provided identity resolver required)
- [x] Initial authenticated room-scoped SSE event stream for task, room, and provider-session lifecycle updates (in-memory, no replay yet)
- [x] Initial authenticated workspace/room dashboard (no built-in sign-in)
- [ ] Durable event log, reconnect/replay cursors, and a full-featured company/room administration UI
- [ ] Plugin discovery from connected tool servers, process isolation, signing, and revocation
- [x] Common coordinate frame/point/rectangle transform utility
- [ ] Observability, tracing, and conformance test suite

## Related repositories

The maintainer's existing repositories contain candidate integration points for multi-agent orchestration and environment-specific adapters. They are intentionally kept separate for now; this project defines the common runtime contract instead of copying entire upstream codebases into one repository.

## Security

See SECURITY.md. Never commit API keys, session cookies, access tokens, or local authentication files. Do not expose an adapter endpoint to a network without authentication, authorization, and transport protections.

## License

MIT. See LICENSE.
