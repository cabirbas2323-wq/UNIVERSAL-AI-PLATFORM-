# Integration Inventory

**Repository review:** 2026-12-18  
**Scope:** This file describes what is present in this repository and what remains a candidate. It is not a full audit of external forks or upstream projects.

## Runtime dependencies

The current Node.js application uses Express for HTTP routing. TypeScript and tsx provide type-checking, build, and development execution. SQLite is provided by the Node built-in node:sqlite module, so no native addon dependency is required. Node documents node:sqlite as experimental in Node.js 22 and a release candidate in the current Node.js 24 line; review this before production deployment.

## First-party adapters currently in the repository

| Adapter | Current implementation | Not implemented |
|---|---|---|
| ACP | Separate stdio child process per session; ACP v1 initialize + session/new + session/prompt; streamed session/update events; prompt cancellation, stop, timeout, unexpected-exit handling, and owner-controlled one-time permission requests | OS/container sandbox, CPU/memory quotas, persistent live-process recovery, provider smoke tests on authenticated local CLIs |
| Codex | Uses the installed `codex-acp` executable from `@agentclientprotocol/codex-acp` | Automatic install or credential provisioning |
| Claude | Uses the installed `claude-agent-acp` executable from `@agentclientprotocol/claude-agent-acp` | Automatic install or credential provisioning |
| Gemini | Uses the installed `gemini --acp` command | Automatic install or credential provisioning |
| Chromium CDP | Read-only local Chromium observer over loopback WebSocket; accessibility tree roles/states, bounded geometry, origin metadata; labels and title are opt-in | Live Chrome host smoke test, Firefox/WebKit, page actions, arbitrary JS, incremental events |
| Touchpoint native desktop | Optional read-only Python sidecar using Touchpoint 0.3.0; visible window discovery, native accessibility roles/states, window-relative geometry; labels/title opt-in; disabled by default | Live Windows UIA smoke test, app-specific accessibility validation, events, native actions, screenshots; sidecar requires Python 3.10+ and separate package install |
| Local MCP stdio | Room-scoped local subprocess client; legacy protocol initialize, tools/list pagination, tools/call, tools/list_changed; bounded messages/catalog/results; owner-only registration and exact per-session/per-tool ActionPolicy grants; action records remain unverified | Remote Streamable HTTP/OAuth, 2026-07-28 stateless discovery/subscriptions, resources/prompts/sampling/elicitation, persistent server registrations, OS sandbox and resource quotas |

The ACP transport and process lifecycle are implemented and tested against a fake ACP v1 server. An actual provider connection is only available when the corresponding CLI/bridge is installed and authenticated on the host; provider-specific smoke tests have not yet been performed. The Chromium CDP observer is covered by fake transport tests, but a real Chrome connection on the user's host has not yet been smoke-tested. It is not a Playwright Page driver. The Touchpoint adapter is covered by fake sidecar tests; a real Windows UI Automation smoke test has not yet been performed. The MCP stdio adapter is tested against a fake local subprocess on Windows and Linux; third-party MCP servers and their real credentials still require local smoke tests.

## Persistence implementation

SQLitePlatformStore and SQLiteActionPolicy persist domain state in normalized SQLite tables using transactional snapshot upserts. The current tables include workspaces, memberships, rooms, sessions, messages, permission grants, action records, audit events, and bounded template instantiation receipts. Schema version 2 adds durable template receipts; canonical v1 databases migrate transactionally, while snapshot tools can validate and preserve both versions. This bridge preserves existing domain validation but is not yet a high-write repository architecture.

## ACP dependency and licensing notes

The platform invokes installed provider commands; it does not copy their source code into this repository:

- **Codex:** `@agentclientprotocol/codex-acp`, the official ACP bridge package published under Apache-2.0.
- **Claude:** `@agentclientprotocol/claude-agent-acp`, the official ACP bridge package published under Apache-2.0.
- **Gemini:** Google's Gemini CLI with its native `--acp` mode. Install and authenticate the CLI separately.

The platform's stdio transport is protocol code written in this repository. It does not vendor or modify the provider bridge packages. Re-check package licenses and upstream versions whenever installation instructions are changed; no provider CLI is included in this repository or CI.

## Local MCP stdio client

The client and room registry are implemented in src/adapters/mcp-stdio.ts with no new npm dependency. It launches owner-registered commands with shell disabled, constrains the process working directory under UAP_WORKSPACE_ROOT, inherits only common runtime variables plus explicitly selected variable names, and drains stderr without exposing it through the API. Tool discovery is available to room members; execution requires a matching per-session/per-tool grant through the existing ActionPolicy. Tool results are recorded as unverified unless the server returns an MCP error (then failed). Registrations are currently memory-only.

