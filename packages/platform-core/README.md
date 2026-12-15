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

## Boundaries

This package records and enforces platform metadata. It does not authenticate users, launch Codex/Claude/Gemini, store model prompts, provide provider credentials, implement a network API, or contain a planning agent. A trusted host must authenticate the caller and pass the verified user ID. External adapters are responsible for connecting provider sessions and reporting lifecycle changes.

Room owners can manage room membership and stop sessions in their rooms. Editors can create sessions. Viewers can read room/session summaries but cannot create sessions. Individual session details and message history can be fetched only by the session owner. Shared messages are content intentionally sent through the opt-in channel; room membership alone does not reveal an agent's private context.

The SQLite store is a local single-process reference implementation. A multi-instance deployment needs a production database, authenticated API boundary, migrations, rate limits, audit retention policy, and operational backups before public exposure.
