import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { test } from "node:test";
import { createStructuralContextClient, StructuralContextClientError } from "../environment/context-client.js";

const auth = { kind: "bearer", token: "A".repeat(43) } as const;
const scope = { adapterId: "local-adapter", environmentId: "window" };

async function serve(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    origin: "http://localhost:" + address.port,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test("client requires explicit local origin and exactly one recognized auth mode", async () => {
  for (const origin of ["http://example.test", "http://127.0.0.1.evil.test", "http://127.1",
    "http://0177.0.0.1", "http://localhost@127.0.0.1", "http://localhost/path", "http://localhost?x=1",
    "http://localhost/#x", "http://localhost:65536"]) {
    assert.throws(() => createStructuralContextClient({ origin, auth }), { code: "invalid_input" });
  }
  const origin = "http://127.0.0.1:1";
  assert.throws(() => createStructuralContextClient({ origin, auth: { kind: "bearer", token: "short" } }),
    { code: "invalid_input" });
  const client = createStructuralContextClient({ origin, auth });
  await assert.rejects(client.observe({ ...scope, deltaElementIds: ["same", "same"] }), { code: "invalid_input" });
});

test("client leaves redirects untouched and never exposes server error text or bearer credentials", async () => {
  let redirected = 0;
  const host = await serve((req, res) => {
    if (req.url === "/redirect-destination") {
      redirected++;
      res.end();
      return;
    }
    if (req.url?.endsWith("/observe")) {
      res.writeHead(307, { Location: "/redirect-destination", "Content-Type": "application/json" });
    } else {
      res.writeHead(403, { "Content-Type": "application/json" });
    }
    res.end(JSON.stringify({ error: "server-private " + req.headers.authorization }));
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth });
    await assert.rejects(client.observe(scope), { code: "http_error", status: 307 });
    await assert.rejects(client.reset(scope), (error: unknown) => {
      assert.ok(error instanceof StructuralContextClientError);
      assert.equal(error.status, 403);
      assert.doesNotMatch(String(error) + JSON.stringify(error), /server-private|Bearer|A{43}/);
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(redirected, 0);
  } finally {
    await host.close();
  }
});

test("client rejects malformed, unscoped, credential-bearing and oversized JSON responses", async () => {
  const sample = { observationId: "o1", capturedAt: "2026-12-28T00:00:00.000Z" };
  const context = {
    schemaVersion: 1, observation: sample, delta: null, diagnoses: [], sampleSequence: 1,
    eventSummary: { coverage: "sample_only", truncated: false, counts: [] },
  };
  let mode = 0;
  const host = await serve((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    switch (mode++) {
      case 0: res.end("{"); break;
      case 1: res.end(JSON.stringify({ context: { ...context, sampleSequence: 0 } })); break;
      case 2: res.end(JSON.stringify({ context: { ...context, raw: "private" } })); break;
      case 3: res.end(JSON.stringify({ context: { ...context, observation: { ...sample, observationId: auth.token } } })); break;
      case 4: res.end(JSON.stringify({ context: { ...context, geometry: [
        { elementId: "unrequested", presence: "observed", local2D: null, world3D: null },
      ] } })); break;
      case 5: res.end(JSON.stringify({ context: { ...context, sampleSequence: 2, delta: {
        schemaVersion: 1, ...scope, previous: { ...sample, observationId: "older" }, current: sample,
        coverage: "bounded_or_unknown", pageOriginChanged: false, documentBoundaryChanged: false,
        worldBoundaryChanged: false, changes: [{ subject: "element", id: "unrequested", kind: "changed", fields: ["bounds"] }],
        outputTruncated: false, windowStateChanged: [],
      } } })); break;
      case 6: res.writeHead(200, { "Content-Length": 2_048 }); res.end("x".repeat(2_048)); break;
      default: res.write("x".repeat(700)); res.end("y".repeat(700)); break;
    }
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth, maxResponseBytes: 1_024 });
    for (let i = 0; i < 5; i++) await assert.rejects(client.observe(scope), { code: "invalid_response" });
    await assert.rejects(client.observe({ ...scope, deltaElementIds: ["selected"] }), { code: "invalid_response" });
    for (let i = 0; i < 2; i++) await assert.rejects(client.observe(scope), { code: "response_too_large" });
  } finally {
    await host.close();
  }
});

test("client applies abort and timeout even while waiting for response bytes", async () => {
  let received = 0;
  let notify = () => {};
  const started = new Promise<void>(resolve => { notify = resolve; });
  const host = await serve((_req, res) => {
    received++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write("{");
    notify();
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth, timeoutMs: 2_000 });
    const controller = new AbortController();
    const pending = client.observe(scope, { signal: controller.signal });
    await started;
    controller.abort("private abort reason");
    await assert.rejects(pending, { code: "aborted" });
    await assert.rejects(client.observe(scope, { signal: controller.signal }), { code: "aborted" });
    assert.equal(received, 1);
    const quick = createStructuralContextClient({ origin: host.origin, auth, timeoutMs: 25 });
    await assert.rejects(quick.observe(scope), { code: "timeout" });
  } finally {
    await host.close();
  }
});
