# Open-Source Integration Review

**Review date:** 2026-12-11  
**Scope:** Initial fit review using the connected GitHub fork metadata and repository READMEs. This is not a full code, dependency, security, or legal audit. GitHub's reported SPDX license identifier is a starting point; inspect the upstream license file and notices before copying code.

## Candidates found in the account's GitHub repositories

| Candidate | Upstream / reported license | Relevant capability | Initial decision |
|---|---|---|---|
| [AgentTeams](https://github.com/agentscope-ai/AgentTeams) | `agentscope-ai/AgentTeams` · Apache-2.0 | Collaborative agent runtime organized around rooms, a Manager/Workers model, Matrix, and human visibility/intervention. | Study its room isolation, audit, and collaboration patterns. Do not make its Manager the platform's mandatory planner; users' connected AIs remain responsible for planning. |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) | `microsoft/playwright-mcp` · Apache-2.0 | Browser automation with structured accessibility information rather than screenshot-only interaction. | Strong first candidate for an optional browser adapter. Keep it outside `environment-core`; test whether MCP or the Playwright CLI/skills interface fits each connected AI's context and token budget better. |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) | `ChromeDevTools/chrome-devtools-mcp` · Apache-2.0 | Chrome inspection, debugging, network/console information, traces, and automation. | Useful optional diagnostics adapter, not the universal browser abstraction. Its README warns that browser content is exposed to MCP clients and documents official Chrome support; enforce strict profile, data, and permission boundaries. |
| [Browser Use](https://github.com/browser-use/browser-use) | `browser-use/browser-use` · MIT | Python browser automation library and a separate hosted agent product. | Evaluate selected lower-level browser capabilities only. Avoid adopting its agent runtime as the platform's own planner or making a hosted service mandatory. |
| [Codex](https://github.com/openai/codex) | `openai/codex` · Apache-2.0 | Open-source coding-agent runtime; potentially relevant to independent Codex sessions. | Keep as a provider-specific integration candidate. The available repository search did not verify the current App Server contract, so no protocol assumptions or dependency are added yet. |

## Integration rules

1. **Keep the core vendor-neutral.** `environment-core` must not depend on Playwright, Chrome DevTools, Matrix, Codex, a specific MCP SDK, or a provider API.
2. **Integrate through adapters.** External projects should implement or sit behind stable platform contracts. A fork is justified only when an adapter or upstream extension point cannot meet a documented requirement.
3. **Do not duplicate planning.** Agent frameworks may be optional runtimes, but the platform itself does not become a competing autonomous planner.
4. **Treat tools as untrusted and permissionless until approved.** Discovering a tool or connecting an MCP server must not automatically authorize its capabilities in every room.
5. **Protect browser and desktop data.** Browser profiles, cookies, personal tabs, credentials, and page content must remain scoped to the authorized user/session. Never forward all observed page data to every agent by default.
6. **Recheck upstream health before adoption.** Before each integration, inspect the exact fork/source commit, maintenance activity, dependency tree, security advisories, license notices, compatibility, and tests.

## Implemented first browser adapter

A first-party, read-only adapter now lives at packages/adapters/playwright. It accepts an already-authorized Playwright asynchronous Page and emits the shared observation contract. It is deliberately separate from the core package and does not install a browser, create a profile, or select a user's tabs.

The adapter's defaults avoid page-title and arbitrary visible-text capture. It does not collect form values, passwords, cookies, storage, or full URLs. Viewport rectangles are expressed in CSS pixels and are not converted to physical screen coordinates without window geometry.

This is a narrow first implementation, not a full replacement for Playwright MCP. It does not capture screenshots, expose a full accessibility tree, or execute browser actions. A real Chromium integration test now runs in CI on Python 3.11 and 3.12 against a local HTML fixture; separate fake-page unit tests cover adapter edge cases.

## Incremental browser event stream\n\nThe optional Playwright package now includes PlaywrightDOMEventMonitor. It watches the current document with MutationObserver, records structural node and state changes, and adds selected page lifecycle events such as viewport resize, scroll, and visibility. Consumers drain bounded batches with collect_events(); overflow and document replacement are explicit event types. The monitor can be attached to PlaywrightBrowserAdapter so drained events appear on EnvironmentObservation.\n\nThe event contract is versioned and sequence-numbered. The implementation intentionally omits DOM text contents, attribute values, form values, and navigation URLs. When a full navigation destroys the page JavaScript context, the next poll reattaches the monitor and reports the document boundary; mutations before that poll cannot be recovered.\n\n## Common agent protocol integration

A local ACP process adapter lives at packages/adapters/acp and uses the maintained Agent Client Protocol Python SDK. This avoids three unrelated client implementations and keeps the platform from becoming a planner.

| Provider | Current connection path | Notes |
|---|---|---|
| Gemini CLI | gemini --acp | Native ACP mode; the CLI and account authentication must be configured by the host user. |
| Codex CLI | codex-acp | Upstream ACP bridge around Codex App Server. |
| Claude Code | claude-agent-acp | Upstream ACP bridge using the official Claude Agent SDK. |

The adapter launches the configured command without a shell, performs ACP initialization, creates one ACP session per process, streams ACP updates, sends prompts, and supports cancellation. It advertises no client file-system or terminal capabilities and supplies no MCP servers by default. Permission requests are cancelled by default; a host callback can approve a single allow_once action, but cannot persist an allow_always grant.

The adapter is tested with a local fake ACP subprocess in CI. ACPPlatformSessionManager also coordinates its process start/prompt/stop with persistent SQLite session status, and marks launch failures as FAILED. CI does not contain provider CLIs or user credentials, so real account authentication and provider smoke tests have not been claimed. Provider executables are never installed automatically.

Security boundary: an ACP subprocess is not an OS sandbox. Its configured working directory is not a filesystem boundary. Until container/OS isolation, authentication, audit persistence, quotas, and an approval UI are implemented, this runtime must remain a trusted local development feature and must not be exposed to untrusted remote users.

This integration reuses maintained upstream bridges rather than forking their internals. The AgentTeams fork remains an optional source of collaboration patterns, not a mandatory orchestration runtime: its Manager must not replace the user's chosen AI as planner.
## What is not integrated yet

The first-party Playwright adapter is optional and accepts a caller-owned Page object. The ACP Python SDK is used only by the optional ACP process adapter; provider bridges remain separate executables. The next environment milestone is desktop/game event adapters. Permission-checked browser actions remain blocked on the authorization layer.


## Windows desktop observation adapter (0.1.0)

A first-party packages/adapters/windows-uia package now implements the Environment Core
read-only adapter contract on top of pywinauto's backend="uia". The dependency is optional
and is installed only on Windows with the package's [windows] extra. The adapter:
- discovers top-level windows and a bounded number of descendant UIA controls;
- reports structural roles, visibility/enabled state, and virtual-screen-relative bounds;
- excludes text labels by default (they require explicit include_labels=True);
- does not click, type, launch programs, collect screenshots, or read clipboard contents;
- runs the blocking UIA query in a worker thread so it does not block the host event loop.

The integration is a new platform-owned adapter; no pywinauto implementation source is copied.
The upstream dependency is BSD-3-Clause. A fake UIA surface is covered by unit tests on every
CI platform. A real UIA smoke test still needs to be run on an authorized Windows desktop;
the CI contract tests do not prove compatibility with every Windows application.

See FORK_LICENSE_AUDIT.md for the wider fork/license review and the reasons several other
candidate projects are not included as runtime dependencies.
