# Third-Party Fork and License Screening

**Review date:** 2026-12-18  
**Account scope:** 89 repositories visible to the linked GitHub account.  
**Purpose:** identify useful optional integrations and record an initial license-risk screen.

This is a technical triage, not legal advice or a complete legal audit. GitHub repository metadata was screened across the visible repository list. Root LICENSE files were manually inspected for the highlighted shortlist; not every file, nested component, dependency, model weight, dataset, asset, or generated artifact in all 89 repositories has been audited. A GitHub NOASSERTION value means the metadata does not establish a license; it does not prove that a repository is unlicensed or safe to copy.

## Decision summary

| Repository | Observed license | Project relevance | Decision |
|---|---|---|---|
| [Touchpoint](https://github.com/Touchpoint-Labs/Touchpoint) and [user fork](https://github.com/cabirbas2323-wq/Touchpoint) | MIT (root LICENSE inspected; package 0.3.0) | Cross-platform desktop accessibility tree; Windows UI Automation, macOS accessibility, Linux AT-SPI, browser/Electron CDP | Now used as an optional, separately installed read-only sidecar. No upstream source is vendored. Upstream is Alpha; live Windows UIA smoke test remains pending. |
| [OpenAdapt](https://github.com/cabirbas2323-wq/OpenAdapt) | MIT (root LICENSE inspected) | Before/after checks, write-ahead logging, replay, verifiable receipts for consequential writes | Use as a design reference for the future action-verification and audit layer. Do not import its code until a focused dependency/source review. |
| [Chrome DevTools MCP](https://github.com/cabirbas2323-wq/chrome-devtools-mcp) | Apache-2.0 (root LICENSE inspected) | CDP and browser diagnostics/automation | Used as a technical reference. The platform's CDP observer is new code and does not vendor its source. |
| [Playwright MCP](https://github.com/cabirbas2323-wq/playwright-mcp) | Apache-2.0 (root LICENSE inspected) | Browser automation and MCP interface patterns | Optional future adapter; not copied into the runtime. |
| [AgentTeams](https://github.com/cabirbas2323-wq/AgentTeams) | Apache-2.0 (root LICENSE inspected) | Matrix-room based, human-in-the-loop agent collaboration | Reference for consent and collaboration UX only. Do not adopt a mandatory Manager/planner; preserve bring-your-own-agent architecture. |
| [cli-agent-orchestrator](https://github.com/cabirbas2323-wq/cli-agent-orchestrator) | Apache-2.0 (root LICENSE inspected) | Parallel CLI agent sessions and isolated terminal sessions | Reference for process/session UX; not adopted as the platform scheduler. |
| [Cezar](https://github.com/cabirbas2323-wq/cezar) | MIT (root LICENSE inspected) | Parallel coding-agent orchestration and persistent workspaces | Reference only; evaluate isolated workspace handling before any reuse. |
| [Orca](https://github.com/cabirbas2323-wq/orca) | MIT (root LICENSE inspected) | Persistent workspaces, parallel worktrees, agent review UI | Future dashboard/worktree UX reference; no code copied. |
| [Bernstein](https://github.com/cabirbas2323-wq/bernstein) | Apache-2.0 (root LICENSE inspected) | Policy-as-code, deterministic agent governance, audit artifacts | Strong policy/audit reference; beta and solo-maintained according to its README, so perform a deeper security/reliability review before considering runtime dependency use. |
| [Context7](https://github.com/cabirbas2323-wq/context7) | MIT (root LICENSE inspected) | Up-to-date documentation retrieval | Optional context-provider adapter candidate. |
| [Graphify](https://github.com/cabirbas2323-wq/graphify) | Apache-2.0 (root LICENSE inspected) | Codebase knowledge graph / structural context | Optional context-provider candidate; keep output as untrusted evidence, not policy. |
| [Agent-Reach](https://github.com/cabirbas2323-wq/Agent-Reach) | MIT (root LICENSE inspected) | Search/read public web and community sources | Optional research connector candidate; must respect source terms, authentication, rate limits, and data privacy. |
| [pywinauto](https://github.com/cabirbas2323-wq/pywinauto) | BSD-3-Clause (GitHub license metadata) | Native Windows UI Automation | Alternative Windows-only adapter candidate; Touchpoint provides a broader cross-platform interface. Inspect its exact root license and dependency tree before use. |
| [Agent Client Protocol](https://github.com/cabirbas2323-wq/agent-client-protocol) | Apache-2.0 (root LICENSE inspected) | Provider/editor protocol | Existing ACP runtime already uses the protocol design; no ACP source code has been copied into this project. |
| [OpenAI Agents SDK](https://github.com/cabirbas2323-wq/openai-agents-python) | MIT (root LICENSE inspected) | Optional Python agent framework | Not adopted as a platform-owned planner. A user's own agent may integrate separately if desired. |
| [Colab MCP](https://github.com/cabirbas2323-wq/colab-mcp) | Apache-2.0 (root LICENSE inspected) | Local agent ↔ Google Colab session bridge | Optional environment adapter for Colab-based workspaces; not a core dependency. Its client compatibility requirements should be checked before enabling. |
| [Google Colab CLI](https://github.com/cabirbas2323-wq/google-colab-cli) | Apache-2.0 (root LICENSE inspected) | Provision/operate Colab CPU/GPU/TPU runtimes from CLI | Useful optional remote-compute adapter candidate, but upstream README says Linux/macOS only; not a Windows-first integration. |
| [Awesome Free LLM APIs](https://github.com/cabirbas2323-wq/awesome-freellm-apis) | MIT (root LICENSE inspected) | Curated, changing catalog of free model API offerings | Possible model-catalog data source only; never assume listed quota/price/availability or store third-party API keys in platform state. |
| [Awesome GameDev Agent Skills](https://github.com/cabirbas2323-wq/awesome-gamedev-agent-skills) | Apache-2.0 (root LICENSE inspected) | Task skills for Godot, Unity, Unreal, and other game engines | Candidate optional skill packs for game-development room templates; do not make them mandatory platform logic. |

## Explicit exclusions and caution flags

- [OpenBot](https://github.com/cabirbas2323-wq/openbot): the root LICENSE identifies **PolyForm Noncommercial 1.0.0**. Do not copy or embed its source in a commercial-capable platform without a separate license review and permission/change of license. It can still be inspected for product ideas.
- [Serena](https://github.com/cabirbas2323-wq/serena): the root licensing overview states the main Serena application is **GPL-3.0-or-later**, while SolidLSP is separately MIT. Do not vendor the Serena application into this MIT project; use a separate process only after reviewing distribution and compatibility requirements.
- [ComfyUI](https://github.com/cabirbas2323-wq/ComfyUI) and [Krita AI Diffusion](https://github.com/cabirbas2323-wq/krita-ai-diffusion): GitHub reports GPL-3.0. They are creative-tool integrations, not platform-core dependencies.
- [Colab Tools](https://github.com/cabirbas2323-wq/colabtools): although the root LICENSE is Apache-2.0, its README expressly says the published code is not intended for private reuse. Do not depend on or copy this code without clarification from the maintainers and a separate review.
- [n8n](https://github.com/cabirbas2323-wq/n8n), [Remotion](https://github.com/cabirbas2323-wq/remotion), [FFmpeg](https://github.com/cabirbas2323-wq/FFmpeg), [Blender](https://github.com/cabirbas2323-wq/blender), [MCP reference servers](https://github.com/cabirbas2323-wq/servers), [LiteLLM](https://github.com/cabirbas2323-wq/litellm), [PM2](https://github.com/cabirbas2323-wq/pm2), and [Termux](https://github.com/cabirbas2323-wq/termux-app): the GitHub API metadata returned NOASSERTION for these repositories. Their actual license/notice status may be more nuanced or component-specific; do not copy source, assets, or dependencies until the exact root files, subcomponents, trademarks, and distribution terms are checked.
- [generative_agents](https://github.com/cabirbas2323-wq/generative_agents), [genagents](https://github.com/cabirbas2323-wq/genagents), and [trainable-agents](https://github.com/cabirbas2323-wq/trainable-agents) are older research/codebases based on upstream push timestamps, so they are not good platform-core dependencies without a compatibility and maintenance review.
- User-owned repositories such as codex-multi-agent, Multi-agent-AI, codex2, gpt-Minecraft-, and Chatgpt-Minecraft- are not upstream forks; their contents should be reviewed separately as first-party project material.

## Additional fork review — 2026-12-18

The following account-visible repositories were checked in this follow-up. Root license files were inspected where present; a missing root LICENSE is treated as **no reuse permission established**, not as an open-source license.

| Repository | Observed root license | Useful capability | Decision |
|---|---|---|---|
| [Playwright MCP](https://github.com/cabirbas2323-wq/playwright-mcp) | Apache-2.0 | Structured accessibility snapshots and browser automation over MCP | Keep as an optional external browser-tool provider candidate. Do not duplicate it in the core: the current CDP observer already supplies read-only accessibility/geometry with no extra runtime dependency. |
| [Chrome DevTools MCP](https://github.com/cabirbas2323-wq/chrome-devtools-mcp) | Apache-2.0 | Chrome diagnostics, network/console inspection, performance traces and automation | Reference only for now. Its broad browser access is more powerful than the current privacy-minimizing observer; expose it only behind explicit per-tool permissions if adopted. |
| [AgentTeams](https://github.com/cabirbas2323-wq/AgentTeams) | Apache-2.0 | Auditable human/agent rooms, multi-runtime workers, shared file exchange | Reference for room collaboration and handoff UX. Its Manager-Workers orchestration must not become a mandatory central planner in this platform. |
| [cli-agent-orchestrator](https://github.com/cabirbas2323-wq/cli-agent-orchestrator) | Apache-2.0 | Independent coding CLI processes and supervisor/worker session operations | Reference only. Its own package metadata documents POSIX/tmux assumptions and lack of Windows support; not suitable as the Windows-first runtime dependency. |
| [codex-multi-agent](https://github.com/cabirbas2323-wq/codex-multi-agent) | No root LICENSE found | Sequential agent pipeline, Codex CLI adapter, simulated tests and read-only-by-default execution | Useful as first-party project material to compare, but do not copy/distribute from this repository until an explicit license and source ownership are established. It overlaps with the ACP session layer. |
| [Multi-agent-AI](https://github.com/cabirbas2323-wq/Multi-agent-AI) | No root LICENSE found | README currently points to codex-multi-agent | No separate implementation to integrate; no license established. |
| [awesome-codex-subagents](https://github.com/cabirbas2323-wq/awesome-codex-subagents) | MIT | Curated role/skill prompt definitions for coding agents | Candidate optional skill catalog for room templates. Review each imported skill's provenance and prompt-injection risks; root MIT license does not prove every linked external artifact is reusable. |
| [GitHub MCP Server](https://github.com/cabirbas2323-wq/github-mcp-server) | MIT | Repository, issue, PR and Actions tools exposed through MCP | Strong optional integration candidate through a generic MCP connector; do not vendor the Go server into the TypeScript platform. |
| [Godot MCP](https://github.com/cabirbas2323-wq/godot-mcp) | MIT | Godot editor/project tools via MCP | Optional game-development room adapter; connect as an external server with per-tool grants. |
| [Godot MCP Native](https://github.com/cabirbas2323-wq/Godot-MCP-Native) | MIT | Native Godot MCP implementation with broad scene/script/editor/debug tools | Optional adapter only. Its broad write and execution capabilities require granular permissions and audit before use. |
| [Colab MCP](https://github.com/cabirbas2323-wq/colab-mcp) | Apache-2.0 | Local agent ↔ Colab browser session bridge | Optional remote-compute adapter. Its README requires support for `notifications/tools/list_changed`; verify client compatibility before enabling. |
| [Agent-Reach](https://github.com/cabirbas2323-wq/Agent-Reach) | MIT | Search/read public internet and community platforms | Optional research connector only; review platform terms, rate limits, authentication and privacy before enabling. |
| [OpenAI Agents SDK](https://github.com/cabirbas2323-wq/openai-agents-python) | MIT | Python agent framework, handoffs, tools and guardrails | Do not make this the platform's built-in planner. A separately selected user agent may integrate through a future adapter. |

### Follow-up integration decision

The strongest reusable pattern is **not** to merge another full orchestrator. The next architectural step should be a generic MCP client/registry with:
- local stdio and remote transport support kept separate;
- tool discovery separated from permission to execute;
- per-server and per-tool allow/deny grants, expiry and revocation;
- owner-visible audit records and bounded request/response payloads;
- explicit room resource bindings;
- no automatic cross-agent communication or central planner.

That would let users attach GitHub MCP, Godot MCP, Colab MCP, or their own MCP servers without embedding each server's code in the platform. It also fits the existing ACP and bring-your-own-agent boundary. No new MCP runtime dependency is added by this review.

## Code actually reused in this implementation

No source code from the listed forks was copied into the platform in this change. The new src/adapters/chromium-cdp.ts is an independently written, narrow CDP read-only adapter informed by public protocol documentation and the Chrome DevTools MCP / Playwright MCP integration patterns. The code uses no new third-party npm dependency.

The existing ACP runtime likewise invokes externally installed provider bridges by executable; it does not vendor their implementation source.

## Integration rules

1. Prefer a thin process/MCP adapter over importing a large external application.
2. Record upstream URL, exact commit/version, license, relevant notices, changed files, and test evidence before every code reuse.
3. Preserve upstream copyright, attribution, NOTICE, and license texts when redistribution requires them.
4. Review transitive dependencies and embedded assets/models separately; a root SPDX tag does not cover every artifact.
5. Treat every external tool response, repository document, page, and model output as untrusted data.
6. Keep adapter capability discovery separate from user authorization.
7. Never introduce an external coordinator that silently becomes a mandatory platform planner.

## Later fixture evidence and limits — 2026-12-30

The earlier review entries above are historical screening records. The
Touchpoint table's “live Windows UIA smoke test remains pending” describes the
status at that review point; a later hosted own-window fixture is documented
in [DESKTOP_TOUCHPOINT_SETUP.md](DESKTOP_TOUCHPOINT_SETUP.md) under “28 Aralık
2026: gerçek native Windows fixture kanıtı” and run
[52293989263](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52293989263).
It verified the pinned Touchpoint 0.3.0 read-only projection for an isolated
WinForms window owned by the test. It did not inspect a user's desktop or
arbitrary native apps, and the sidecar remains optional and disabled by
default. See also the current [desktop integration boundary](INTEGRATIONS.md#touchpoint-native-desktop-sidecar).

The optional [Playwright MCP fixture](PLAYWRIGHT_MCP_FIXTURE_TR.md) later
verified `@playwright/mcp` 0.0.88 with a local synthetic stdio/Chromium setup.
That version and fixture are external optional test inputs, not a UAP runtime
dependency. Its local navigation and accessibility snapshot do not verify a
real provider result, user browser profile, general network sandbox, or
Windows host. No upstream Playwright MCP source was copied into UAP.

The current main CI checkpoint is
[run 52827107165](https://github.com/cabirbas2323-wq/UNIVERSAL-AI-PLATFORM-/actions/runs/52827107165)
(4/4 Node 22/24 Linux/Windows jobs). Other run links in older paragraphs are
historical evidence for the exact checkpoint and scope named there, not the
current main result.
