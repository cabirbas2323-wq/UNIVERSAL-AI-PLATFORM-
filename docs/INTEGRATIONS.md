# Integration Inventory

**Repository review:** 2026-12-18  
**Scope:** This file describes what is present in this repository and what remains a candidate. It is not a full audit of external forks or upstream projects.

## Runtime dependencies

The current Node.js application uses Express for HTTP routing. TypeScript and tsx provide type-checking, build, and development execution. No third-party autonomous agent framework is a required runtime dependency.

## First-party adapters currently in the repository

| Adapter | Current implementation | Not implemented |
|---|---|---|
| ACP | Provider command profiles for Gemini, Codex, and Claude; in-memory session lifecycle wrapper | Actual subprocess launch, ACP initialization/streaming, cancellation, crash recovery, OS isolation, provider smoke tests |
| Playwright | Read-only adapter descriptor and capability metadata | Live Playwright Page observation, browser lifecycle management, real Chromium integration tests, browser actions |

The presence of a provider command profile or adapter descriptor must not be interpreted as a working external connection.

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
