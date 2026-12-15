# UNIVERSAL AI PLATFORM

**An open-source, modular platform for AI-agent collaboration, workspace and room management, and universal digital-environment awareness.**

Universal AI Platform connects existing AI systems and agents to shared workspaces, reusable rooms, tools, and structured information about digital environments. It does not create or host a new foundation model, and the platform itself does not contain an autonomous task-planning AI. Planning and coordination remain with the AI system selected by the user; the platform provides the execution infrastructure, context, integrations, and permission boundaries.

> **Project status: early development.** Implemented: Environment Core 0.2.0 (environment contracts and adapter registry), Playwright adapter 0.2.0 (read-only DOM and incremental events), Platform Core 0.1.0 (SQLite workspaces/rooms, independent session metadata, opt-in messaging), and an ACP session manager that connects local provider processes to stored room/session lifecycle. Production authentication/API, OS sandboxing, real provider smoke tests, dashboard, and desktop/game adapters remain incomplete.

## Product principles

- **Bring your own AI:** connect supported external models and agent runtimes instead of building another model.
- **Independent sessions:** run multiple sessions of the same or different AI systems without silently sharing their private context.
- **Human and agent collaboration:** let people and explicitly authorized agents work in shared project spaces.
- **Reusable rooms:** package tools, resources, instructions, agents, and permissions into task-specific workspaces.
- **Environment awareness:** prefer structural and event-driven signals; use visual perception when structured data is missing or insufficient.
- **Evidence-based outcomes:** a submitted command is not proof that an action succeeded.
- **Least privilege:** rooms, users, agents, integrations, and environments have explicit access boundaries.
- **Modular and open:** adapters and core capabilities should remain independently usable through documented APIs and SDKs.

## Architecture map

| Module | Responsibility | Status |
|---|---|---|
| Core | Sessions, agent identities, task and event foundations | **SQLite room/session core + ACP process-to-session manager** |
| Company | Users, teams, shared projects and membership | Workspace membership primitives started; full company service planned |
| Rooms | Reusable workspaces, isolation, resources and permissions | **SQLite rooms, roles, and membership started** |
| Plugins | Tool discovery, capability descriptions and room preparation | Planned |
| Environment | Shared environment contracts and adapter interfaces | **Started: 0.2.0 (adapter registry)** |
| Perception | Structural, visual and event-based sensing | **Read-only browser DOM and incremental event adapter started** |
| Inference | Evidence-backed state hypotheses and calibrated confidence | Planned |
| Context Engine | Selective context packaging for connected AI agents | Planned |
| Actions | Permission checks, execution and post-action verification | Planned |
| API / SDK | Stable interfaces for external clients and adapters | Planned |
| Dashboard | Human management interface | Planned |
| Tests / Docs | Contract tests, integration tests and developer guidance | In progress |

The platform is infrastructure, not an additional planner. It exposes capabilities and state to the user's connected AI; it does not independently decide what project should be built or how a task should be decomposed.

## Repository layout

~~~text
.
├── .github/workflows/tests.yml
├── docs/
└── packages/
    ├── environment-core/
    ├── platform-core/
    └── adapters/
        ├── acp/
        ├── playwright/
        └── windows-uia/
            ├── pyproject.toml
            ├── src/uap_playwright/
            └── tests/
~~~

## Install and test

Requires Python 3.11 or newer. The shared core has no runtime dependencies.

~~~bash
python -m pip install -e ./packages/environment-core
python -m pip install -e ./packages/platform-core
python -m pip install -e ./packages/adapters/acp
python -m pip install -e "./packages/adapters/playwright[browser]"
python -m pip install -e ./packages/adapters/windows-uia
# On Windows, install the optional UIA dependency as well:
python -m pip install -e "./packages/adapters/windows-uia[windows]"
python -m playwright install chromium
make test
~~~

The Playwright adapter receives an already-authorized asynchronous Playwright Page. The optional Windows UIA adapter reads a bounded desktop control tree on Windows; labels are excluded by default and it performs no input actions. It reads visible interactive DOM metadata and viewport-relative geometry; it can also stream bounded, incremental DOM and page events through MutationObserver. Event payloads omit text contents, attribute values, form values, cookies, storage, and full URLs. Page title and visible button/link text are opt-in.

Viewport coordinates are CSS pixels. The physical screen offset remains unknown until a separate trusted desktop/window adapter provides it; the core intentionally refuses an invented conversion.

See docs/ARCHITECTURE.md, docs/INTEGRATIONS.md, docs/ROADMAP.md, and docs/SECURITY.md for system boundaries, integration decisions, and remaining implementation work.
