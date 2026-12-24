> **Note:** written for the earlier Python implementation; parts are out of date. See the README for the current state.

# Security Model — Initial Requirements

This file records required boundaries; it does not claim that the complete security system has already been implemented.

## Trust boundaries

- Human users, agent sessions, rooms, plugins, adapters, environments, and external content are distinct principals or trust domains.
- Data read from websites, files, games, plugins, logs, and model outputs is untrusted input. It must never silently become platform policy or executable instructions.
- A tool's declared capability is descriptive metadata, not a permission grant.
- An agent's access to one room or project does not imply access to another room, another user's private session, or linked credentials.

## Authorization requirements

- Apply least privilege and deny by default.
- Bind permissions to an authenticated principal, a specific resource, an operation, and (where useful) a time limit.
- Separate observation permissions from state-changing permissions.
- Require explicit human approval for sensitive or destructive operations unless a narrowly scoped policy says otherwise.
- Re-check authorization at execution time; do not rely only on a previous UI or room-selection decision.

## Secret handling

- Do not expose passwords, cookies, access tokens, private keys, or session secrets to model context by default.
- Store provider credentials in a dedicated secret store or the host's secure credential facility, not in room instructions or repository files.
- Redact secrets from logs, traces, errors, and evidence payloads.

## Action safety and audit

- Validate target environment and resource identifiers before execution.
- Use timeouts, cancellation, and idempotency controls for external actions.
- Record who requested an action, which policy allowed or denied it, which adapter executed it, and what verification evidence was observed.
- Distinguish `succeeded`, `failed`, `unverified`, and `denied`; never equate command submission with success.
- Treat screenshots and accessibility / DOM data as potentially sensitive. Apply filtering and retention limits before sharing with another agent.

## Current implementation gap

The 0.1.0 Environment Core supplies data contracts and local validation only. It does not yet implement authentication, authorization, secrets management, sandboxing, audit persistence, retention controls, or a production action runner. Do not expose an adapter runtime to untrusted users until those controls exist and have been tested.
