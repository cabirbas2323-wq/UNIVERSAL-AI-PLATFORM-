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

## Agent messages

Room messages require both the sender and recipient sessions to be in the same room, ready or busy, and explicitly opted in by their owners. The dashboard lets each session owner enable or disable consent, save a message to the room, and read that session's private message history. Saving a message does not automatically send a provider prompt; the platform records it for the session owner to review.

## API

All routes require room membership. In the local development demo, requests identify the actor with `x-actor-user-id`; this is not authentication and production mode rejects caller-supplied identities.

- `GET /api/rooms/:roomId/tasks`
- `POST /api/rooms/:roomId/tasks` with `{ "title": "...", "description": "...", "assignedSessionId": null }`
- `PATCH /api/rooms/:roomId/tasks/:taskId` with `{ "status": "in_progress" }` and/or `{ "assignedSessionId": "..." }`
- `PATCH /api/sessions/:sessionId/messaging` with `{ "enabled": true }` (session owner consent)
- `POST /api/messages` with `{ "senderSessionId": "...", "recipientSessionId": "...", "body": "..." }`
- `GET /api/sessions/:sessionId/messages` (session owner only)
- `GET /api/rooms/:roomId/artifacts`
- `POST /api/rooms/:roomId/artifacts` with `{ "title": "...", "content": "...", "taskId": null }`

The server validates that assigned sessions and linked tasks belong to the same room. SQLite stores task and artifact records in the platform database.

## Dashboard

Open `http://127.0.0.1:3000` during local development. The dashboard can create workspaces, rooms and tasks; update task status and assignment; save and read artifacts; save ACP text responses as artifacts on explicit user action; and manage ACP sessions, permission requests, and opt-in message history. It uses the local development identity mode and must not be exposed to a network.
