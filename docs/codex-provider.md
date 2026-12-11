# Codex CLI provider

The platform includes a local Codex CLI adapter. It runs the installed Codex executable as a child process; it does not use an OpenAI API key, copy credentials into the database, or silently install Codex.

## Prerequisites

1. Install and authenticate the Codex CLI in the account that will run the service.
2. Confirm `codex` is available on the service process PATH.
3. Put each project in a Git repository.
4. Configure explicit workspace roots for each agent owner.
5. For multiple account owners, configure a distinct `CODEX_HOME` directory for every owner. Never point two owners at the same Codex profile.

## Register the provider

```python
from uair import (
    CollaborationService,
    CodexCliProvider,
    ProviderRegistry,
    ProviderSessionCoordinator,
)

store = CollaborationService("uair.sqlite3")

provider = CodexCliProvider(
    workspace_roots={
        "user-1": ["/srv/workspaces/user-1"],
    },
    # Required for multi-account hosting: one isolated profile per owner.
    # codex_home_by_owner={"user-1": "/srv/codex-profiles/user-1"},
    allow_workspace_write=False,
)

registry = ProviderRegistry()
registry.register(provider)
coordinator = ProviderSessionCoordinator(store, registry)
```

Create an agent record with provider ID `codex-cli`, attach it to an authorized room, then pass the coordinator to `create_api_app(..., provider_coordinator=coordinator)`. The host still needs to provide a trusted authentication resolver.

## Session API

Start a session with a project path that is inside the configured owner's workspace roots:

```http
POST /v1/rooms/{room_id}/agents/{agent_id}/sessions
Content-Type: application/json

{
  "instruction": "Inspect the project structure and explain the main modules.",
  "working_directory": "/srv/workspaces/user-1/my-project"
}
```

Send a follow-up to the returned session:

```http
POST /v1/sessions/{session_id}/messages
Content-Type: application/json

{
  "message": "Now summarize the test coverage."
}
```

The provider stores the Codex thread ID and a small, owner-scoped workspace context in the collaboration database. Codex stores the actual conversation thread in its local profile; the platform does not duplicate the entire transcript.

## Safety and current limits

- Read-only sandbox is the default.
- Approval prompts are disabled because the default sandbox is read-only. This does not grant write access.
- Workspace-write mode is available only when the host explicitly constructs the provider with `allow_workspace_write=True`. Do not enable it for untrusted prompts or shared environments without a separate approval and isolation design.
- The requested working directory must exist, be within the agent owner's allowlist, and be inside a Git repository. It is checked again for every follow-up.
- Commands are passed as an argument array with `shell=False`; no shell command string is constructed.
- Each invocation has a bounded timeout and bounded captured final output.
- The adapter does not install Codex, log in, provision accounts, or bypass the user's local authentication.
- In a single-owner local setup, the CLI uses that service account's normal Codex profile. In multi-owner hosting, a distinct `CODEX_HOME` must be configured for every owner.
- The current implementation invokes Codex CLI in request/response mode. It does not yet stream intermediate events to the UI, interrupt an active child process, or provide a hosted credential-consent screen.
- CI uses a fake process runner. It verifies command construction, path isolation, timeout/error handling, session resume wiring, and sandbox selection; it does not authenticate to Codex or run a real model call.

Do not expose this local process adapter directly to the public internet. Put it behind the authenticated API and a host-level job/process isolation boundary.
