# ACP Process Adapter (0.1.0)

A process-level ACP client and session coordinator for bringing existing AI agents into Universal AI Platform without creating another planner.

## Provider launch profiles

| Provider | Command | Integration type |
|---|---|---|
| Gemini CLI | gemini --acp | Native ACP mode |
| Codex CLI | codex-acp | Agent Client Protocol bridge around Codex App Server |
| Claude Code | claude-agent-acp | Agent Client Protocol bridge around the official Claude Agent SDK |

Install and authenticate the selected provider separately. The adapter never downloads or installs provider executables automatically.

## Connect a provider to a saved room

Install the two local packages from the repository first:

~~~bash
python -m pip install -e ./packages/platform-core
python -m pip install -e ./packages/adapters/acp
~~~

Then create a workspace and room, and let the manager persist the provider lifecycle:

~~~python
from pathlib import Path
from uap_platform import SQLitePlatformStore
from uap_acp_adapter import ACPPlatformSessionManager

store = SQLitePlatformStore("uap.sqlite3")
workspace = store.create_workspace("My project", owner_user_id="user-1")
room = store.create_room(workspace.workspace_id, "user-1", "Frontend")

manager = ACPPlatformSessionManager(store)
session = await manager.start_session(
    room_id=room.room_id,
    actor_user_id="user-1",
    provider="gemini",
    label="Frontend developer",
    working_directory=Path("./my-project").resolve(),
)
response = await manager.prompt(session.session_id, "user-1", "Inspect this project")
await manager.stop_session(session.session_id, "user-1")
~~~

Use provider codex or claude to select their ACP bridge instead. Custom executable and argument tuples can be passed when the bridge is installed outside PATH. Provider processes are not installed or authenticated by the platform.

## Direct ACP process API

For integrations which do not need SQLite session records, use ACPAgentProcess and ACPLaunchConfig directly. Each process owns one ACP session and supports initialize, authenticate, new_session, prompt, streamed updates, cancel, and close.

## Security defaults

- ACP file-system and terminal client capabilities are not advertised.
- No MCP servers or additional workspace directories are attached automatically.
- Permission requests are cancelled by default (or a one-time reject option is selected when available).
- A host may supply an explicit permission callback, but it may select only allow_once or reject_once; persistent allow_always grants are blocked.
- Environment variables are inherited from the local process and can be explicitly overridden. They are not stored in the platform database.
- Standard error is drained to prevent pipe deadlocks but is not retained because it may contain secrets.
- Individual provider process/session records and message history remain owner-private; inter-agent messages still require both owners to opt in in the platform core.

## Important limitations

This is a local subprocess adapter, not an OS sandbox. A provider CLI may still access files or execute commands according to its own tool and sandbox settings. A working directory is a context, not a security boundary. Do not expose it to untrusted remote users until a host adds authenticated access, isolated workspaces/containers, resource limits, audit records, and a real permission UI.

The automated tests use a local fake ACP agent process. They verify the handshake, session creation, update streaming, prompt response, process cleanup, and SQLite lifecycle coordination. They do not claim that a real Codex/Claude/Gemini installation or account login was tested in CI.
