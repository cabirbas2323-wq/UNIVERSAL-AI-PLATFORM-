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
- SQLite uses a versioned schema, foreign keys, role/status checks, a busy timeout, and transaction-wrapped persistence. An unversioned, incompatible or incomplete existing schema is rejected rather than silently stamped or recreated. New schema creation is transactional. Preserve incompatible database files for an explicit migration.
- Workspace, room, session, message, permission, action, and audit state is stored in the SQLite database by default in normal development mode.
- Sessions that were connecting, ready, or busy when the process stopped are marked failed on restart; messaging consent is disabled. Persisted running actions are recovered as unverified with runtime_restart_outcome_unknown, retaining their key and recording a system recovery audit event in the same SQLite transaction. Recovery neither proves nor reverses side effects.
- JSON request bodies are limited to 256 KiB. Malformed JSON returns 400; oversized JSON returns 413.
- Host-local adapter health inspection/mutation, browser target discovery and observation (including the legacy alias), and desktop target discovery/observation require an explicit identity with OWNER role in the seeded default workspace. Owning a separate workspace or a lower role is not sufficient.
- Insecure demo identity is disabled unless UAP_ENABLE_INSECURE_DEV_AUTH=true is explicitly set. All development runtime modes bind only to loopback; the HTTP middleware rejects non-local Host names, mismatched listener ports, and cross-origin browser requests. Responses are marked no-store.
- ACP admission reserves a process slot before asynchronous startup and releases it only after child close (or a startup failure before spawn). Defaults are 12 total and 6 per room, configurable up to 50 total with a per-room limit no larger than the total. These are resource guards, not a tested throughput or OS CPU/memory limit.
- ACP providers run as separate child processes with a provider-specific environment allowlist and a working directory confined to UAP_WORKSPACE_ROOT.
- ACP permission requests are shown to the owning user and only one-time options can be selected. Requests expire to cancelled; "always allow" options are not accepted by the platform.
- ACP stdout is parsed as newline-delimited JSON with a 1 MB line/buffer limit; stderr is drained but not retained or exposed in API errors.
- MCP local servers may be registered or removed only by the room owner. They are launched with shell disabled, under a working directory constrained to UAP_WORKSPACE_ROOT, and inherit only common runtime variables plus explicitly selected environment-variable names; values are never returned through the API.
- MCP tool discovery is separate from invocation. Tool calls require a matching per-session/per-tool ActionPolicy grant; permission expiry, deny rules, revocation, action records, and audit events use the existing room-scoped security layer. A successful response is unverified until independent evidence confirms state. On timeout or a lost response after invocation, the client sends best-effort notifications/cancelled and preserves the action as unverified because the server may already have performed the operation.
- MCP stdout is parsed as bounded newline-delimited JSON-RPC (1 MB per line); tool catalogs are bounded to 200 tools / 512 KB, schemas to 32 KB, arguments to 64 KB, and results to 128 KB. Stderr is drained without being exposed.
- MCP dispatch reserves a room-scoped idempotency key before tool invocation. After asynchronous catalog work, the runtime rechecks the current server, session, actor role, and grant synchronously before writing the tool request. Revocation before dispatch cancels the reserved action; revocation after dispatch cannot undo an external side effect. Only the request creating the reservation can dispatch; duplicates return 409 without a second call. The generic HTTP action begin/finish routes cannot create or finalize MCP tool records. Optional keys are generated server-side when absent; retrying clients must retain their original explicit key to prevent repeated dispatch.
- MCP tool results are not marked verified. A non-error protocol result is recorded as unverified until a future evidence-backed verifier confirms the resulting environment state.
- MCP server registrations are currently memory-only and must be recreated after platform restart. The first client supports local stdio and the legacy 2025-era lifecycle only; remote Streamable HTTP, OAuth, and the modern 2026-07-28 stateless protocol are not implemented. The platform caps registrations at 12 per room and 64 total. POSIX child processes use a dedicated process group for shutdown; Windows uses taskkill /T.
- Repeated stop/cancel paths are idempotent and wait for the child-process close event. A locally managed ACP session cannot be marked ready/busy/failed by the generic status API: a stopped request routes through actual process shutdown. Session owners and room owners may stop it; room owners still cannot read private events or approve provider permissions. While stopping, new prompts, messaging opt-ins, ACP permissions and MCP dispatch are blocked. A stop during directory resolution prevents later spawn.
- SIGINT/SIGTERM begins draining immediately: new HTTP requests and provider/server launches are rejected, ACP/MCP processes are stopped before database closure, and an invoked MCP call with no confirmed response stays unverified. The POSIX integration test verifies this outcome; Windows shutdown needs independent host validation.
- The optional Touchpoint native desktop observer is disabled by default and exposes only a bounded read-only accessibility allowlist. It does not expose clicks, typing, keyboard/mouse input, screenshots, text-field values, descriptions, or arbitrary backend metadata.
- The Touchpoint sidecar runs under the same OS account and can read accessibility information from applications in that desktop session. Enabling it is a deliberate local trust decision, not a sandbox; keep it disabled on shared/untrusted hosts.
- Provider credentials may still be read by their own CLI from the operating-system user's configured credential files.
- Production startup is blocked because real authentication and secure identity/session validation are not implemented.

