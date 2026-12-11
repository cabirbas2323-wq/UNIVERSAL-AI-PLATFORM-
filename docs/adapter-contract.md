# Adapter contract

Every adapter subclasses EnvironmentAdapter and implements four pieces of behavior.

## Descriptor

The descriptor supplies a stable environment ID, display name, adapter name, metadata, and a unique list of capabilities. Capability risk is READ, WRITE, or DESTRUCTIVE. Every adapter must set read_capability to the name of one of its declared READ capabilities. The runtime checks this permission before observe() and before post-action verification.

Do not advertise a capability unless the adapter can enforce it. Do not imply access to server-authoritative or private state when the environment does not expose that state to the user.

## observe()

Return zero or more Observation objects. Every observation must identify the same environment and adapter as the descriptor.

Use STRUCTURED_STATE only for facts returned by a supported structured/native interface. Use EVENT for discrete changes, VISUAL for rendered-image evidence, and INFERENCE for derived guesses. Keep confidence, timestamp, and source reference where available.

A screenshot does not prove that an object exists in the underlying world model. A world-state API does not prove that the object is visible in the current viewport. Use visible_to_user only when the adapter has a defensible basis for that claim.

## execute(action)

The runtime authorizes the requested capability before calling execute(). The adapter must still validate the operation, input values, target, and environment-side authorization. Never pass untrusted parameters to a shell or privileged command without strict validation.

Return ActionExecution(success=False, ...) when the operation did not happen. A successful response means only that the adapter believes the operation was accepted; it is not final verification.

## verify(action, execution)

Inspect the resulting state independently where possible. Return VerificationResult(verified=True, evidence_ids=..., note=...) only when the postcondition is supported by evidence. If the environment does not expose a reliable check, return verified=False.

## Playwright browser adapter

PlaywrightAdapter accepts an existing synchronous Playwright Page; the optional dependency is installed with pip install -e ".[browser]".

- browser.read returns a bounded structured DOM snapshot: URL, title, body text, and metadata for links, buttons, form controls, and ARIA-role elements. With Playwright 1.49+, it also includes the page's ARIA accessibility snapshot as separate evidence.
- The snapshot intentionally omits input values, including passwords and other potentially sensitive field contents.
- browser.click is not advertised unless allow_interactions=True. It is a WRITE capability and still requires runtime allowlisting and explicit action approval.
- Clicks require a unique visible selector and an expected URL and/or text postcondition. External links/form targets and _blank targets are refused.
- The adapter checks the current page origin before reading and after a click. This is an extra guard, not a network sandbox: page scripts can initiate their own requests or redirects. For untrusted content, use a disposable browser context plus network egress restrictions.

Main-frame navigation, DOM-content-loaded, and load lifecycle events are forwarded to the adapter EventBus. Subframe navigations are ignored by the top-level navigation topic.

The adapter does not yet expose detailed network/request event streams, and it does not inspect canvas/WebGL rendering. Those remain follow-up work.

## Compatibility and testing

Adapters should publish supported environment versions, optional features, permission requirements, and known limitations in descriptor metadata or dedicated documentation. Each adapter needs contract tests for observation identity/provenance, denied actions, input validation, execution failures, and post-action verification.


## Built-in platform and game adapters

- Windows desktop: PywinautoDesktopAdapter uses the optional pywinauto UIA backend. It is read-only, bounds the number of windows/controls, and deliberately avoids reading common text/value control types.
- Minecraft: MCPFabricAdapter connects to the local MCP Fabric bridge using a loopback-only bearer-token HTTP client. It exposes only game.read and labels game-authored text/events as untrusted.

These are separate integrations behind the same contract. The Windows provider does not claim Linux/macOS support; the Minecraft integration does not generalize to unrelated games.
