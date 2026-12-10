# Universal AI Platform

**A shared environment runtime for AI agents — not another agent chat application.**

Universal AI Platform is being built around one core idea: an agent should understand a digital environment through the best evidence that environment exposes, not be forced to guess everything from pixels.

The runtime normalizes structured state, event streams, visual observations, and explicitly marked inferences. It gives adapters one contract, applies deny-by-default capability permissions, and verifies actions against the environment after execution.

> This repository is an early foundation, not a finished universal automation product. A working Playwright browser adapter is now included; desktop, game, and creative-app adapters remain roadmap items.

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
- **Playwright browser adapter:** DOM and optional ARIA accessibility-tree snapshots, bounded text and interactive-element metadata, main-frame navigation/load events, same-origin allowlist, read-only default, and approval-gated click actions with explicit postconditions.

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

## MCP server for AI hosts

The optional MCP bridge exposes read-only environment discovery, structured observations, and recent events to compatible AI hosts:

    python -m pip install -e ".[mcp]"
    python examples/mcp_memory_server.py

The server uses stdio for local hosts. It does not expose action execution yet; AI agents cannot self-approve clicks or writes. See docs/mcp-integration.md.

## Architecture

    AI agents / orchestration layer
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

See docs/architecture.md and docs/adapter-contract.md.

## Planned adapters

- Browser: DOM, accessibility tree, browser events, and Playwright integration. Initial DOM adapter implemented.
- Desktop: accessibility APIs, window/application state, and visual fallback.
- Games: supported game/mod/plugin APIs, world state, entity state, events, and visibility information.
- Creative tools: scene graphs, layers, nodes, objects, and application events.
- Developer tools: syntax trees, symbols, diagnostics, terminal/task results, and editor APIs.

An adapter must report only data it is authorized and technically able to access. Multiplayer game restrictions, application policies, anti-cheat boundaries, and user permissions remain in force.

## Roadmap

- [x] Runtime contracts and evidence model
- [x] Capability policy and action verification flow
- [x] In-memory reference adapter and tests
- [x] Playwright DOM and ARIA snapshot adapter with fake-page contract tests
- [x] Browser main-frame navigation/load events forwarded to the runtime event bus
- [ ] Browser accessibility tree and richer network/event-stream integration
- [ ] Persistent event/state store and streaming transport
- [ ] Desktop accessibility adapter
- [ ] Game adapter SDK and first supported integration
- [x] Read-only MCP bridge for environment discovery, observation, and events
- [ ] Human approval channel and audited action tools
- [ ] Agent-provider bridge and multi-agent workspace layer
- [ ] Plugin discovery, lifecycle, isolation, and signing
- [ ] Observability, tracing, and conformance test suite

## Related repositories

The maintainer's existing repositories contain candidate integration points for multi-agent orchestration and environment-specific adapters. They are intentionally kept separate for now; this project defines the common runtime contract instead of copying entire upstream codebases into one repository.

## Security

See SECURITY.md. Never commit API keys, session cookies, access tokens, or local authentication files. Do not expose an adapter endpoint to a network without authentication, authorization, and transport protections.

## License

MIT. See LICENSE.
