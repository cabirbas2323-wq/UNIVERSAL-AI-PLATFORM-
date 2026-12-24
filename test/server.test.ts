import assert from "node:assert/strict";
import { spawn, ChildProcess } from "node:child_process";
import { after, before, test } from "node:test";

const PORT = 3999;
const OWNER = "owner-token-0123456789";
const BOB = "bob-token-012345678901";
let server: ChildProcess;

async function call(method: string, path: string, token?: string, body?: unknown, extra = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extra,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : undefined };
}

before(async () => {
  server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: { ...process.env, PORT: String(PORT), API_TOKENS: `user_owner:${OWNER},bob:${BOB}` },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on("data", (d) => String(d).includes("listening") && resolve());
    server.once("exit", (code) => reject(new Error(`server exited: ${code}`)));
  });
});

after(() => {
  server.kill();
});

test("health is public, everything else needs a token", async () => {
  assert.equal((await call("GET", "/api/health")).status, 200);
  assert.equal((await call("GET", "/api/workspaces")).status, 401);
  assert.equal((await call("GET", "/api/workspaces", "wrong-token-000000000")).status, 401);
  assert.equal((await call("GET", "/api/workspaces", OWNER)).status, 200);
});

test("identity cannot be spoofed with headers or query", async () => {
  const res = await call("GET", "/api/workspaces?requestedBy=user_owner", BOB, undefined, {
    "x-actor-user-id": "user_owner",
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.workspaces, []);
});

test("non-members cannot read a room", async () => {
  assert.equal((await call("GET", "/api/rooms/room_default/sessions", BOB)).status, 403);
  assert.equal((await call("GET", "/api/rooms/room_default/sessions", OWNER)).status, 200);
});

test("only the owner reports adapter health", async () => {
  const res = await call("POST", "/api/adapters/anything/health", BOB, { status: "healthy" });
  assert.equal(res.status, 403);
});

test("agent messaging requires consent from both sessions", async () => {
  const start = () =>
    call("POST", "/api/acp/sessions", OWNER, { roomId: "room_default", provider: "gemini" });
  const a = (await start()).data.session.sessionId;
  const b = (await start()).data.session.sessionId;
  const send = () =>
    call("POST", "/api/messages", OWNER, { senderSessionId: a, recipientSessionId: b, body: "hi" });
  await call("PATCH", `/api/sessions/${a}/messaging`, OWNER, { enabled: true });
  assert.equal((await send()).status, 403);
  await call("PATCH", `/api/sessions/${b}/messaging`, OWNER, { enabled: true });
  assert.equal((await send()).status, 201);
});
