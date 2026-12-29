import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { test } from "node:test";
import { createStructuralContextClient } from "../environment/context-client.js";
import { CoordinateSpace } from "../environment/coordinates.js";
import { AdapterHealth } from "../environment/registry.js";

const token = "A".repeat(43);
const auth = { kind: "bearer", token } as const;
const id = "chromium-cdp-browser";
const timestamp = "2026-12-28T12:00:00.000Z";
const registration = {
  descriptor: {
    adapterId: id, displayName: "Chromium Accessibility Observer", version: "0.4.0",
    supportedSpaces: ["viewport", "custom-PRIVATE"],
    capabilities: ["observe.accessibility-tree", "action.click", "observe.PRIVATE"],
    metadata: { url: "https://PRIVATE.invalid", token },
  },
  registeredAt: timestamp,
  health: "healthy", lastHealthCheckAt: timestamp, healthMessage: "PRIVATE " + token,
};
const unknown = { descriptor: { adapterId: "private-host-PRIVATE", metadata: { token } } };

async function serve(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listener failed");
  return {
    origin: "http://localhost:" + address.port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test("discovery uses one fixed read-only GET and only returns allowlisted registry fields", async () => {
  const calls: string[] = [];
  const host = await serve((req, res) => {
    calls.push(req.method + " " + req.url);
    assert.equal(req.headers.authorization, "Bearer " + token);
    assert.equal(req.headers["content-length"], undefined);
    req.on("data", () => assert.fail("Discovery must not send a body"));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ adapters: [unknown, registration], privateTargetId: "PRIVATE" }));
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth });
    const result = await client.discoverAdapters();
    assert.deepEqual(result, [{
      descriptor: { adapterId: id, displayName: "Chromium Accessibility Observer", version: "0.4.0",
        supportedSpaces: [CoordinateSpace.VIEWPORT], capabilities: ["observe.accessibility-tree"] },
      registered: true, reportedHealth: { status: AdapterHealth.HEALTHY, checkedAt: timestamp },
      availability: "not_probed",
    }]);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|action\.click|A{43}|url/);
    assert.deepEqual(calls, ["GET /api/adapters"]);
  } finally { await host.close(); }
});

test("discovery rejects malformed, contradictory or duplicate known entries and limits envelope size", async () => {
  const malformed = [
    null, {}, { adapters: null }, { adapters: [null] }, { adapters: [registration, registration] },
    { adapters: [{ ...registration, health: "available" }] },
    { adapters: [{ ...registration, lastHealthCheckAt: null }] },
    { adapters: [{ ...registration, lastHealthCheckAt: "2026-02-31T12:00:00.000Z" }] },
    { adapters: [{ ...registration, descriptor: { ...registration.descriptor, version: token } }] },
    { adapters: [{ ...registration, descriptor: { ...registration.descriptor, displayName: "PRIVATE" } }] },
    { adapters: [{ ...registration, descriptor: { ...registration.descriptor, capabilities: ["observe.accessibility-tree", "observe.accessibility-tree"] } }] },
    { adapters: [{ ...registration, descriptor: { ...registration.descriptor, supportedSpaces: ["viewport", 42] } }] },
    { adapters: Array.from({ length: 257 }, (_, i) => ({ descriptor: { adapterId: "test" + i } })) },
  ];
  let index = 0;
  const host = await serve((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(malformed[index++]));
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth });
    for (const _ of malformed) await assert.rejects(client.discoverAdapters(), { code: "invalid_response" });
  } finally { await host.close(); }
});

test("discovery does not redirect or leak error body, and honors body limit, abort, timeout", async () => {
  let index = 0;
  const host = await serve((req, res) => {
    assert.equal(req.url, "/api/adapters");
    res.setHeader("Content-Type", "application/json");
    switch (index++) {
      case 0: res.writeHead(307, { Location: "/private-redirect" }); res.end(); break;
      case 1: res.writeHead(403); res.end("PRIVATE " + token); break;
      case 2: res.end(JSON.stringify({ adapters: [], private: "x".repeat(2048) })); break;
      default: res.write("{"); break;
    }
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth, maxResponseBytes: 1024, timeoutMs: 300 });
    await assert.rejects(client.discoverAdapters(), { code: "http_error", status: 307 });
    await assert.rejects(client.discoverAdapters(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE|A{43}/);
      return true;
    });
    await assert.rejects(client.discoverAdapters(), { code: "response_too_large" });
    await assert.rejects(client.discoverAdapters(), { code: "timeout" });
    const controller = new AbortController();
    controller.abort("PRIVATE");
    await assert.rejects(client.discoverAdapters({ signal: controller.signal }), { code: "aborted" });
    assert.equal(index, 4);
  } finally { await host.close(); }
});

test("actual runtime GET /api/adapters owner gate, registration health and no target probe", async () => {
  process.env.NODE_ENV = "test";
  delete process.env.UAP_LOCAL_AUTH_JSON;
  process.env.UAP_TOUCHPOINT_ENABLED = "true";
  const { app, registry } = await import("../server.js");
  const host = await serve(app);
  try {
    const owner = createStructuralContextClient({ origin: host.origin, auth: { kind: "development", actorId: "user_owner" } });
    const guest = createStructuralContextClient({ origin: host.origin, auth: { kind: "development", actorId: "not_owner" } });
    const adapter = registry.getAdapter(id);
    let observeCalls = 0;
    adapter.observe = async () => { observeCalls++; throw new Error("Do not probe"); };
    const before = await owner.discoverAdapters();
    assert.deepEqual(before.map(a => [a.descriptor.adapterId, a.reportedHealth.status, a.availability]), [
      [id, AdapterHealth.UNKNOWN, "not_probed"],
      ["touchpoint-native-desktop", AdapterHealth.UNKNOWN, "not_probed"],
    ]);
    registry.reportHealth(id, AdapterHealth.UNHEALTHY, { message: "PRIVATE localhost:9222 " + token, checkedAt: timestamp });
    const after = await owner.discoverAdapters();
    assert.deepEqual(after[0].reportedHealth, { status: AdapterHealth.UNHEALTHY, checkedAt: timestamp });
    assert.equal(after[0].availability, "not_probed");
    assert.doesNotMatch(JSON.stringify(after), /PRIVATE|9222|A{43}|github\.com/);
    assert.equal(observeCalls, 0);
    await assert.rejects(guest.discoverAdapters(), { code: "http_error", status: 403 });
    assert.equal((await fetch(host.origin + "/api/adapters")).status, 401);
  } finally { await host.close(); }
});
