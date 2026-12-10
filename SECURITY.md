# Security policy

Universal AI Platform can eventually connect agents to applications that contain private data or can perform consequential actions. Security is part of the runtime contract, not an optional feature.

## Current safeguards

- Capabilities are explicit and adapters must declare them.
- Permission policy is deny-by-default.
- Write and destructive capabilities require an explicit approval signal.
- An action is marked verified only after the adapter returns verification evidence.
- Observation provenance is retained so inferences are not presented as native facts.

These controls are an early foundation. They are not a complete sandbox or a substitute for operating-system, application, or server-side authorization.

## Required before production use

- Isolate tenants, workspaces, adapters, and their files.
- Store credentials in a secrets manager; never pass raw secrets through prompts or event logs.
- Run untrusted plugins in a restricted process/container with resource limits.
- Authenticate local and remote adapter transports.
- Enforce authorization at the adapter boundary as well as in the runtime.
- Add audit logs for approvals, actions, evidence, and policy decisions.
- Treat page content, documents, game chat, and tool output as untrusted input (prompt-injection boundary).
- Keep multiplayer game access within server rules, anti-cheat policies, and the user's legitimate permissions.
- Do not expose arbitrary shell, filesystem, browser-profile, or network access as a default capability.

## Reporting

Do not publish an exploitable vulnerability in a public issue. Contact the repository maintainer privately through GitHub's security reporting feature when it is enabled for this repository.