## Development identity warning

When the explicit development flag is enabled, the server accepts caller-supplied identity only in the x-actor-user-id header. Body and query identities are not accepted, and there is no implicit default actor (including in tests). This development identity is deliberately insecure and intended only for a local demo on the developer's own machine. It is not authentication, must not be used on a LAN or public host, and must not be placed behind a network-facing reverse proxy. The owner-role checks enforce the simulated authorization model, not real authentication: any trusted local process can still supply another user ID. Never run untrusted clients against this development mode.

The default bind address is 127.0.0.1 (HOST=localhost is mapped directly to this address; HOST=::1 selects IPv6 loopback). Any non-loopback HOST fails startup even with the identity flag off. HTTP Host must be a supported loopback literal or localhost, with the actual listener port (port 80 may be omitted), and any Origin must match the exact HTTP origin. Requests without Origin, such as CLI requests, remain supported. This mitigates cross-site and DNS-rebinding requests, but does not authenticate local clients or make reverse proxies safe. The HTTP API returns 401 for identity-dependent routes when the flag is not enabled.

## ACP process limitation

ACP child processes run with the same operating-system account as the platform server. The workspace-root check constrains the working directory; it does not prevent a provider from accessing other files or OS resources with the server account's privileges. The process environment is filtered to common runtime variables and credentials for the selected provider, but credentials stored in that provider's normal home-directory files remain available to the provider CLI.

The client cancels permission requests by default and allows only explicit one-time decisions from the owning user. ACP agents are allowed to request permission, but the protocol does not guarantee that every provider tool operation will make such a request. Provider-specific sandbox and approval settings must also be configured and tested. Do not interpret ACP approval handling as a complete security sandbox.

## Local MCP process limitation

A registered MCP server is executable code selected by the room owner. It runs with the same OS account and file/network permissions as the platform process. The working-directory check and explicit environment-variable passthrough reduce accidental exposure but do not sandbox the server, restrict its network access, or impose CPU/memory quotas. Do not register untrusted server executables. On Windows the no-shell launcher rejects .cmd/.bat wrappers; use a native executable with explicit arguments.

The platform denies tool execution unless the agent session has a matching room-scoped grant for the exact MCP server and tool. The generic permission layer supports allow/deny, expiry, revocation, and audit. A tool result is unverified by default because a server's response is not independent evidence that a side effect occurred.

## SQLite implementation caution

The first SQLite adapter performs transaction-backed snapshot upserts to preserve the current domain validation logic. It is a migration bridge, not optimized for high-volume writes or multi-process access patterns. Run only one platform runtime per database; concurrent processes have independent in-memory snapshots and are not supported. Replace it with focused repository operations before scale testing.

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

