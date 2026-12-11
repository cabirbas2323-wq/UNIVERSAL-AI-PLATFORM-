# HTTP API

The optional HTTP API exposes the collaboration core to a dashboard, desktop client, or another AI host. It does not implement its own login system. The application hosting the API must authenticate every request and supply a trusted identity resolver.

## Install

```bash
python -m pip install -e ".[api]"
```

For local development and tests:

```bash
python -m pip install -e ".[api,test]"
python -m unittest discover -s tests -v
```

## Create the app

```python
from fastapi import Request
from uair import CollaborationService
from uair.api import create_api_app

store = CollaborationService("uair.sqlite3")

def resolve_identity(request: Request) -> str:
    # Replace with your real authentication/session middleware.
    # The resolver must validate a signed session or access token.
    principal = request.state.authenticated_principal
    if principal is None:
        raise ValueError("Unauthenticated")
    return principal.user_id

app = create_api_app(store, identity_resolver=resolve_identity)
```

Run an ASGI app with a server such as Uvicorn. Do not deploy the example resolver until it is connected to your real authentication middleware. The API intentionally rejects construction without an identity resolver and does not trust a caller-supplied `X-User-ID` header.

## Dashboard

After the host has authenticated the user, open `/dashboard` for the initial room control panel. It uses the existing browser session and the REST API to create/select workspaces and rooms, register/attach agent records, create tasks, start provider sessions, and view room events.

The dashboard is intentionally not an authentication system. It does not create accounts, store passwords, or provide a public sign-in page. The host must establish the user's authenticated session first. Only the Codex CLI provider is implemented in this build; the UI marks Claude/Gemini choices as unavailable and does not pretend to start them. The dashboard is a lightweight first control surface, not yet a complete responsive admin console or plugin marketplace.

## Endpoint groups

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/providers` | List only provider adapters explicitly registered by the host |
| GET | `/v1/workspaces` | List only workspaces the authenticated user belongs to |
| POST | `/v1/workspaces` | Create a workspace for the authenticated user |
| GET | `/v1/workspaces/{workspace_id}` | Read workspace metadata |
| POST | `/v1/workspaces/{workspace_id}/members` | Add/update a workspace member |
| GET/POST | `/v1/workspaces/{workspace_id}/rooms` | List or create rooms |
| GET | `/v1/rooms/{room_id}` | Read an accessible room |
| POST | `/v1/rooms/{room_id}/members` | Grant room membership |
| POST | `/v1/workspaces/{workspace_id}/agents` | Register a personal/shared agent record |
| GET | `/v1/rooms/{room_id}/agents` | List agents visible in a room |
| POST | `/v1/rooms/{room_id}/agents/{agent_id}` | Attach an agent to a room |
| GET/POST | `/v1/rooms/{room_id}/tasks` | List or create tasks |
| PATCH | `/v1/tasks/{task_id}` | Change task status/result |
| GET/POST | `/v1/rooms/{room_id}/plugins` | List or manager-attach plugin manifests |
| POST | `/v1/rooms/{room_id}/agents/{agent_id}/sessions` | Start a registered provider session |
| POST | `/v1/sessions/{session_id}/messages` | Send a message to a running session |
| POST | `/v1/sessions/{session_id}/stop` | Stop a running session |
| POST | `/v1/sessions/{session_id}/resume` | Resume a stopped session |
| GET | `/v1/rooms/{room_id}/events` | Stream room-scoped collaboration events using Server-Sent Events (SSE) |
| GET | `/dashboard` | Serve the authenticated browser control panel |

Provider session endpoints return 503 until the host registers a concrete provider and supplies a `ProviderSessionCoordinator` to `create_api_app`.

FastAPI exposes an OpenAPI document and interactive development schema at `/docs` when the host enables it.



## Room event stream

The authenticated SSE endpoint streams newly published room events:

```javascript
const source = new EventSource("/v1/rooms/ROOM_ID/events", {
  withCredentials: true
});
source.addEventListener("task.created", (event) => {
  const task = JSON.parse(event.data);
  console.log("Task created:", task.task_id);
});
source.addEventListener("task.updated", (event) => {
  const task = JSON.parse(event.data);
  console.log("Task status:", task.status);
});
```

The example assumes cookie-based authentication; adapt it to the host application's authentication model. Native browser `EventSource` does not support arbitrary Authorization headers. For bearer-token clients, use an SSE client that supports authorization headers or a short-lived, narrowly scoped stream token issued by the host.

The stream checks room membership before opening and filters every event by the same room ID. It currently streams task creation/status changes, room creation, and provider-session status changes published by the collaboration service. The in-process event bus has bounded memory; events are not durable, replay is not yet implemented, and reconnecting clients receive only new events. A slow client may miss older queued events when its bounded queue fills. Treat the REST resource endpoints as the source of truth and refetch current state after reconnecting.

## Trust and deployment boundaries

- The identity resolver is part of the security perimeter. It must validate a trusted login session or signed token; a plain user ID from request JSON is not proof of identity.
- Put the service behind HTTPS and a trusted reverse proxy. Configure trusted proxy headers explicitly.
- Use per-user/tenant database isolation or a database with row-level security for hosted multi-tenant deployments. The current SQLite service is a local-development persistence layer.
- Apply request-size limits, rate limits, timeouts, and audit logging at the hosting boundary.
- Use CSRF protection when browser cookies authenticate the API.
- Keep provider credentials in a dedicated secret store or the provider's local credential manager. Do not put secrets in workspace records, room manifests, task descriptions, or agent prompts.
- Do not expose a provider's working directory or process permissions based only on request parameters. A concrete provider adapter must validate workspace roots and execution policy.
- The API does not offer arbitrary plugin code execution. A plugin manifest remains metadata until a future isolated plugin runtime exists.

The API is an integration surface, not a complete hosted SaaS security stack.
