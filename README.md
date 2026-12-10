# Universal AI Platform

**A shared environment runtime for AI agents — not another agent chat application.**

Universal AI Platform is being built around one core idea: an agent should understand a digital environment through the best evidence that environment exposes, not be forced to guess everything from pixels.

The runtime normalizes structured state, event streams, visual observations, and explicitly marked inferences. It gives adapters one contract, applies deny-by-default capability permissions, and verifies actions against the environment after execution.

> This repository is an early foundation, not a finished universal automation product. Browser, desktop, game, and creative-app adapters are roadmap items; the in-memory adapter is currently the executable reference implementation.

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

## Quick start

Requires Python 3.11 or newer.

Install the package in editable mode:

    python -m pip install -e ".[test]"

Run the tests:

    python -m unittest discover -s tests -v

Run the reference example:

    python examples/quickstart.py

The example uses an in-memory simulation. It makes no network calls and does not require model credentials.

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

See [docs/architecture.md](docs/architecture.md) and [docs/adapter-contract.md](docs/adapter-contract.md).

## Planned adapters

- Browser: DOM, accessibility tree, browser events, and Playwright integration.
- Desktop: accessibility APIs, window/application state, and visual fallback.
- Games: supported game/mod/plugin APIs, world state, entity state, events, and visibility information.
- Creative tools: scene graphs, layers, nodes, objects, and application events.
- Developer tools: syntax trees, symbols, diagnostics, terminal/task results, and editor APIs.

An adapter must report only data it is authorized and technically able to access. Multiplayer game restrictions, application policies, anti-cheat boundaries, and user permissions remain in force.

## Roadmap

- [x] Runtime contracts and evidence model
- [x] Capability policy and action verification flow
- [x] In-memory reference adapter and tests
- [ ] Browser adapter prototype
- [ ] Persistent event/state store and streaming transport
- [ ] Desktop accessibility adapter
- [ ] Game adapter SDK and first supported integration
- [ ] Agent-provider bridge and multi-agent workspace layer
- [ ] Plugin discovery, lifecycle, isolation, and signing
- [ ] Observability, tracing, and conformance test suite

## Related repositories

The maintainer's existing repositories contain candidate integration points for multi-agent orchestration and environment-specific adapters. They are intentionally kept separate for now; this project defines the common runtime contract instead of copying entire upstream codebases into one repository.

## Security

See [SECURITY.md](SECURITY.md). Never commit API keys, session cookies, access tokens, or local authentication files. Do not expose an adapter endpoint to a network without authentication, authorization, and transport protections.

## License

MIT. See [LICENSE](LICENSE).
