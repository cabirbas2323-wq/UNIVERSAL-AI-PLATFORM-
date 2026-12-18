# Security Model and Current Limitations

This document separates implemented guardrails from requirements that are not yet implemented. It does not certify the application as production-safe.

## Trust boundaries

- Humans, AI sessions, rooms, plugins, adapters, environments, and external content are distinct trust domains.
- Website/file/tool/model output is untrusted input. It must not silently become platform policy or executable instructions.
- A capability declaration is metadata, not permission to invoke the capability.
- Access to one room does not imply access to another user's private session, credentials, or other workspaces.

## Current runtime guardrails

- Workspace and room membership checks exist in the in-memory domain store.
- Agent session history is private to its owner.
- Inter-agent messages require both sessions to opt in and to share a room.
- Action grants are room-scoped and deny by default; successful action outcomes require evidence in the domain model.
- JSON request bodies are limited to 256 KiB. Malformed JSON returns 400; oversized JSON returns 413.
- Adapter health mutation requires the same identity gate as other state-changing platform routes.
- Insecure demo identity is disabled unless UAP_ENABLE_INSECURE_DEV_AUTH=true is explicitly set. It may only bind to loopback.
- Production startup is blocked because the repository does not yet implement real authentication or durable storage.

## Development identity warning

When the explicit development flag is enabled, the server accepts caller-supplied x-actor-user-id, body, or query identity. This is deliberately insecure and intended only for a local demo on the developer's own machine. It is not authentication, must not be used on a LAN or public host, and must not be placed behind a network-facing reverse proxy.

The default bind address is 127.0.0.1. If the development flag is enabled with a non-loopback HOST, startup fails. The HTTP API returns 401 for identity-dependent routes when the flag is not enabled.

## Not implemented

- Production authentication, identity federation, and secure session/token validation.
- Durable database storage, migrations, backup, or recovery.
- OS/container sandboxing for provider processes and filesystem/network isolation.
- A secret manager or secure provider credential store.
- Production rate limiting, quotas, audit retention, and abuse monitoring.
- A production action runner with execution-time policy checks, deadlines, cancellation, and fresh-state verification.
- Formal threat modeling and a security review.

Do not expose this demo server or provider runtime to untrusted users or networks until the missing controls are implemented and tested.
