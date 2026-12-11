# UNIVERSAL AI PLATFORM

**An open-source, modular platform for AI-agent collaboration, workspace and room management, and universal digital-environment awareness.**

Universal AI Platform connects existing AI systems and agents to shared workspaces, reusable rooms, tools, and structured information about digital environments. It does not create or host a new foundation model, and the platform itself does not contain an autonomous task-planning AI. Planning and coordination remain with the AI system selected by the user; the platform provides the execution infrastructure, context, integrations, and permission boundaries.

> **Project status: early development.** The first implementation milestone is the framework-independent `environment-core` package. Browser, desktop, game, multi-agent, room, and dashboard implementations are not complete yet.

## Product principles

- **Bring your own AI:** connect supported external models and agent runtimes instead of building another model.
- **Independent sessions:** run multiple sessions of the same or different AI systems without silently sharing their private context.
- **Human and agent collaboration:** let people and explicitly authorized agents work in shared project spaces.
- **Reusable rooms:** package tools, resources, instructions, agents, and permissions into task-specific workspaces.
- **Environment awareness:** prefer structured and event-driven signals; use visual perception when structured data is missing or insufficient.
- **Evidence-based outcomes:** a submitted command is not proof that an action succeeded.
- **Least privilege:** rooms, users, agents, integrations, and environments have explicit access boundaries.
- **Modular and open:** adapters and core capabilities should remain independently usable through documented APIs and SDKs.

## Architecture map

| Module | Responsibility | Status |
|---|---|---|
| Core | Sessions, agent identities, task and event foundations | Planned |
| Company | Users, teams, shared projects and membership | Planned |
| Rooms | Reusable workspaces, isolation, resources and permissions | Planned |
| Plugins | Tool discovery, capability descriptions and room preparation | Planned |
| Environment | Shared environment contracts and adapter interfaces | **Started: 0.1.0** |
| Perception | Structural, visual and event-based sensing | Planned |
| Inference | Evidence-backed state hypotheses and calibrated confidence | Planned |
| Context Engine | Selective context packaging for connected AI agents | Planned |
| Actions | Permission checks, execution and post-action verification | Planned |
| API / SDK | Stable interfaces for external clients and adapters | Planned |
| Dashboard | Human management interface | Planned |
| Tests / Docs | Contract tests, integration tests and developer guidance | In progress |

The platform is infrastructure, not an additional planner. It exposes capabilities and state to the user's connected AI; it does not independently decide what project should be built or how a task should be decomposed.

## Repository layout

```text
.
├── .github/workflows/tests.yml
├── docs/
│   ├── ARCHITECTURE.md
│   ├── INTEGRATIONS.md
│   ├── ROADMAP.md
│   └── SECURITY.md
└── packages/
    └── environment-core/
        ├── pyproject.toml
        ├── README.md
        ├── src/uap_environment/
        └── tests/
```

## Environment Core quick start

Requires Python 3.11 or newer. The core package has no runtime dependencies.

```bash
python -m pip install -e ./packages/environment-core
```

Run the tests from the repository root:

```bash
PYTHONPATH=packages/environment-core/src python -m unittest discover -s packages/environment-core/tests -v
```

Example coordinate conversion:

```python
from uap_environment import CoordinateFrame, CoordinateOrigin, CoordinateSpace, Point2D

screen = CoordinateFrame(
    frame_id="main-screen",
    space=CoordinateSpace.SCREEN,
    width=1920,
    height=1080,
    origin=CoordinateOrigin.CENTER,
)

physical_position = screen.to_screen_point(Point2D(-200, 120))
print(physical_position)  # Point2D(x=760.0, y=660.0)
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md), [`docs/ROADMAP.md`](docs/ROADMAP.md), and [`docs/SECURITY.md`](docs/SECURITY.md) for the initial technical direction, candidate integrations, and boundaries.
