# Platform Core 0.1.0

A dependency-free Python package providing the first persistent workspace, room, and independent agent-session primitives for Universal AI Platform.

## Included

- SQLite persistence for workspaces, workspace membership, rooms, room membership, agent-session metadata, and opt-in session messages.
- Workspace and room roles with deny-by-default access checks.
- Multiple independent sessions per user and room; provider IDs are metadata, not a claim that the provider is connected.
- Explicit agent-session lifecycle transitions.
- Inter-agent messaging disabled by default and permitted only when both session owners opt in, both sessions are ready/busy, and both sessions belong to the same room.
- Message history accessible only to the owners of the participating sessions.

## Quick start

~~~python
from uap_platform import SQLitePlatformStore, SessionStatus

with SQLitePlatformStore("uap.sqlite3") as store:
    workspace = store.create_workspace("My project", owner_user_id="user-1")
    room = store.create_room(workspace.workspace_id, "user-1", "Frontend")
    session = store.create_agent_session(
        room.room_id, "user-1", provider="codex", label="Frontend developer"
    )
    store.update_agent_session_status(
        session.session_id, "user-1", SessionStatus.CONNECTING
    )
~~~

Install with python -m pip install -e ./packages/platform-core.

## Scoped actions and audit

Use `ActionPolicy` beside the SQLite platform store to grant narrowly scoped permissions to a user or agent session. Access is denied unless an exact operation grant matches; a resource ID of `*` can cover all resources of one resource type, and explicit deny grants override allows.

~~~python
from uap_platform import ActionPolicy, PrincipalType, SQLitePlatformStore

store = SQLitePlatformStore("uap.sqlite3")
policy = ActionPolicy(store)
grant = policy.grant_action_permission(
    room_id="room-id",
    actor_user_id="owner-id",
    principal_type=PrincipalType.USER,
    principal_id="editor-id",
    resource_type="repository",
    resource_id="repo-id",
    operation="file.read",
)
decision = policy.authorize_action(
    "room-id", "editor-id", PrincipalType.USER, "editor-id",
    "repository", "repo-id", "file.read",
)
~~~

Action records use idempotency keys and begin in `running` or `denied`. The host executes the action and records a terminal outcome. An action cannot be marked `succeeded` without an evidence reference. Room owners can review permission and action audit events.

This is an authorization/audit primitive, not an action executor. The host must still authenticate users, execute only through approved adapters, enforce deadlines/cancellation, and provide verifiable observations.

## Boundaries

This package records and enforces platform metadata. It does not authenticate users, launch Codex/Claude/Gemini, store model prompts, provide provider credentials, implement a network API, or contain a planning agent. A trusted host must authenticate the caller and pass the verified user ID. External adapters are responsible for connecting provider sessions and reporting lifecycle changes.

Room owners can manage room membership and stop sessions in their rooms. Editors can create sessions. Viewers can read room/session summaries but cannot create sessions. Individual session details and message history can be fetched only by the session owner. Shared messages are content intentionally sent through the opt-in channel; room membership alone does not reveal an agent's private context.

The SQLite store is a local single-process reference implementation. A multi-instance deployment needs a production database, authenticated API boundary, migrations, rate limits, audit retention policy, and operational backups before public exposure.
