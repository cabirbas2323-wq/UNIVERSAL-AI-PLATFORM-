# Universal AI Platform

An open-source platform for shared rooms. **Early development.**

Current direction: rooms share **messages only**. Each participant runs their own AI on their own machine with their own account.

## What exists

| Part | Folder | State |
|---|---|---|
| Room chat: invite code, WebRTC, small signaling Worker | `p2p/` | Prototype, tested on one machine only. No TURN fallback. |
| HTTP API: workspaces, rooms, roles, permissions, audit | `src/` | In memory (lost on restart). Bearer-token auth. |
| ACP provider sessions | `src/adapters/acp.ts` | **Simulated**: no provider process is started. |
| Browser observation | `src/adapters/playwright.ts` | **Stub**, returns 501. |

An earlier Python implementation (SQLite storage, real ACP processes, Playwright adapter) is in git history at commit `42ed43a`.

## Run the API

Requires Node.js 22+.

    npm install
    npm run dev
    npm test

The server listens on `127.0.0.1:3000` and prints a one-time owner token. To set your own tokens (16+ characters):

    API_TOKENS="user_owner:<token>,bob:<token>"

Send `Authorization: Bearer <token>`. Do not expose the server to the internet without HTTPS.

## Run the room chat

See [p2p/README.md](p2p/README.md).