## 26 Dec 17.30 local prototype security update

- Local Bearer identity is opt-in and loopback-only: random 256-bit fingerprinted token per configured actor, no development-header fallback in token mode; the dashboard keeps tokens only in page memory. This is not a production credential issuer, OS isolation mechanism, account login, TLS or authorization across untrusted peers. A local room owner with provider/MCP registration authority can still launch code under the server OS account. **Do not share a server between untrusted local users**.
- Non-owner MCP summaries omit launch commands, arguments, working directories, environment keys and opaque server info. Authorized tool catalog metadata is not a guarantee that third-party tools are trustworthy. Catalog-based room recommendations emit conservative unverified capability hints and never execute or grant tools.
- Structural context observations are owner-only, explicit, bounded and redacted. The host-only action verifier tests fresh before/after evidence and existing policy gates with injected fixtures; a generic HTTP client cannot report runtime-managed structural/MCP outcomes. No native execution driver is exposed.
- SQLite snapshot/restore creates verified **new files** only. Backups can contain plaintext user messages/audit; use restrictive local permissions and encryption, avoid sharing them, do not treat a snapshot as a production backup/recovery guarantee.
- P2P v1 is a possession-based pre-shared secret prototype (not authenticated platform identity, not forward secrecy); private invitation should be shared only with intended peer, not through signaling. JS key/clipboard memory clearing is best effort. WebRTC discovery exposes network metadata and ICE connectivity is not OS/network isolation.
- Cloudflare reference is a signaling-only pilot (default 8, max 16 temporary two-peer mailboxes; unrelated to local mock ACP 50 capacity). SQLite-backed Durable Object stores only short-lived SDP/ICE and capability hashes; transactional roles, one-time join and logical expiry are fixture-tested, not cloud-verified. Storage snapshots/PITR and infrastructure logs may retain network metadata; TTL isn't forensic deletion. No result/chat/tool/AI credential routes. Rate limits include a bounded reserved close lane, still require edge rate control, WAF, secure scoped owner provisioning and independent review before a real deployment.
- Real browser/network/Windows/provided-account validation and formal threat-model/review remain open. No remote deployment or paid services were created by this local development delivery.

### Room role downgrade and bounded local message history
Changing an existing room member to `viewer` atomically withdraws its sessions' messaging consent; a later editor role does not restore consent. The local HTTP role-change route then stops affected sessions in that room, including live managed ACP subprocesses, and reports 503 if cleanup is not confirmed. Other owners/rooms are not stopped. A new role check blocks new prompts, positive generic lifecycle transitions, messaging, and permission approval; outstanding approval is cancelled if authorization is gone. Previously shared private message history remains visible to its session owner. The direct store SDK withdraws consent but a host using it without the HTTP manager must explicitly stop the runtime processes; a role change is not OS sandboxing and cannot reverse effects already performed. Workspace and room roles are distinct; this behavior is specifically room-level demotion.

`GET /api/sessions/:sessionId/messages` is owner-only, latest 100 messages maximum. Optional `limit=1..100` and `before=<nextBefore>` page older entries exclusively in the same owner/session. `nextBefore: null` means no older entries. The query does not request a snapshot and new concurrent messages can move the latest page. No cross-room messages, server-hosted peer data or automatic agent prompts are created. Local SQLite still retains local history and the current SDK reads the full local collection to form a page; scalable storage retention/query indexing remain future work.

### Local ACP/MCP stdio protocol failure containment
Shared JSON-RPC envelope validation rejects null, arrays, wrong versions, invalid IDs, ambiguous result/error/method fields, and malformed error values before dispatch or coercion. ACP stdout limits count UTF-8 bytes. Invalid envelopes fail pending calls and retire the offending local process; later buffered notifications are discarded while closing. Provider error text and data are not returned in generic RPC faults. Fixture tests verify that an independent sibling process still responds after malformed output. This is protocol containment, not protection against arbitrary local code running as the same OS user.
