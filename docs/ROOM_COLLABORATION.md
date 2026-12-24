# Room collaboration

Rooms support shared tasks and text artifacts. Room members can read them; room owners and editors can create tasks, update task status and assignment, and save artifacts.

## Task lifecycle

Tasks start as `todo`. Supported statuses are:

- `todo`
- `in_progress`
- `blocked`
- `completed`
- `cancelled`

A task can be assigned to an agent session in the same room. Assignment is coordination metadata; it does not send the task to the agent or grant the agent permissions. Use an explicit ACP prompt to ask the session to work on it.

## Artifacts

Artifacts are plain text, up to 65,536 characters. An artifact can optionally link to a task in the same room. Artifacts are shared room records, so do not save secrets or private session context in them.

## API

All routes require room membership. In the local development demo, requests identify the actor with `x-actor-user-id`; this is not authentication and production mode rejects caller-supplied identities.

- `GET /api/rooms/:roomId/tasks`
- `POST /api/rooms/:roomId/tasks` with `{ "title": "...", "description": "...", "assignedSessionId": null }`
- `PATCH /api/rooms/:roomId/tasks/:taskId` with `{ "status": "in_progress" }` and/or `{ "assignedSessionId": "..." }`
- `GET /api/rooms/:roomId/artifacts`
- `POST /api/rooms/:roomId/artifacts` with `{ "title": "...", "content": "...", "taskId": null }`

The server validates that assigned sessions and linked tasks belong to the same room. SQLite stores task and artifact records in the platform database.

## Dashboard

Open `http://127.0.0.1:3000` during local development. The dashboard can create workspaces, rooms and tasks; update task status and assignment; save and read artifacts; and manage ACP sessions and permission requests. It uses the local development identity mode and must not be exposed to a network.
