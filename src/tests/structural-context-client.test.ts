import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
    eventSummary: { coverage: "sample_only", truncated: false, counts: [], sourceRevision: null,
      sourceContinuity: "unknown", eventOrder: "unknown", sequenceGap: "unknown", staleEvents: false, duplicateEvents: false },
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

test("client rejects contradictory delta history and impossible bounded event summaries", async () => {
  const current = { observationId: "new", capturedAt: "2026-12-28T00:02:00.000Z" };
  const previous = { observationId: "old", capturedAt: "2026-12-28T00:00:00.000Z" };
  const delta = {
    schemaVersion: 1, ...scope, previous, current,
    coverage: "bounded_or_unknown",
    pageOriginChanged: false, documentBoundaryChanged: false, worldBoundaryChanged: false,
    changes: [{ subject: "element", id: "chosen", kind: "changed", fields: ["bounds"] }],
    outputTruncated: false, windowStateChanged: ["windowActive"],
  };
  const events = { coverage: "sample_only", truncated: false, counts: [{ kind: "entity_moved", count: 32 }],
    sourceRevision: 2, sourceContinuity: "continuous", eventOrder: "ordered", sequenceGap: "none_observed",
    staleEvents: false, duplicateEvents: false };
  const valid = { schemaVersion: 1, observation: current, delta, diagnoses: [], sampleSequence: 2, eventSummary: events };
  const cases = [
    { ...valid, sampleSequence: 1 },
    { ...valid, delta: null },
    { ...valid, delta: { ...delta, previous: current } },
    { ...valid, delta: { ...delta, previous: { ...previous, capturedAt: "2026-12-28T00:03:00.000Z" } } },
    { ...valid, delta: { ...delta, documentBoundaryChanged: true } },
    { ...valid, delta: { ...delta, windowStateChanged: ["windowActive", "windowActive"] } },
    { ...valid, delta: { ...delta, changes: [...delta.changes, ...delta.changes] } },
    { ...valid, delta: { ...delta, changes: [{ ...delta.changes[0], fields: [] }] } },
    { ...valid, delta: { ...delta, changes: [{ ...delta.changes[0], fields: ["bounds", "bounds"] }] } },
    { ...valid, delta: { ...delta, changes: [{ ...delta.changes[0], kind: "first_observed" }] } },
    { ...valid, delta: { ...delta, outputTruncated: true } },
    { ...valid, eventSummary: { ...events, counts: [...events.counts, ...events.counts] } },
    { ...valid, eventSummary: { ...events, counts: [{ kind: "page_loaded", count: 225 }, ...events.counts] } },
    { ...valid, eventSummary: { ...events, gap: "lookback_exceeded" } },
    { ...valid, eventSummary: { ...events, sequenceGap: "detected" } },
    { ...valid, eventSummary: { ...events, eventOrder: "reordered" } },
    { ...valid, delta: { ...delta, previous: { ...previous, capturedAt: "2026-12-27T23:59:59.999Z" } } },
    { ...valid, delta: null, sampleSequence: 1, eventSummary: { ...events, gap: "lookback_exceeded" } },
  ];
  let response: unknown = valid;
  const host = await serve((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ context: response }));
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth });
    for (const bad of cases) {
      response = bad;
      await assert.rejects(client.observe(scope), { code: "invalid_response" });
    }
    response = valid;
    assert.deepEqual(await client.observe(scope), valid);
    response = { ...valid, delta: { ...delta, previous: { ...previous, capturedAt: "2026-12-27T23:59:59.999Z" } },
      eventSummary: { ...events, gap: "lookback_exceeded" } };
    assert.equal((await client.observe(scope)).eventSummary.gap, "lookback_exceeded");
  } finally { await host.close(); }
});

