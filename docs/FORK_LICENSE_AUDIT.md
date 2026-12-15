# Fork and third-party license audit

**Review date:** 2026-12-16  
**Scope:** Repository metadata for the 89 repositories visible under the connected GitHub account, followed by targeted review of relevant forks and selected root license files. This is an engineering inventory, not legal advice or a complete file-by-file legal audit.

## Integration decisions

| Fork / upstream | License found | Platform decision |
|---|---|---|
| [pywinauto](https://github.com/pywinauto/pywinauto) | BSD-3-Clause; root LICENSE inspected | **Integrated as an optional dependency** of packages/adapters/windows-uia. No upstream source files are copied. Preserve the BSD notice if any pywinauto code is ever copied or redistributed. |
| [OpenAdapt](https://github.com/OpenAdaptAI/OpenAdapt) | MIT; root LICENSE inspected | Keep as the next action-verification candidate: signed receipts, post-action read-back, write-ahead logging and duplicate-submit protection. Do not enable raw replay for production writes: its documentation warns that replay executes recorded actions and saves. No OpenAdapt code is vendored in this change. |
| [Browser Use](https://github.com/browser-use/browser-use) | MIT | Study lower-level browser capabilities only. The platform already has a first-party Playwright observation adapter; avoid installing a second overlapping browser-agent runtime. |
| [Agent Client Protocol](https://github.com/agentclientprotocol/agent-client-protocol) | Apache-2.0 | ACP support already exists as an optional adapter using the published protocol SDK. Keep the platform provider-neutral; no fork source is copied. |
| [AgentTeams](https://github.com/agentscope-ai/AgentTeams) | Apache-2.0 | Study room collaboration, isolation and audit ideas. Do not make its Manager a mandatory planner; the connected AI selected by the user remains responsible for planning. |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) | Apache-2.0 | Optional future browser bridge; compare it against the existing first-party adapter before adding another runtime. |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) | Apache-2.0 | Optional diagnostics adapter for console, network and trace evidence; keep separate from the generic environment contract. |
| [Codex](https://github.com/openai/codex) | Apache-2.0 | Provider/runtime candidate. Do not embed its internal planner or copy its CLI source into platform core. |
| [LangGraph](https://github.com/langchain-ai/langgraph) | MIT | Learn from durable state/retry patterns only. It must not become a platform-owned planning agent. |
| [CrewAI](https://github.com/crewAIInc/crewAI) | MIT | Study optional agent collaboration patterns; not a mandatory orchestration dependency. |
| [CLI Agent Orchestrator](https://github.com/awslabs/cli-agent-orchestrator) | Apache-2.0 | Study subprocess lifecycle and task handoff; do not replace the user's selected AI with a central manager. |
| [OpenAI Agents Python](https://github.com/openai/openai-agents-python) | MIT | Optional provider-specific SDK candidate only; it is not required by the platform core. |
| [GitHub MCP Server](https://github.com/github/github-mcp-server) | MIT | Useful as an external MCP tool integration; do not copy server internals into the core. |
| [Context7](https://github.com/upstash/context7) | MIT | Candidate external documentation/context MCP service; access should remain room-scoped and permissioned. |
| [Spec Kit](https://github.com/github/spec-kit) | MIT | Development workflow/reference material; not a runtime platform dependency. |
| [Superpowers](https://github.com/obra/superpowers) | MIT | Skills/workflow ideas only; do not install instructions as platform policy automatically. |
| [Graphify](https://github.com/Graphify-Labs/graphify) | Apache-2.0 | Candidate for a separately scoped code-knowledge/index adapter after performance and data-isolation tests. |
| [gstack](https://github.com/garrytan/gstack) | MIT | Agent skill/workflow ideas only; not a core dependency. |
| [MCP reference servers](https://github.com/modelcontextprotocol/servers) | Mixed: Apache-2.0 for new code/spec contributions; prior contributions without relicensing consent remain MIT; non-spec documentation CC-BY-4.0. Root LICENSE inspected. | Reference implementations only. Review the license applicable to each exact file before copying; not a production-ready dependency bundle. |
| [LiteLLM](https://github.com/BerriAI/litellm) | MIT outside litellm/enterprise/; enterprise subtree has a separate license. Root LICENSE inspected. | MIT-licensed core may be evaluated as an optional model-provider gateway. Do not reuse the enterprise subtree under the MIT notice. |
| [Serena](https://github.com/oraios/serena) | Mixed: Serena application GPL-3.0-or-later; SolidLSP component MIT. Root LICENSE inspected. | Do not add the whole project as a core dependency. A separately isolated SolidLSP component could be reviewed independently if needed. |
| [n8n](https://github.com/n8n-io/n8n) | Sustainable Use License for covered files; Enterprise files have separate terms. Root LICENSE.md inspected. | Not an OSI-style permissive open-source dependency. Do not embed in platform core without a separate use/license review. |
| [OpenBot](https://github.com/openbot-hub/openbot) | PolyForm Noncommercial; root LICENSE inspected. | Not suitable for commercial reuse under that license. No code reuse planned. |
| [Blender](https://github.com/blender/blender) | GPL; root COPYING inspected. | Keep any future Blender connection at an external adapter/process boundary; do not copy GPL code into the MIT platform core. |
| [FFmpeg](https://github.com/FFmpeg/FFmpeg) | LGPL-2.1-or-later by default, with optional GPL components; root LICENSE.md inspected. | External executable/library use needs build-configuration and distribution review. No bundled binary or source reuse in this change. |
| [PM2](https://github.com/Unitech/pm2) | AGPL-3.0 (root LICENSE points to the full AGPL text). | Do not copy code into platform core; evaluate network-service obligations before any deployment dependency. |
| [Termux App](https://github.com/termux/termux-app) | GPLv3; root LICENSE.md inspected. | No source reuse in the platform core. |
| [Remotion](https://github.com/remotion-dev/remotion) | Custom Free/Company license; root LICENSE.md inspected. | Not a standard MIT/Apache dependency; verify eligibility and company terms before commercial use. |
| [ComfyUI](https://github.com/Comfy-Org/ComfyUI), [Krita AI Diffusion](https://github.com/Acly/krita-ai-diffusion), [StykAnimate-App](https://github.com/filippocalippo/StykAnimate-App) | GPL-3.0 reported by GitHub | Keep as separately installed external tools/adapters; do not copy their code into the MIT core without a GPL distribution review. |
| [Trainable Agents](https://github.com/choosewhatulike/trainable-agents) | Apache-2.0 | License is permissive, but the fork's last push is from 2024; treat as stale and do not adopt without a maintenance/security review. |

## Other forks reviewed by repository metadata

The following additional forks are relevant as optional tools, developer references, or separate environment/game integrations. The license column is the SPDX value reported by GitHub unless a note above describes a more specific root-file review.

| Fork | Reported license |
|---|---|
| ACE-Step-1.5 | MIT |
| Agent-Reach | MIT |
| awesome | CC0-1.0 |
| awesome-codex-subagents | MIT |
| awesome-freellm-apis | MIT |
| awesome-gamedev-agent-skills | Apache-2.0 |
| bedrock-protocol | MIT |
| bernstein | Apache-2.0 |
| bottleneck | MIT |
| bullmq | MIT |
| caveman | Apache-2.0 |
| cezar | MIT |
| Claude Plugins Official | Apache-2.0 |
| Colab MCP | Apache-2.0 |
| Colabtools | Apache-2.0 |
| DCC MCP Blender | MIT |
| Developer Roadmap | NOASSERTION — exact applicable license still needs review |
| Godot | MIT |
| Godot AI | MIT |
| Godot Demo Projects | MIT |
| Godot MCP | MIT |
| Godot MCP Native | MIT |
| Godot VFX Library | MIT |
| Godot Dialogue Manager | MIT |
| Google Colab CLI | Apache-2.0 |
| Godogen | MIT |
| gdUnit4 | MIT |
| Generative Agents | Apache-2.0 |
| genagents | MIT |
| Hyperframes | Apache-2.0 |
| LimboAI | MIT |
| MCP for Blender | MIT |
| MoneyPrinterTurbo | MIT |
| Motion Canvas | MIT |
| OmniRoute | MIT |
| ORCA | MIT |
| Public APIs | MIT |
| REA | MIT |
| Rigby2D | Apache-2.0 |
| Sprite Gen | Apache-2.0 |
| Touchpoint | MIT |
| UI UX Pro Max Skill | MIT |
| Wan2.2 | Apache-2.0 |
| Web UI | MIT |

## License status that must not be misread

- GitHub's NOASSERTION value is **not** proof that a repository has no license. It means GitHub did not map the repository to one SPDX license. The root license was inspected for MCP servers, LiteLLM, Serena, n8n, Blender, FFmpeg, OpenBot, PM2, Remotion and Termux App; their actual terms are summarized above.
- The following repositories did not expose a license identifier in the metadata reviewed, and no common root license file was found in the limited filename checks: andrej-karpathy-skills, build-your-own-x, and skills-. Treat them as **license unresolved**. Do not copy or redistribute their code until the exact files' license terms are confirmed.
- Repositories owned by the account that are not forks (for example codex-multi-agent, codex2, Chatgpt-Minecraft-, gpt-Minecraft-, and Multi-agent-AI) are not upstream third-party forks. Their own license status must be set by the repository owner before they are reused or distributed.

## Reuse rules for this project

1. Prefer an optional dependency or a small adapter over vendoring a whole external repository.
2. Preserve upstream copyright and license notices whenever source code is copied or redistributed.
3. Keep GPL, AGPL, PolyForm Noncommercial, Sustainable Use, and custom commercial-license projects outside the MIT core unless a separate compatibility and distribution review approves the exact use.
4. A GitHub-reported SPDX label is only a first filter. Review the exact source file, bundled assets, transitive dependencies, and applicable license when packaging or distributing.
5. This audit records engineering decisions; it does not grant permission beyond each upstream license.
