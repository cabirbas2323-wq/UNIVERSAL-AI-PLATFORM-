import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

async function waitFor<T>(poll: () => T | undefined, timeout = 5000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = poll();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error("Timed out waiting for test runtime.");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test("SIGTERM preserves an in-flight MCP outcome; replay and client forgery never execute or finalize it", {
  skip: process.platform === "win32" ? "POSIX signal regression; Windows requires a separate integration test." : false,
  timeout: 15000,
}, async () => {
  const directory = mkdtempSync(join(tmpdir(), "uap-shutdown-"));
  const database = join(directory, "demo.sqlite");
  const fixture = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
  const serverPath = fileURLToPath(new URL("../server.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", serverPath], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      NODE_ENV: "development", HOST: "127.0.0.1", PORT: "0",
      UAP_ENABLE_INSECURE_DEV_AUTH: "true", UAP_DB_PATH: database,
      UAP_WORKSPACE_ROOT: join(directory, "workspaces"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", data => { stdout += String(data); });
  child.stderr.on("data", data => { stderr += String(data); });
  try {
    const port = await waitFor(() => /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)?.[1]);
    const base = "http://127.0.0.1:" + port + "/api";
    const headers = { "content-type": "application/json", "x-actor-user-id": "user_owner" };
    async function json(method: string, path: string, body: unknown, expected: number) {
      const response = await fetch(base + path, {
        method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, expected, await response.clone().text());
      return response.json();
    }
    const registered = await json("POST", "/rooms/room_default/mcp/servers", {
      name: "shutdown fake", command: process.execPath, args: [fixture],
    }, 201);
    const { serverId, workingDirectory } = registered.server;
    const { session } = await json("POST", "/rooms/room_default/sessions", {
      provider: "mock", label: "shutdown regression",
    }, 201);
    for (const status of ["connecting", "ready"]) {
      await json("PATCH", "/sessions/" + session.sessionId + "/status", { status }, 200);
    }
    await json("POST", "/rooms/room_default/grants", {
      principalType: "session", principalId: session.sessionId,
      resourceType: "mcp_tool", resourceId: serverId + ":echo",
      operation: "call", effect: "allow",
    }, 201);
    const pending = fetch(base + "/rooms/room_default/mcp/servers/" + serverId + "/tools/echo/call", {
      method: "POST", headers, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ sessionId: session.sessionId, arguments: { text: "hold-open" },
        idempotencyKey: "shutdown-regression" }),
    }).then(async response => ({ status: response.status, body: await response.text() }),
      error => ({ status: 0, body: String(error) }));
    await waitFor(() => existsSync(join(workingDirectory, "hold-open.started")) ? true : undefined);
    const replay = await json("POST", "/rooms/room_default/mcp/servers/" + serverId + "/tools/echo/call", {
      sessionId: session.sessionId, arguments: { text: "hold-open" }, idempotencyKey: "shutdown-regression",
    }, 409);
    assert.equal(replay.replayed, true);
    assert.equal(replay.action.status, "running");
    await json("POST", "/actions/" + replay.action.actionId + "/finish", {
      status: "succeeded", evidenceRef: "fake:evidence",
    }, 403);
    assert.equal(readFileSync(join(workingDirectory, "hold-open.started"), "utf8"), "started\n");
    child.kill("SIGTERM");
    const exit = await Promise.race([exited, new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error("Server did not drain within 7 seconds.")), 7000);
      timer.unref();
    })]);
    assert.equal(exit[0], 0, stderr);
    assert.notEqual((await pending).status, 200);
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      const action = db.prepare("SELECT status, error_code FROM action_records WHERE idempotency_key = ?").get("shutdown-regression");
      assert.equal(action?.status, "unverified");
      assert.equal(action?.error_code, "mcp_outcome_unknown");
    } finally {
      db.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exited.catch(() => undefined);
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
