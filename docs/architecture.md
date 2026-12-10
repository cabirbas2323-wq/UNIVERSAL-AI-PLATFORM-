# Runtime architecture

## Boundary

The runtime is the shared control and evidence boundary between AI agents and digital environments. It does not attempt to replace every environment's native API. An adapter translates native APIs into the common contract.

## Observation channels

- **Structured state:** data returned by a supported native API, DOM, accessibility tree, editor object model, game/mod API, or other structured interface.
- **Event:** a discrete environment change such as navigation, entity spawn, object edit, or state transition.
- **Visual:** a screenshot or visual detector output describing what is rendered.
- **Inference:** a derived interpretation produced by a model or heuristic.

The channel is explicit in every Observation. A future evidence resolver may rank sources for a particular question, but the runtime must retain the original evidence and never silently relabel an inference as structured state.

A native API can describe objects that are not currently visible to the user. Visibility, occlusion, camera state, and permissions must therefore be represented separately from existence in the world model.

## Action lifecycle

1. A read operation requires the adapter's declared read capability to be allowlisted.
2. Receive an ActionRequest with a required capability.
3. Confirm the adapter declares that capability.
4. Evaluate the deny-by-default policy.
5. Require an approval signal for write/destructive capabilities.
6. Ask the adapter to execute the action.
7. Before post-action verification, also require the adapter's read capability. If it is not allowed, report EXECUTED_UNVERIFIED and do not inspect state.
8. Ask the adapter to verify the resulting state.
9. Return VERIFIED only when verification evidence says the result is present. An executed action without successful verification is EXECUTED_UNVERIFIED.

The approval flag in this prototype is an integration seam, not a complete human-approval workflow. Production deployments need authenticated identities, approval records, tenant scoping, and audit trails.

## Adapter isolation

Each environment is registered by a unique environment ID. The adapter is responsible for communicating with its underlying environment and must enforce its own access boundary. The runtime policy is an additional guard, not a replacement for application/server authorization.

## Planned layers

- **Environment adapters:** browser, Windows desktop UIA, Minecraft through MCP Fabric, other games, creative tools, developer tools, and service APIs.
- **Evidence/event layer:** normalization, timestamps, provenance, change streams, and persistence.
- **Context layer:** entity relationships, state snapshots, temporal context, and visibility.
- **Action layer:** planning hand-off, capability checks, confirmations, execution, and verification.
- **Agent layer:** provider sessions, routing, teams, rooms, budgets, and task orchestration.
- **Adapter SDK:** bounded manifest loading, protocol/platform checks, capability matching, observation conformance checks, and validate-before-register lifecycle.
- **Plugin layer:** explicit allowlisted loading, compatibility, process isolation, permissions, signing, and lifecycle.

Agent orchestration is deliberately outside the first runtime milestone. It can later integrate the maintainer's existing multi-agent repositories without coupling the environment contract to a single model provider.