test("explicit typed local target enumeration uses only fixed owner routes, never observes or follows the origin", async () => {
  const visits: string[] = [];
  const host = await serve((req, res) => {
    visits.push(req.method + " " + req.url);
    assert.equal(req.headers.authorization, "Bearer " + auth.token);
    assert.equal(req.headers["cache-control"], "no-store");
    assert.equal(req.headers["content-length"], undefined);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/browser/targets") res.end(JSON.stringify({ targets: [
      { environmentId: "opaque-1", pageOrigin: "https://example.invalid" },
    ] }));
    else if (req.url === "/api/desktop/targets") res.end(JSON.stringify({ targets: [
      { environmentId: "uia:fixture" },
    ] }));
    else assert.fail("Unexpected target route");
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth });
    assert.deepEqual(visits, []);
    await assert.rejects(client.listLocalTargets("game-state-3d" as never), { code: "invalid_input" });
    await assert.rejects(client.listLocalTargets("../observe" as never), { code: "invalid_input" });
    assert.deepEqual(visits, []);
    assert.deepEqual(await client.listLocalTargets("chromium-cdp-browser"), [
      { adapterId: "chromium-cdp-browser", environmentId: "opaque-1", pageOrigin: "https://example.invalid" },
    ]);
    assert.deepEqual(await client.listLocalTargets("touchpoint-native-desktop"), [
      { adapterId: "touchpoint-native-desktop", environmentId: "uia:fixture" },
    ]);
    assert.deepEqual(visits, ["GET /api/browser/targets", "GET /api/desktop/targets"]);
  } finally { await host.close(); }
});

test("local target SDK rejects ambiguous lists, raw private fields, credentials, non-origin URL and unauthorized response", async () => {
  const browser = { environmentId: "opaque", pageOrigin: "https://example.invalid" };
  const invalid = [
    { targets: [browser, browser] },
    { targets: [{ ...browser, title: "private" }] },
    { targets: [{ ...browser, environmentId: "opaque\n" }] },
    { targets: [{ ...browser, pageOrigin: "https://example.invalid/path?secret=x" }] },
    { targets: [{ ...browser, pageOrigin: "https://user:secret@example.invalid" }] },
    { targets: [{ ...browser, pageOrigin: "file://local" }] },
    { targets: [{ ...browser, pageOrigin: "https://" + auth.token.toLowerCase() + ".example.invalid" }] },
    { targets: [{ ...browser, environmentId: auth.token }] },
    { targets: [{ ...browser, environmentId:createHash("sha256").update(auth.token).digest("hex") }] },
    '{"targets":[{"environmentId":"old","environmentId":"replacement","pageOrigin":"https://example.invalid"}]}',
    '{"targets":[],"targets":[{"environmentId":"opaque","pageOrigin":"https://example.invalid"}]}',
    { targets: Array.from({ length: 513 }, (_, n) => ({ ...browser, environmentId: "x" + n })) },
  ];
  let index = 0,desktopIndex=0;
  const host = await serve((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/desktop/targets") {
      const entry=desktopIndex++===0?{environmentId:"window",title:"private"}:{environmentId:"window\u202e"};
      res.end(JSON.stringify({ targets:[entry] }));
    } else if (index < invalid.length) {
      const body=invalid[index++];res.end(typeof body==="string"?body:JSON.stringify(body));
    } else if(index++===invalid.length) {
      res.statusCode=201;res.end(JSON.stringify({targets:[browser]}));
    } else { res.writeHead(403); res.end(JSON.stringify({ error: "private secret" })); }
  });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth });
    for (const _ of invalid) await assert.rejects(client.listLocalTargets("chromium-cdp-browser"), { code: "invalid_response" });
    await assert.rejects(client.listLocalTargets("touchpoint-native-desktop"), { code: "invalid_response" });
    await assert.rejects(client.listLocalTargets("touchpoint-native-desktop"), { code: "invalid_response" });
    await assert.rejects(client.listLocalTargets("chromium-cdp-browser"), { code: "invalid_response" });
    await assert.rejects(client.listLocalTargets("chromium-cdp-browser"), { code: "http_error", status: 403 });
  } finally { await host.close(); }
});

