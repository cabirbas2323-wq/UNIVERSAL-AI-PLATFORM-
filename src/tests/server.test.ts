import assert from "node:assert/strict";
import { after, test } from "node:test";

process.env.NODE_ENV = "test";

const { app, assertRuntimeConfiguration } = await import("../server.js");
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
