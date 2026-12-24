# Security Model and Current Limitations

This document separates implemented guardrails from requirements that are not yet implemented. It does not certify the application as production-safe.

## Trust boundaries

- Humans, AI sessions, rooms, plugins, adapters, environments, and external content are distinct trust domains.
- Website/file/tool/model output is untrusted input. It must not silently become platform policy or executable instructions.
- A capability declaration is metadata, not permission to invoke the capability.
- Access to one room does not imply access to another user's private session, credentials, or other workspaces.

## Current runtime guardrails

- Workspace and room membership checks exist in the domain store.
- Agent session history is private to its owner.
- Inter-agent messages require both sessions to opt in and to share a room.
- Action grants are room-scoped and deny by default; successful action outcomes require evidence in the domain model.
- SQLite uses a versioned schema, foreign keys, role/status checks, a busy timeout, and transaction-wrapped persistence.
- Workspace, room, session, message, task, artifact, permission, action, audit, and MCP server configuration state is stored in SQLite by default in normal development mode.
- Sessions that were connecting, ready, or busy when the process stopped are marked failed on restart; messaging consent is disabled.
- JSON request bodies are limited to 256 KiB. Malformed JSON returns 400; oversized JSON returns 413.
- Responses include a same-origin Content Security Policy, clickjacking and MIME-sniffing protections, a no-referrer policy, and no-store caching for API responses.
- Adapter health mutation requires the same identity gate as other state-changing platform routes.
- User-triggered adapter health checks use bounded, read-only target listing and return status only; they do not return page content or desktop accessibility trees.
- Insecure demo identity is disabled unless UAP_ENABLE_INSECURE_DEV_AUTH=true is explicitly set. It may only bind to loopback.
- ACP providers run as separate child processes with a provider-specific environment allowlist and a working directory confined to UAP_WORKSPACE_ROOT.
- ACP permission requests are shown to the owning user and only one-time options can be selected. Requests expire to cancelled; "always allow" options are not accepted by the platform.
- ACP stdout is parsed as newline-delimited JSON with a 1 MB line/buffer limit; stderr is drained but not retained or exposed in API errors.
- MCP local servers may be registered, started, stopped, or removed only by the room owner. They are launched with shell disabled, under a working directory constrained to UAP_WORKSPACE_ROOT, and inherit only common runtime variables plus explicitly selected environment-variable names; values are never returned through the API.
- MCP tool discovery is separate from invocation. Tool calls require a matching per-session/per-tool ActionPolicy grant; permission expiry, deny rules, revocation, action records, and audit events use the existing room-scoped security layer. A successful response is unverified until independent evidence confirms state. On timeout or a lost response after invocation, the client sends best-effort notifications/cancelled and preserves the action as unverified because the server may already have performed the operation.
- MCP stdout is parsed as bounded newline-delimited JSON-RPC (1 MB per line); tool catalogs are bounded to 200 tools / 512 KB, schemas to 32 KB, arguments to 64 KB, and results to 128 KB. Stderr is drained without being exposed.
- MCP tool results are not marked verified. A non-error protocol result is recorded as unverified until a future evidence-backed verifier confirms the resulting environment state.
- MCP server configurations persist in SQLite, but their processes are not started automatically after restart; room owners explicitly start them. The first client supports local stdio and the legacy 2025-era lifecycle only; remote Streamable HTTP, OAuth, and the modern 2026-07-28 stateless protocol are not implemented. The platform caps configurations at 12 per room and 64 total. POSIX child processes use a dedicated process group for shutdown; Windows uses taskkill /T.
- Repeated stop/cancel paths are idempotent, wait for the child-process close event, and avoid releasing an ACP working directory while its process stdio remains open.
- The optional Touchpoint native desktop observer is disabled by default and exposes only a bounded read-only accessibility allowlist. It does not expose clicks, typing, keyboard/mouse input, screenshots, text-field values, descriptions, or arbitrary backend metadata.
- The Touchpoint sidecar runs under the same OS account and can read accessibility information from applications in that desktop session. Enabling it is a deliberate local trust decision, not a sandbox; keep it disabled on shared/untrusted hosts.
- Provider credentials may still be read by their own CLI from the operating-system user's configured credential files.
- Production startup is blocked because real authentication and secure identity/session validation are not implemented.

## Development identity warning

When the explicit development flag is enabled, the server accepts caller-supplied x-actor-user-id, body, or query identity. This is deliberately insecure and intended only for a local demo on the developer's own machine. It is not authentication, must not be used on a LAN or public host, and must not be placed behind a network-facing reverse proxy.

The default bind address is 127.0.0.1. If the development flag is enabled with a non-loopback HOST, startup fails. The HTTP API returns 401 for identity-dependent routes when the flag is not enabled.

## ACP process limitation

ACP child processes run with the same operating-system account as the platform server. The workspace-root check constrains the working directory; it does not prevent a provider from accessing other files or OS resources with the server account's privileges. The process environment is filtered to common runtime variables and credentials for the selected provider, but credentials stored in that provider's normal home-directory files remain available to the provider CLI.

The client cancels permission requests by default and allows only explicit one-time decisions from the owning user. ACP agents are allowed to request permission, but the protocol does not guarantee that every provider tool operation will make such a request. Provider-specific sandbox and approval settings must also be configured and tested. Do not interpret ACP approval handling as a complete security sandbox.

## Local MCP process limitation

A registered MCP server is executable code selected by the room owner. It runs with the same OS account and file/network permissions as the platform process. The working-directory check and explicit environment-variable passthrough reduce accidental exposure but do not sandbox the server, restrict its network access, or impose CPU/memory quotas. Do not register untrusted server executables. On Windows the no-shell launcher rejects .cmd/.bat wrappers; use a native executable with explicit arguments.

The platform denies tool execution unless the agent session has a matching room-scoped grant for the exact MCP server and tool. The generic permission layer supports allow/deny, expiry, revocation, and audit. A tool result is unverified by default because a server's response is not independent evidence that a side effect occurred.

## SQLite implementation caution

The first SQLite adapter performs transaction-backed snapshot upserts to preserve the current domain validation logic. It is a migration bridge, not optimized for high-volume writes or multi-process access patterns. Replace it with focused repository operations before scale testing.

It uses Node's built-in node:sqlite API. Node documents this API as experimental in Node.js 22 and a release candidate in the current Node.js 24 line. This stability status is another reason the current deployment is development-only.

The database contains project messages and audit detail. Protect the local data directory with operating-system account permissions and include it in an encrypted backup policy before using real user data. No application-level encryption at rest or secret manager exists yet.

## Not implemented

- Production authentication, identity federation, and secure session/token validation.
- OS/container sandboxing for provider and MCP processes, filesystem/network isolation, and CPU/memory quotas.
- A secret manager or secure provider credential store.
- Production rate limiting, quotas, audit retention, and abuse monitoring.
- A production action runner with execution-time policy checks, deadlines, cancellation, and fresh-state verification.
- Formal threat modeling and a security review.

Do not expose this demo server or provider runtime to untrusted users or networks until the missing controls are implemented and tested.