test("typed element catalog rejects unrequested, unscoped, reordered or credential-bearing responses", async () => {
  const observation = { observationId: "catalog-o", capturedAt: "2026-12-28T00:00:00.000Z" };
  const projection = {
    ...scope, observation, observedCount: 3, coverage: "bounded_or_unknown",
    outputTruncated: true, entries: [
      { elementId: "a", role: "button", visible: null, enabled: true },
      { elementId: "b", role: "other", visible: false, enabled: null },
    ],
  };
  const context = {
    schemaVersion: 1, observation, delta: null, diagnoses: [], sampleSequence: 1,
    eventSummary: { coverage: "sample_only", truncated: false, counts: [], sourceRevision: null,
      sourceContinuity: "unknown", eventOrder: "unknown", sequenceGap: "unknown", staleEvents: false, duplicateEvents: false },
    elementCatalog: projection,
  };
  let text = "", statusCode = 200, calls = 0;
  const host = await serve((_req, res) => { calls++; res.writeHead(statusCode, { "Content-Type": "application/json" }); res.end(text); });
  const replace = (change: Record<string, unknown>) => JSON.stringify({ context: { ...context, elementCatalog: { ...projection, ...change } } });
  try {
    const client = createStructuralContextClient({ origin: host.origin, auth });
    for (const badLimit of [0, -1, 257, 1.1, "2", null, true]) {
      await assert.rejects(client.observe({ ...scope, elementCatalogLimit: badLimit } as never), { code: "invalid_input" });
    }
    assert.equal(calls, 0);
    const request = { ...scope, elementCatalogLimit: 2, deltaElementIds: [] };
    text = JSON.stringify({ context });
    await assert.rejects(client.observe(scope), { code: "invalid_response" }, "unsolicited catalog");
    const good = await client.observe(request);
    assert.deepEqual(good.elementCatalog, projection);
    statusCode = 206;
    await assert.rejects(client.observe(request), { code: "invalid_response" }, "partial HTTP success");
    statusCode = 200;

    const invalid = [
      replace({ adapterId: "different" }),
      replace({ environmentId: "different" }),
      replace({ observation: { ...observation, observationId: "wrong" } }),
      replace({ observedCount: 1 }),
      replace({ observedCount: 5_001 }),
      replace({ observedCount: 3.5 }),
      replace({ outputTruncated: false }),
      replace({ coverage: "complete_environment" }),
      replace({ entries: projection.entries.slice(0, 1) }),
      replace({ entries: [...projection.entries, { ...projection.entries[0], elementId: "c" }] }),
      replace({ entries: [...projection.entries].reverse() }),
      replace({ entries: [projection.entries[0], { ...projection.entries[1], elementId: "a" }] }),
      replace({ entries: [projection.entries[0], { ...projection.entries[1], elementId: "b\u202e" }] }),
      replace({ entries: [projection.entries[0], { ...projection.entries[1], role: "private role" }] }),
      replace({ entries: [projection.entries[0], { ...projection.entries[1], label: "raw private" }] }),
      replace({ entries: [projection.entries[0], { ...projection.entries[1], visible: "true" }] }),
      replace({ entries: [projection.entries[0], { ...projection.entries[1], elementId: "z-" + auth.token.toLowerCase() }] }),
      replace({ entries: [projection.entries[0], { ...projection.entries[1], elementId: "z-" + createHash("sha256").update(auth.token).digest("hex") }] }),
      JSON.stringify({ context: { ...context, elementCatalog: undefined } }),
      JSON.stringify({ context }).replace('"observedCount":3', '"observedCount":999,"observedCount":3'),
      JSON.stringify({ context }).replace('"role":"button"', '"role":"private","r\\u006fle":"button"'),
    ];
    for (const bad of invalid) {
      text = bad;
      await assert.rejects(client.observe(request), { code: "invalid_response" });
    }
    // Contradictory same-sample evidence must never leave the SDK.
    const complete = { ...projection, observedCount: 2, outputTruncated: false };
    for (const [id, presence] of [["a", "not_observed"], ["outside", "observed"]]) {
      text = JSON.stringify({ context: { ...context, elementCatalog: complete,
        geometry: [{ elementId: id, presence, local2D: null, world3D: null }] } });
      await assert.rejects(client.observe({ ...request, geometryElementIds: [id] }), { code: "invalid_response" });
    }
    text = JSON.stringify({ context: { ...context, elementCatalog: complete, diagnoses: [{
      schemaVersion: 1, elementId: "a", observation,
      findings: [{ code: "not_observed", basis: "reported", observation, evidence: [] }],
    }] } });
    await assert.rejects(client.observe({ ...request, diagnoseElementIds: ["a"] }), { code: "invalid_response" });
    text = JSON.stringify({ context: { ...context, elementCatalog: complete, sampleSequence: 2, delta: {
      schemaVersion: 1, ...scope, previous: { ...observation, observationId: "previous" }, current: observation,
      coverage: "bounded_or_unknown", pageOriginChanged: false, documentBoundaryChanged: false,
      worldBoundaryChanged: false, changes: [{ subject: "element", id: "a", kind: "no_longer_observed", fields: [] }],
      outputTruncated: false, windowStateChanged: [],
    } } });
    await assert.rejects(client.observe({ ...request, deltaElementIds: ["a"] }), { code: "invalid_response" });
    // Honest empty bounded sample is not a complete or nonexistent environment.
    text = replace({ observedCount: 0, outputTruncated: false, entries: [] });
    const empty = await client.observe(request);
    assert.equal(empty.elementCatalog?.observedCount, 0);
  } finally { await host.close(); }
});
