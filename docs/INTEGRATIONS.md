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
| Playwright | Read-only adapter descriptor and capability metadata | Live Playwright Page observation, browser lifecycle management, real Chromium integration tests, browser actions |

The presence of a provider command profile or adapter descriptor must not be interpreted as a working external connection.

## Persistence implementation

SQLitePlatformStore and SQLiteActionPolicy persist domain state in normalized SQLite tables using transactional snapshot upserts. The current tables include workspaces, memberships, rooms, sessions, messages, permission grants, action records, and audit events. Versioned migration infrastructure starts at schema version 1. This bridge preserves existing domain validation but is not yet a high-write repository architecture.

## Candidate upstream projects

The following are evaluation candidates only. They are not copied into this repository, not required at runtime, and not yet approved dependencies:

- Microsoft Playwright MCP: possible source of browser observation/automation patterns.
- Chrome DevTools MCP: possible optional Chrome diagnostics adapter.
- AgentTeams: possible reference for collaboration and room patterns. Its Manager must not become the platform's mandatory planner.
- Open-source Codex / ACP bridge projects: possible provider-specific connection paths.
- Desktop accessibility and computer-use projects: possible sources for Windows UI Automation and later OS adapters.

Before adopting any candidate, review its exact upstream commit, license and notices, dependency tree, maintenance, security advisories, extension points, and test coverage. Prefer a thin adapter over copying or forking an entire application. Preserve attribution and license obligations.

## Integration rules

1. The platform core remains provider- and environment-neutral.
2. Tool discovery does not grant permission to run a tool.
3. Provider credentials stay outside room instructions, source control, and model context by default.
4. Agent sessions remain independent unless the user explicitly enables a scoped handoff or message channel.
5. External content and tool output are untrusted data, not platform policy.
6. Never claim a connection works until a protocol-level test exercises the actual provider or adapter.
