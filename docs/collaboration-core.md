# Collaboration core

The collaboration core provides persistent metadata for the human/agent workspaces described by the project brief. It is intentionally separate from environment perception and from model planning.

## Responsibilities

- Create workspaces and invite users with owner, admin, member, or viewer roles.
- Create workspace-wide or private rooms with manager/member/viewer access.
- Register personal or shared agent identities without copying provider credentials.
- Attach registered agents to rooms.
- Record agent sessions and their lifecycle state.
- Create tasks, optionally assign an agent already attached to the room, and enforce valid status transitions.
- Attach validated plugin manifests to rooms only when a room manager approves them.

The service does **not** decide how a task should be decomposed, which agent should work next, or whether a result is good. Those decisions belong to the AI system the user connects.

## Quick example

```python
from uair import (
    AgentVisibility,
    CollaborationService,
    RoomVisibility,
    TaskStatus,
)

store = CollaborationService("uair.sqlite3")
try:
    workspace = store.create_workspace(
        owner_user_id="user-1",
        name="Example Company",
    )
    store.add_workspace_member(
        actor_user_id="user-1",
        workspace_id=workspace.id,
        user_id="user-2",
    )
    room = store.create_room(
        actor_user_id="user-1",
        workspace_id=workspace.id,
        name="Backend",
        kind="software",
        visibility=RoomVisibility.PRIVATE,
    )
    store.add_room_member(
        actor_user_id="user-1",
        room_id=room.id,
        user_id="user-2",
    )
    agent = store.register_agent(
        actor_user_id="user-1",
        workspace_id=workspace.id,
        name="Codex CLI",
        provider_id="codex-cli",
        visibility=AgentVisibility.PERSONAL,
    )
    store.attach_agent_to_room(
        actor_user_id="user-1",
        room_id=room.id,
        agent_id=agent.id,
    )
    task = store.create_task(
        actor_user_id="user-1",
        room_id=room.id,
        title="Implement API endpoints",
        assigned_agent_id=agent.id,
    )
    store.update_task_status(
        actor_user_id="user-1",
        task_id=task.id,
        status=TaskStatus.IN_PROGRESS,
    )
finally:
    store.close()
```

The example records a task assignment; it does not launch Codex. A provider implementation is required to invoke a real process.

## Ownership and sharing rules

- Every registered agent has one `owner_user_id`. This represents the user whose provider account/entitlements are used.
- A `personal` agent can only be started by its owner, even when it is visible in a room.
- A `shared` agent may be attached to shared workspaces. Another member can start a session only when the owner explicitly set `shared_execution=True`.
- Session metadata records both the account owner and the user who initiated the session.
- Provider keys, cookies, local CLI credentials, and private model conversations are not stored in the collaboration database.
- A room is workspace-wide by default. A private room requires an explicit room membership grant, except workspace owners/admins.
- Viewers can list/read resources they can access but cannot create rooms, tasks, sessions, or change task state.
- An agent must be attached to the room before tasks in that room can be assigned to it.
- A task has a checked status-transition graph; completed and cancelled tasks are terminal.

The user identity passed to the service must come from a trusted authentication layer. This package does not authenticate a username or implement user sign-in.

## SQLite storage

`CollaborationService` uses Python's standard-library SQLite driver. Use a file path for persistent local storage; `:memory:` is intended for tests. File-backed databases enable WAL mode and a five-second busy timeout. Each service instance serializes its own connection with a lock, and SQLite serializes file-backed writes across processes.

This is a local development persistence layer, not a production multi-tenant hosting design. A hosted deployment still needs authenticated API endpoints, encrypted backups, database operations/monitoring, retention rules, and stronger isolation controls appropriate to its threat model.

## Plugin catalog

`PluginManifest.from_dict(...)` validates a descriptive manifest containing an ID, name, category, tool names, and required permissions. `PluginCatalog.recommend_room_kinds(...)` suggests room templates based on categories such as software, research, video editing, design, and testing. A room manager can attach the validated manifest with `attach_plugin_to_room`.

A manifest is metadata only. The catalog does not import Python modules, install packages, start a remote server, or execute plugin tools. Plugin process isolation, signature verification, actual tool discovery from MCP/other connectors, enable/disable lifecycle, and permission enforcement at invocation time are later milestones.

## Provider registry

`AgentProvider` and `ProviderRegistry` define a provider-neutral lifecycle contract:

- `start_session(ProviderStartRequest)`
- `send_message(session_id, message)`
- `stop_session(session_id)`
- `resume_session(session_id)`

The registry only accepts explicitly registered providers that implement the full lifecycle. `ProviderSessionCoordinator` connects the collaboration metadata service to a registered provider: it starts a provider session under the agent owner's account, separately records the initiating collaborator, forwards messages, and coordinates stop/resume. Provider output is never written into a shared room automatically; the host application decides what result to publish.

This change does not yet ship authenticated Codex, Claude Code, Gemini CLI, or hosted API provider adapters. Provider session records in SQLite are bookkeeping metadata; they are not proof that an external process is running unless a registered provider has successfully acknowledged the operation.

The existing `codex-multi-agent` repository is a separate candidate integration. It should be connected through a deliberate provider/host adapter rather than copied wholesale into this package, because the Universal AI Platform's collaboration core must remain provider-neutral and must not silently take over planning.

## Next milestones

1. Add a trusted auth/API layer and per-user database boundaries.
2. Implement one local provider adapter (Codex CLI) with read-only defaults, explicit workspace path allowlists, cancellation, process supervision, and output limits.
3. Add one additional provider adapter to validate the abstraction rather than assuming every provider has the same session semantics.
4. Add a durable event stream and real-time dashboard transport.
5. Add plugin discovery against connected tools with review, approval, and invocation-time capability checks.
6. Add integration tests using fake providers and real temporary SQLite databases; keep real account calls opt-in and separate from CI.
