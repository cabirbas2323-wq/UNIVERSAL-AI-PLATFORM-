import assert from "node:assert/strict";
import { after, test } from "node:test";

process.env.NODE_ENV = "test";
delete process.env.UAP_TOUCHPOINT_ENABLED;

const { app, assertRuntimeConfiguration, mcpManager, store } = await import("../server.js");
const { SessionStatus } = await import("../platform/models.js");
const { fileURLToPath } = await import("node:url");
const fakeMcpServerPath = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => {
  server.once("listening", resolve);
  server.once("error", reject);
});
const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Test server did not bind to a TCP address");
}
const baseUrl = `http://127.0.0.1:${address.port}`;

after(async () => {
  await mcpManager.stopAll();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test("health endpoint reports runtime state", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { status: string; storage: string };
  assert.equal(payload.status, "ok");
  assert.equal(payload.storage, "in_memory");
});

test("development identity is rejected unless explicitly enabled", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  try {
    const response = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { "x-actor-user-id": "user_owner" },
    });
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("production rejects caller-supplied identity", async () => {
  const previousMode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const response = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { "x-actor-user-id": "user_owner" },
    });
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
  }
});

test("adapter health updates require the identity gate", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  try {
    const response = await fetch(`${baseUrl}/api/adapters/chromium-cdp-browser/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "healthy" }),
    });
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("development identity mode rejects requests without an explicit actor", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  process.env.UAP_ENABLE_INSECURE_DEV_AUTH = "true";
  try {
    const response = await fetch(`${baseUrl}/api/workspaces`);
    assert.equal(response.status, 401);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("adapter health updates are restricted to the platform owner", async () => {
  const previousMode = process.env.NODE_ENV;
  const previousFlag = process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
  process.env.NODE_ENV = "development";
  process.env.UAP_ENABLE_INSECURE_DEV_AUTH = "true";
  try {
    const response = await fetch(`${baseUrl}/api/adapters/chromium-cdp-browser/health`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-user-id": "unprivileged_user",
      },
      body: JSON.stringify({ status: "healthy" }),
    });
    assert.equal(response.status, 403);
  } finally {
    process.env.NODE_ENV = previousMode;
    if (previousFlag === undefined) {
      delete process.env.UAP_ENABLE_INSECURE_DEV_AUTH;
    } else {
      process.env.UAP_ENABLE_INSECURE_DEV_AUTH = previousFlag;
    }
  }
});

test("production startup and network-exposed demo auth are blocked", () => {
  assert.throws(() =>
    assertRuntimeConfiguration({ NODE_ENV: "production" } as NodeJS.ProcessEnv)
  );
  assert.throws(() =>
    assertRuntimeConfiguration({
      NODE_ENV: "development",
      HOST: "0.0.0.0",
      UAP_ENABLE_INSECURE_DEV_AUTH: "true",
    } as NodeJS.ProcessEnv)
  );
  assert.doesNotThrow(() =>
    assertRuntimeConfiguration({
      NODE_ENV: "development",
      HOST: "127.0.0.1",
      UAP_ENABLE_INSECURE_DEV_AUTH: "true",
    } as NodeJS.ProcessEnv)
  );
});

test("software development room template creates three rooms without granting tools", async () => {
  const catalogResponse = await fetch(`${baseUrl}/api/room-templates`);
  assert.equal(catalogResponse.status, 200);
  const catalog = (await catalogResponse.json()) as {
    templates: Array<{ templateId: string; rooms: unknown[] }>;
  };
  assert.ok(catalog.templates.some((item) => item.templateId === "software-development"));

  const response = await fetch(
    `${baseUrl}/api/workspaces/ws_default/room-templates/software-development/instantiate`,
    {
      method: "POST",
      headers: { "x-actor-user-id": "user_owner" },
    }
  );
  assert.equal(response.status, 201);
  const result = (await response.json()) as {
    templateId: string;
    rooms: Array<{ name: string; templateId: string | null }>;
    resourcesBound: boolean;
    agentSessionsCreated: boolean;
    permissionsGranted: boolean;
  };
  assert.equal(result.templateId, "software-development@1");
  assert.deepEqual(result.rooms.map((room) => room.name), [
    "Development",
    "Test and Review",
    "Bug Fix",
  ]);
  assert.ok(result.rooms.every((room) => room.templateId === "software-development@1"));
  assert.equal(result.resourcesBound, false);
  assert.equal(result.agentSessionsCreated, false);
  assert.equal(result.permissionsGranted, false);
});

test("room template instantiation requires workspace membership", async () => {
  const response = await fetch(
    `${baseUrl}/api/workspaces/ws_default/room-templates/software-development/instantiate`,
    {
      method: "POST",
      headers: { "x-actor-user-id": "uninvited_user" },
    }
  );
  assert.equal(response.status, 403);
});

test("malformed JSON returns 400 instead of an internal server error", async () => {
  const response = await fetch(`${baseUrl}/api/workspaces`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-actor-user-id": "user_owner",
    },
    body: "{",
  });
  assert.equal(response.status, 400);
});

test("oversized JSON returns 413", async () => {
  const response = await fetch(`${baseUrl}/api/workspaces`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-actor-user-id": "user_owner",
    },
    body: JSON.stringify({ payload: "x".repeat(300 * 1024) }),
  });
  assert.equal(response.status, 413);
});


test("native desktop observation stays disabled until explicitly enabled", async () => {
  const response = await fetch(`${baseUrl}/api/desktop/targets`);
  assert.equal(response.status, 503);
  const payload = (await response.json()) as { error: string };
  assert.match(payload.error, /UAP_TOUCHPOINT_ENABLED=true/);
});

test("MCP tool execution is denied until the agent session has an exact room grant", async () => {
  const headers = { "x-actor-user-id": "user_owner", "content-type": "application/json" };
  let serverId = "";
  try {
    const registerResponse = await fetch(`${baseUrl}/api/rooms/room_default/mcp/servers`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Fake MCP server",
        command: process.execPath,
        args: [fakeMcpServerPath],
      }),
    });
    assert.equal(registerResponse.status, 201);
    const registered = (await registerResponse.json()) as {
      server: { serverId: string; state: string; toolCount: number };
    };
    serverId = registered.server.serverId;
    assert.equal(registered.server.state, "connected");
    assert.equal(registered.server.toolCount, 3);

    const session = store.createAgentSession(
      "room_default",
      "user_owner",
      "test",
      "MCP permission test"
    );
    store.updateAgentSessionStatus(session.sessionId, "user_owner", SessionStatus.CONNECTING);
    store.updateAgentSessionStatus(session.sessionId, "user_owner", SessionStatus.READY);

    const callUrl = `${baseUrl}/api/rooms/room_default/mcp/servers/${serverId}/tools/echo/call`;
    const callBody = { sessionId: session.sessionId, arguments: { text: "permissioned" } };
    const denied = await fetch(callUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(callBody),
    });
    assert.equal(denied.status, 403);

    const grantResponse = await fetch(`${baseUrl}/api/rooms/room_default/grants`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        principalType: "session",
        principalId: session.sessionId,
        resourceType: "mcp_tool",
        resourceId: `${serverId}:echo`,
        operation: "call",
        effect: "allow",
      }),
    });
    assert.equal(grantResponse.status, 201);

    const allowed = await fetch(callUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(callBody),
    });
    assert.equal(allowed.status, 200);
    const outcome = (await allowed.json()) as {
      action: { status: string };
      result: { content: Array<{ text: string }> };
      verified: boolean;
    };
    assert.equal(outcome.action.status, "unverified");
    assert.equal(outcome.result.content[0]?.text, "echo: permissioned");
    assert.equal(outcome.verified, false);
  } finally {
    if (serverId) {
      await fetch(`${baseUrl}/api/rooms/room_default/mcp/servers/${serverId}`, {
        method: "DELETE",
        headers,
      });
    }
  }
});

test("MCP server registration is restricted to the room owner", async () => {
  const response = await fetch(`${baseUrl}/api/rooms/room_default/mcp/servers`, {
    method: "POST",
    headers: {
      "x-actor-user-id": "not_a_room_owner",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "Should be denied",
      command: process.execPath,
      args: [fakeMcpServerPath],
    }),
  });
  assert.equal(response.status, 403);
});