The first transport supports the legacy MCP 2025-11-25 lifecycle and earlier supported revisions: initialize, notifications/initialized, tools/list, tools/call, and notifications/tools/list_changed. It does not yet support remote Streamable HTTP, OAuth, or the opt-in 2026-07-28 stateless discovery/subscription flow. See [MCP_SETUP.md](MCP_SETUP.md). No source from the GitHub MCP, Godot MCP, Colab MCP, Playwright MCP, or Chrome DevTools MCP forks was copied into the client; those servers can be considered as separately installed stdio executables once their specific runtime prerequisites are met.

## Local Chromium observer

The CDP adapter is implemented in src/adapters/chromium-cdp.ts and has no new npm dependency. It uses the Node runtime's WebSocket API and a fixed read-only command set. The endpoint must be loopback-only; the target WebSocket must also resolve to loopback and the same port. Setup and privacy boundaries are documented in [BROWSER_OBSERVATION_SETUP.md](BROWSER_OBSERVATION_SETUP.md). The platform did not copy source from Chrome DevTools MCP or Playwright MCP.

## Touchpoint native desktop sidecar

The optional adapter is implemented in src/adapters/touchpoint-desktop.ts and invokes the project-owned scripts/touchpoint_observer.py helper. It is disabled unless UAP_TOUCHPOINT_ENABLED=true. Install the pinned external package touchpoint-py==0.3.0 separately. The sidecar calls only Touchpoint's read-only window and element discovery functions, disables CDP auto-discovery and input fallback, and returns a strict allowlist. The platform does not vendor Touchpoint source and does not expose its action/screenshot APIs. Setup and privacy details: [DESKTOP_TOUCHPOINT_SETUP.md](DESKTOP_TOUCHPOINT_SETUP.md).

## Candidate upstream projects

The following remain evaluation candidates unless a row above says otherwise. They are not required runtime dependencies:

- Microsoft Playwright MCP: possible source of browser observation/automation patterns.
- Chrome DevTools MCP: possible optional Chrome diagnostics adapter.
- AgentTeams: possible reference for collaboration and room patterns. Its Manager must not become the platform's mandatory planner.
- Open-source Codex / ACP bridge projects: possible provider-specific connection paths.
- [Touchpoint](https://github.com/Touchpoint-Labs/Touchpoint) (MIT root license inspected) is now used as an optional, separately installed read-only desktop sidecar; its upstream status is Alpha and live Windows UIA validation remains pending.
- [OpenAdapt](https://github.com/cabirbas2323-wq/OpenAdapt) is a design reference for verified writes and audit receipts (MIT root license inspected), not yet a runtime dependency.
- [Bernstein](https://github.com/cabirbas2323-wq/bernstein) is a policy-as-code reference (Apache-2.0 root license inspected); review its beta maturity before adoption.
- [Colab MCP](https://github.com/cabirbas2323-wq/colab-mcp) and [Google Colab CLI](https://github.com/cabirbas2323-wq/google-colab-cli) are optional remote notebook/compute adapters (Apache-2.0 root licenses inspected); the CLI currently documents Linux/macOS support only.
- [Awesome GameDev Agent Skills](https://github.com/cabirbas2323-wq/awesome-gamedev-agent-skills) is a possible opt-in skills pack for game-specific room templates (Apache-2.0 root license inspected).
- [GitHub MCP Server](https://github.com/cabirbas2323-wq/github-mcp-server) (MIT), [Godot MCP](https://github.com/cabirbas2323-wq/godot-mcp) (MIT), [Godot MCP Native](https://github.com/cabirbas2323-wq/Godot-MCP-Native) (MIT), and [Colab MCP](https://github.com/cabirbas2323-wq/colab-mcp) (Apache-2.0) are candidates for a future generic MCP client/registry; they are not currently connected by this server.
- [Agent-Reach](https://github.com/cabirbas2323-wq/Agent-Reach) (MIT) is an optional research connector candidate, subject to source terms, rate limits, authentication, and privacy review.
- [awesome-codex-subagents](https://github.com/cabirbas2323-wq/awesome-codex-subagents) (MIT) may provide opt-in room skill packs; review individual skill provenance and prompt-injection risks before importing.
- [codex-multi-agent](https://github.com/cabirbas2323-wq/codex-multi-agent) and [Multi-agent-AI](https://github.com/cabirbas2323-wq/Multi-agent-AI) have no root LICENSE file in the inspected branch. Treat them as non-redistributable until an explicit license and source ownership are established.
- The upstream fork/license triage and exclusions are recorded in [THIRD_PARTY_REUSE_REVIEW.md](THIRD_PARTY_REUSE_REVIEW.md).

Before adopting any candidate, review its exact upstream commit, license and notices, dependency tree, maintenance, security advisories, extension points, and test coverage. Prefer a thin adapter over copying or forking an entire application. Preserve attribution and license obligations.

## Integration rules

1. The platform core remains provider- and environment-neutral.
2. Tool discovery does not grant permission to run a tool.
3. Provider credentials stay outside room instructions, source control, and model context by default.
4. Agent sessions remain independent unless the user explicitly enables a scoped handoff or message channel.
5. External content and tool output are untrusted data, not platform policy.
6. Never claim a connection works until a protocol-level test exercises the actual provider or adapter.
