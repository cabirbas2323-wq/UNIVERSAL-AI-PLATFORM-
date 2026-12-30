import assert from "node:assert/strict";
import { test } from "node:test";
import { createStructuralContextClient } from "../environment/context-client.js";
import express, { type Request, type Response, type NextFunction } from "express";
import { registerStructuralContextRoutes, type StructuralContextApiOptions } from "../environment/context-api.js";
import { CoordinateFrame, CoordinateSpace } from "../environment/coordinates.js";
import type { EnvironmentObservation, ObservationRequest, ReadOnlyEnvironmentAdapter } from "../environment/models.js";
import { AccessDeniedError, NotFoundError, PlatformError } from "../platform/models.js";

function delay(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function sample(request: ObservationRequest, serial: number): EnvironmentObservation {
  return {
    observationId: "o-" + serial, environmentId: request.environmentId,
    adapterId: "fake-structural", capturedAt: new Date(1_700_000_000_000 + serial).toISOString(),
    frames: [new CoordinateFrame({ frameId: "viewport", space: CoordinateSpace.VIEWPORT, width: 800, height: 600 })],
    elements: [{
      elementId: "node", role: "button", frameId: "viewport", visible: true,
      label: "Private test title", attributes: { secret: "raw attributes" },
      bounds: { x: serial * 10, y: 0, width: 25, height: 25 },
    }],
    events: [{ eventId: "e", eventType: "private event", occurredAt: new Date().toISOString(), schemaVersion: 1,
      payload: { secret: "raw event" } }],
    evidence: [],
    metadata: { elementsTruncated: false, pageTitle: "Private page title", pageOrigin: "https://internal.test",
      arbitrary: "raw metadata" },
  };
}
async function fixture(options: Partial<StructuralContextApiOptions> = {}) {
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  const owners = new Set(["owner", "owner2"]);
  const calls: ObservationRequest[] = [];
  let observe = async (req: ObservationRequest, serial: number) => sample(req, serial);
  const adapter: ReadOnlyEnvironmentAdapter = {
    descriptor: { adapterId: "fake-structural", displayName: "Fake structure", version: "1", supportedSpaces: [CoordinateSpace.VIEWPORT],
      capabilities: ["observe.structural"], metadata: {} },
    async observe(req) { calls.push(req); return observe(req, calls.length); },
  };
  let available = true;
  const unavailableActors = new Set<string>();
  let selectedAdapter = adapter;
  const control = registerStructuralContextRoutes(app, {
    authorizeOwner(req) {
      const actor = req.header("x-actor-user-id");
      if (!actor) throw new PlatformError("Explicit actor required", 401);
      if (!owners.has(actor)) throw new AccessDeniedError("Workspace owner required");
      return actor;
    },
    resolveAdapter(adapterId, actor) {
      if (!available || unavailableActors.has(actor) || adapterId !== adapter.descriptor.adapterId) throw new NotFoundError("Unknown structural adapter");
      return selectedAdapter;
    },
    ...options,
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err instanceof PlatformError ? err.statusCode : 400).json({ error: err instanceof Error ? err.message : "error" });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Unexpected test listener address");
  const base = "http://127.0.0.1:" + addr.port;
  function send(route: "observe" | "reset", body: unknown, actor?: string) {
    return fetch(base + "/api/environment/context/" + route, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...(actor ? { "x-actor-user-id": actor } : {}) },
    });
  }
  async function close() {
    control.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  return { origin: base, send, close, owners, calls, control, setObserve(fn: typeof observe) { observe = fn; }, disable(actor?: string) { if (actor) unavailableActors.add(actor); else available = false; },
    enable(actor?: string) { if (actor) unavailableActors.delete(actor); else available = true; },
    replaceAdapter() { selectedAdapter = { ...adapter }; }, restoreAdapter() { selectedAdapter = adapter; } };
}
const scope = { adapterId: "fake-structural", environmentId: "tab" };
const requestBody = { ...scope, diagnoseElementIds: ["node"] };

test("owner-only structural context HTTP endpoints deny anonymous and outsider requests without adapter calls", async () => {
  const f = await fixture();
  try {
    for (const route of ["observe", "reset"] as const) {
      const body = route === "observe" ? requestBody : scope;
      assert.equal((await f.send(route, body)).status, 401);
      assert.equal((await f.send(route, body, "guest")).status, 403);
    }
    assert.deepEqual(f.calls, []);
  } finally { await f.close(); }
});
test("HTTP observation passes only structural flags and returns delta and diagnosis with no raw data", async () => {
  const f = await fixture();
  try {
    const first = await f.send("observe", requestBody, "owner");
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "no-store");
    const initial = await first.json();
    assert.equal(initial.context.delta, null);
    assert.equal(initial.context.diagnoses[0].findings[0].code, "inside_frame");
    const second = await f.send("observe", requestBody, "owner");
    const body = await second.json();
    assert.equal(body.context.delta.previous.observationId, "o-1");
    assert.deepEqual(body.context.delta.changes, [{ subject: "element", id: "node", kind: "changed", fields: ["bounds"] }]);
    assert.doesNotMatch(JSON.stringify([initial, body]), /private|raw|secret|internal.test/i);
    assert.deepEqual(f.calls, Array.from({ length: 2 }, () => ({
      environmentId: "tab", requestedBy: "owner", includeVisualEvidence: false,
      includeLabels: false, includePageTitle: false,
    })));
  } finally { await f.close(); }
});
test("HTTP validation rejects extra flags, missing scope, malformed IDs, excessive/duplicate diagnosis targets before observing", async () => {
  const f = await fixture();
  try {
    for (const body of [null, [], {}, { ...scope, environmentId: "" }, { ...scope, adapterId: "x".repeat(513) },
      { ...scope, environmentId: "tab\nother" }, { ...scope, includeLabels: false }, { ...scope, includeVisualEvidence: true },
      { ...scope, requestedBy: "owner2" }, { ...scope, diagnoseElementIds: ["node", "node"] },
      { ...scope, diagnoseElementIds: Array.from({ length: 65 }, (_, i) => String(i)) },
      { ...scope, diagnoseElementIds: [42] }, { ...scope, diagnoseElementIds: "node" }]) {
      assert.equal((await f.send("observe", body, "owner")).status, 400);
    }
    assert.equal((await f.send("reset", requestBody, "owner")).status, 400);
    assert.equal((await f.send("observe", { ...scope, adapterId: "missing" }, "owner")).status, 404);
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});
test("contexts are isolated by actor and target, and reset affects only the exact scope", async () => {
  const f = await fixture();
  try {
    assert.equal((await (await f.send("observe", scope, "owner")).json()).context.delta, null);
    assert.equal((await (await f.send("observe", scope, "owner2")).json()).context.delta, null);
    assert.equal((await (await f.send("observe", { ...scope, environmentId: "tab2" }, "owner")).json()).context.delta, null);
    assert.equal((await (await f.send("reset", scope, "owner2")).json()).reset, true);
    assert.equal((await (await f.send("observe", scope, "owner")).json()).context.delta.previous.observationId, "o-1");
    assert.equal((await (await f.send("observe", scope, "owner2")).json()).context.delta, null);
    assert.equal((await (await f.send("observe", { ...scope, environmentId: "tab2" }, "owner")).json()).context.delta.previous.observationId, "o-3");
  } finally { await f.close(); }
});
test("in-flight overlap returns conflict; reset invalidates stale async result and reserves slot until settlement", async () => {
  const f = await fixture({ maxInFlight: 1 });
  const entered = deferred<{ req: ObservationRequest; serial: number }>();
  const pending = deferred<EnvironmentObservation>();
  f.setObserve(async (req, serial) => { entered.resolve({ req, serial }); return pending.promise; });
  try {
    const first = f.send("observe", scope, "owner");
    const work = await entered.promise;
    assert.equal((await f.send("observe", scope, "owner")).status, 409);
    assert.equal((await f.send("observe", scope, "owner2")).status, 429);
    assert.deepEqual(await (await f.send("reset", scope, "owner")).json(), { reset: true, pendingObservation: true });
    assert.equal((await f.send("observe", scope, "owner")).status, 409);
    pending.resolve(sample(work.req, work.serial));
    assert.equal((await first).status, 409);
    f.setObserve(async (req, serial) => sample(req, serial));
    assert.equal((await (await f.send("observe", scope, "owner")).json()).context.delta, null);
  } finally { pending.resolve(sample({ environmentId: "tab", requestedBy: "owner" }, 1)); await f.close(); }
});
test("revocation during observation prevents response and discards cached baseline", async () => {
  const f = await fixture();
  const pending = deferred<EnvironmentObservation>(), entered = deferred<{ req: ObservationRequest; serial: number }>();
  try {
    assert.equal((await f.send("observe", scope, "owner")).status, 200);
    f.setObserve(async (req, serial) => { entered.resolve({ req, serial }); return pending.promise; });
    const response = f.send("observe", scope, "owner");
    const work = await entered.promise;
    f.owners.delete("owner");
    pending.resolve(sample(work.req, work.serial));
    assert.equal((await response).status, 403);
    f.owners.add("owner");
    f.setObserve(async (req, serial) => sample(req, serial));
    assert.equal((await (await f.send("observe", scope, "owner")).json()).context.delta, null);
  } finally { await f.close(); }
});
test("idle retention is time-bounded and actor/total capacity fails closed", async () => {
  const f = await fixture({ ttlMs: 150, maxSessions: 2, maxSessionsPerActor: 1 });
  try {
    assert.equal((await f.send("observe", scope, "owner")).status, 200);
    assert.equal((await f.send("observe", { ...scope, environmentId: "other" }, "owner")).status, 429);
    assert.equal((await f.send("observe", scope, "owner2")).status, 200);
    await delay(250);
    assert.equal((await (await f.send("observe", scope, "owner")).json()).context.delta, null);
    assert.equal((await (await f.send("observe", scope, "owner2")).json()).context.delta, null);
  } finally { await f.close(); }
});
test("timeout retains bounded work slot until actual settlement and never commits late results", async () => {
  const f = await fixture({ observeTimeoutMs: 30, maxInFlight: 1 });
  const pending = deferred<EnvironmentObservation>(), entered = deferred<{ req: ObservationRequest; serial: number }>();
  f.setObserve(async (req, serial) => { entered.resolve({ req, serial }); return pending.promise; });
  try {
    const first = f.send("observe", scope, "owner");
    const work = await entered.promise;
    assert.equal((await first).status, 504);
    assert.equal((await f.send("observe", scope, "owner")).status, 409);
    assert.equal((await f.send("observe", scope, "owner2")).status, 429);
    pending.resolve(sample(work.req, work.serial));
    await delay(20);
    f.setObserve(async (req, serial) => sample(req, serial));
    const afterTimeout = await f.send("observe", scope, "owner");
    assert.equal(afterTimeout.status, 200);
    assert.equal((await afterTimeout.json()).context.delta, null);
  } finally { pending.resolve(sample({ environmentId: "tab", requestedBy: "owner" }, 1)); await f.close(); }
});
test("adapter failures are sanitized, incompatible observations rejected, and disabled adapter baselines can be reset", async () => {
  const f = await fixture();
  try {
    assert.equal((await f.send("observe", scope, "owner")).status, 200);
    f.setObserve(async () => { throw new Error("Private token from driver"); });
    const failed = await f.send("observe", scope, "owner");
    assert.equal(failed.status, 502);
    assert.doesNotMatch(JSON.stringify(await failed.json()), /private|token/i);
    f.setObserve(async (req, serial) => ({ ...sample(req, serial), environmentId: "wrong-target" }));
    assert.equal((await f.send("observe", scope, "owner")).status, 502);
    f.setObserve(async (req, serial) => sample(req, serial));
    assert.equal((await (await f.send("observe", scope, "owner")).json()).context.delta, null);
    f.disable();
    assert.equal((await f.send("reset", scope, "owner")).status, 200);
    assert.equal((await f.send("observe", scope, "owner")).status, 404);
  } finally { await f.close(); }
});

test("event summaries use the existing owner-only scope and never expose event payloads",async()=>{
 const f=await fixture();
 try {
  f.setObserve(async(req,serial)=>{const o=sample(req,serial);return {...o,metadata:{...o.metadata,eventCoverage:"sample_only"},events:[{eventId:"private-id",eventType:"page_loaded",occurredAt:o.capturedAt,schemaVersion:1,payload:{secret:"private content"}}]};});
  const first=await(await f.send("observe",scope,"owner")).json();
  assert.deepEqual(first.context.eventSummary.counts,[{kind:"page_loaded",count:1}]);
  const next=await(await f.send("observe",scope,"owner")).json();
  assert.equal(next.context.sampleSequence,2);assert.deepEqual(next.context.eventSummary.counts,[]);
  const other=await(await f.send("observe",scope,"owner2")).json();
  assert.equal(other.context.sampleSequence,1);assert.deepEqual(other.context.eventSummary.counts,[{kind:"page_loaded",count:1}]);
  assert.equal((await f.send("observe",scope,"guest")).status,403);
  assert.doesNotMatch(JSON.stringify([first,next,other]),/private-id|private content/);
 }finally{await f.close();}
});

test("real loopback context watch reports suppressed integrity warnings and recovery without rejecting its own server", async () => {
  const f = await fixture();
  try {
    f.setObserve(async (req, serial) => {
      const o = sample(req, serial);
      const warningEvent = serial === 2 || serial === 3;
      return { ...o, elements: o.elements.map(element => ({ ...element, bounds: { x: 10, y: 0, width: 25, height: 25 } })),
        metadata: { ...o.metadata, sourceIdentity: "b".repeat(64), sourceRevision: serial === 1 ? 1 : serial + 1,
          sourceRevisionSemantics: "contiguous_sample_counter", eventCoverage: "sample_only",
          eventSequenceSemantics: "contiguous_event_counter" },
        events: warningEvent ? [{ eventId: "sensitive-replayed-id", eventType: "document_updated", occurredAt: o.capturedAt,
          schemaVersion: 1, sequence: 1, payload: { secret: "private-event-payload" } }] : [] };
    });
    const client = createStructuralContextClient({ origin: f.origin, auth: { kind: "development", actorId: "owner" } });
    const watch = client.watch(scope, { elementIds: ["node"], maxSamples: 4, maxDurationMs: 5_000,
      minIntervalMs: 250, maxIntervalMs: 250 });
    try {
      const first = (await watch.next()).value!;
      assert.equal(first.kind, "initial");
      assert.equal(first.evidence.eventContinuityUnreliable, false);
      const gap = (await watch.next()).value!;
      assert.equal(gap.kind, "update");
      if (gap.kind !== "update") assert.fail("expected explicit warning");
      assert.ok(gap.reasons.includes("event_continuity_unreliable"));
      assert.ok(gap.reasons.includes("event_continuity_changed"));
      assert.equal(gap.evidence.eventContinuityUnreliable, true);
      assert.equal(gap.context.eventSummary.sourceContinuity, "gap");
      assert.deepEqual(gap.context.eventSummary.counts, []);
      assert.deepEqual(gap.context.delta?.changes, []);
      const replay = (await watch.next()).value!;
      assert.equal(replay.kind, "update");
      if (replay.kind !== "update") assert.fail("expected explicit replay warning");
      assert.ok(replay.reasons.includes("event_continuity_unreliable"));
      assert.equal(replay.context.eventSummary.duplicateEvents, true);
      assert.deepEqual(replay.context.eventSummary.counts, []);
      const clean = (await watch.next()).value!;
      assert.equal(clean.kind, "update");
      if (clean.kind !== "update") assert.fail("expected explicit warning transition");
      assert.ok(clean.reasons.includes("event_continuity_changed"));
      assert.equal(clean.evidence.eventContinuityUnreliable, false);
      assert.equal(clean.context.eventSummary.sourceContinuity, "continuous");
      assert.equal((await watch.next()).done, true);
      assert.equal(f.calls.length, 4);
      assert.doesNotMatch(JSON.stringify([first, gap, replay, clean]), /sensitive-replayed-id|private-event-payload|b{64}/);
    } finally { await watch.return!(); }
  } finally { await f.close(); }
});

test("owner can request only selected coordinate geometry; invalid/unauthorized requests never observe", async () => {
  const f = await fixture();
  try {
    const body = {...scope,geometryElementIds:["node","missing"]};
    assert.equal((await f.send("observe",body,"guest")).status,403);
    for (const ids of [true,["node","node"],[""],["a\n"],Array.from({length:65},(_,i)=>String(i))]) {
      assert.equal((await f.send("observe",{...scope,geometryElementIds:ids},"owner")).status,400);
    }
    assert.equal((await f.send("reset",body,"owner")).status,400);
    assert.equal(f.calls.length,0);
    const first=await (await f.send("observe",scope,"owner")).json();
    assert.equal(first.context.geometry,undefined);
    const response=await f.send("observe",body,"owner");
    assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");
    const result=await response.json();
    assert.deepEqual(result.context.geometry.map((g: any)=>[g.elementId,g.presence]),[["node","observed"],["missing","not_observed"]]);
    assert.deepEqual(result.context.geometry[0].local2D.bounds,{x:20,y:0,width:25,height:25});
    assert.equal(result.context.geometry[0].local2D.frame.space,"viewport");
    assert.equal(result.context.geometry[0].local2D.frame.screenOffsetX,null);
    assert.equal(result.context.geometry[1].local2D,null);
    assert.doesNotMatch(JSON.stringify(result),/private|raw|secret|internal.test/i);
    assert.deepEqual(f.calls[1],{environmentId:"tab",requestedBy:"owner",includeVisualEvidence:false,includeLabels:false,includePageTitle:false});
  } finally {await f.close();}
});

test("HTTP selected deltas omit unrelated identities before applying the output limit", async () => {
  const f = await fixture();
  const body = { ...scope, deltaElementIds: ["node", "never-observed"], geometryElementIds: ["node"] };
  try {
    f.setObserve(async (req, serial) => {
      const value = sample(req, serial);
      value.frames.splice(0, value.frames.length,
        new CoordinateFrame({ ...value.frames[0], width: 800 + serial }),
        new CoordinateFrame({ ...value.frames[0], frameId: "unrelated-frame", width: 500 + serial }),
      );
      for (let i = 0; i < 1_010; i++) {
        value.elements.push({ ...value.elements[0], elementId: "background-" + i, frameId: "unrelated-frame" });
      }
      return value;
    });
    for (const deltaElementIds of [null, "node", ["node", "node"], Array.from({ length: 65 }, (_, i) => String(i))]) {
      assert.equal((await f.send("observe", { ...scope, deltaElementIds }, "owner")).status, 400);
    }
    assert.equal(f.calls.length, 0);
    const initial = await (await f.send("observe", body, "owner")).json();
    assert.equal(initial.context.delta, null);
    const selected = await (await f.send("observe", body, "owner")).json();
    assert.deepEqual(selected.context.delta.changes, [
      { subject: "frame", id: "viewport", kind: "changed", fields: ["width"] },
      { subject: "element", id: "node", kind: "changed", fields: ["bounds"] },
    ]);
    assert.equal(selected.context.delta.outputTruncated, false);
    assert.equal(selected.context.geometry[0].local2D.bounds.x, 20);
    assert.doesNotMatch(JSON.stringify(selected), /background-|unrelated-frame|Private test title/);
    const empty = await (await f.send("observe", { ...scope, deltaElementIds: [] }, "owner")).json();
    assert.deepEqual(empty.context.delta.changes, []);
    const full = await (await f.send("observe", scope, "owner")).json();
    assert.equal(full.context.delta.previous.observationId, "o-3");
    assert.equal(full.context.delta.changes.length, 1_000);
    assert.equal(full.context.delta.outputTruncated, true);
    assert.deepEqual(f.calls.slice(0,2).map(call=>call.geometryTargetIds),[["node","never-observed"],["node","never-observed"]]);
    assert.deepEqual(f.calls[2].geometryTargetIds,[]);
    assert.equal(f.calls[3].geometryTargetIds,undefined);
    // If the union cannot fit the local hint budget, preserve broad geometry.
    await f.send("observe",{...scope,deltaElementIds:Array.from({length:64},(_,i)=>"d"+i),geometryElementIds:["node"]},"owner");
    assert.equal(f.calls[4].geometryTargetIds,undefined);
  } finally {
    await f.close();
  }
});

test("HTTP event summary flags observation gaps beyond the event lookback", async () => {
  const f = await fixture();
  try {
    const start = 1_700_000_000_000;
    const times = [start, start + 120_000, start + 240_001];
    f.setObserve(async (req, serial) => {
      const value = sample(req, serial);
      const now = times[serial - 1];
      return {
        ...value,
        capturedAt: new Date(now).toISOString(),
        metadata: { ...value.metadata, eventCoverage: "sample_only" },
        events: [
          { eventId: "omitted-private-id", eventType: "entity_moved", schemaVersion: 1,
            occurredAt: new Date(now - 120_000).toISOString(), payload: { private: "detail" } },
          { eventId: "private-id-" + serial, eventType: "game_paused", schemaVersion: 1,
            occurredAt: new Date(now).toISOString(), payload: { private: "detail" } },
        ],
      };
    });
    const updates = [];
    for (let i = 0; i < times.length; i++) {
      const response = await f.send("observe", scope, "owner");
      assert.equal(response.status, 200);
      updates.push((await response.json()).context);
    }
    assert.equal(updates[0].eventSummary.gap, undefined);
    assert.equal(updates[1].eventSummary.gap, undefined);
    assert.equal(updates[2].sampleSequence, 3);
    assert.deepEqual(updates[2].eventSummary, {
      coverage: "sample_only", counts: [],
      truncated: false, sourceRevision: null, sourceContinuity: "unknown", eventOrder: "unknown",
      sequenceGap: "unknown", staleEvents: true, duplicateEvents: false, gap: "lookback_exceeded",
    });
    assert.doesNotMatch(JSON.stringify(updates), /private-id|detail/);
  } finally {
    await f.close();
  }
});

test("typed client observes selected geometry, diagnoses and deltas through the owner route and resets", async () => {
  const f = await fixture();
  try {
    const client = createStructuralContextClient({ origin: f.origin, auth: { kind: "development", actorId: "owner" } });
    const selection = { ...scope, diagnoseElementIds: ["node"], geometryElementIds: ["node"], deltaElementIds: ["node"] };
    const initial = await client.observe(selection);
    assert.equal(initial.delta, null);
    assert.equal(initial.diagnoses[0].elementId, "node");
    assert.equal(initial.geometry?.[0].local2D?.bounds.x, 10);
    assert.equal(initial.geometry?.[0].world3D, null);
    const changed = await client.observe(selection);
    assert.equal(changed.geometry?.[0].local2D?.bounds.x, 20);
    assert.deepEqual(changed.delta?.changes, [{ subject: "element", id: "node", kind: "changed", fields: ["bounds"] }]);
    assert.doesNotMatch(JSON.stringify(changed), /Private page title|internal.test|raw attributes/);
    assert.deepEqual(await client.reset(scope), { reset: true, pendingObservation: false });
    assert.equal((await client.observe(scope)).sampleSequence, 1);
  } finally {
    await f.close();
  }
});

test("typed bearer client keeps selected 3D world coordinates separate", async () => {
  const token = "Z".repeat(43);
  const f = await fixture({
    authorizeOwner(req) {
      assert.equal(req.header("x-actor-user-id"), undefined);
      if (req.header("authorization") !== "Bearer " + token) throw new PlatformError("Unauthorized", 401);
      return "owner";
    },
  });
  try {
    f.setObserve(async (req, serial) => ({
      ...sample(req, serial), frames: [],
      elements: [{ elementId: "node", role: "player", worldGeometry3D: {
        frameId: "local-world", basis: "right_handed_y_up", unit: "world",
        bounds: { x: 2, y: 3, z: 4, width: 1, height: 2, depth: 1 },
      } }],
    }));
    const client = createStructuralContextClient({ origin: f.origin, auth: { kind: "bearer", token } });
    const result = await client.observe({ ...scope, geometryElementIds: ["node"], diagnoseElementIds: ["node"] });
    assert.equal(result.geometry?.[0].local2D, null);
    assert.equal(result.geometry?.[0].world3D?.bounds.z, 4);
    assert.ok(result.diagnoses[0].findings.some(finding => finding.geometryIssue === "world_geometry_only"));
    assert.equal(JSON.stringify(result).includes(token), false);
  } finally {
    await f.close();
  }
});

test("an observed adapter denial invalidates all baselines of that actor and adapter, but not another actor", async () => {
  const f = await fixture();
  const other = { ...scope, environmentId: "tab2" };
  try {
    const client = createStructuralContextClient({ origin: f.origin, auth: { kind: "development", actorId: "owner" } });
    assert.equal((await client.observe(scope)).sampleSequence, 1);
    assert.equal((await client.observe(other)).sampleSequence, 1);
    assert.equal((await (await f.send("observe", scope, "owner2")).json()).context.sampleSequence, 1);
    f.disable("owner");
    assert.equal((await f.send("observe", scope, "owner")).status, 404);
    f.enable("owner");
    for (const target of [scope, other]) {
      const fresh = await client.observe(target);
      assert.equal(fresh.delta, null);
      assert.equal(fresh.sampleSequence, 1);
    }
    const unaffected = (await (await f.send("observe", scope, "owner2")).json()).context;
    assert.equal(unaffected.sampleSequence, 2);
    assert.equal(unaffected.delta.previous.observationId, "o-3");
  } finally { await f.close(); }
});

test("an observed adapter denial while another scope is busy fences a late result after re-enable", async () => {
  const f = await fixture({ maxInFlight: 1 });
  const pending = deferred<EnvironmentObservation>();
  const entered = deferred<{ req: ObservationRequest; serial: number }>();
  try {
    assert.equal((await f.send("observe", scope, "owner")).status, 200);
    f.setObserve(async (req, serial) => { entered.resolve({ req, serial }); return pending.promise; });
    const first = f.send("observe", { ...scope, geometryElementIds: ["node"] }, "owner");
    const work = await entered.promise;
    f.disable("owner");
    assert.equal((await f.send("observe", { ...scope, environmentId: "tab2" }, "owner")).status, 404);
    f.enable("owner");
    assert.equal((await f.send("observe", scope, "owner")).status, 409);
    assert.equal((await f.send("observe", scope, "owner2")).status, 429);
    pending.resolve(sample(work.req, work.serial));
    const cancelled = await first;
    assert.equal(cancelled.status, 409);
    assert.doesNotMatch(JSON.stringify(await cancelled.json()), /geometry|private|raw|node/i);
    f.setObserve(async (req, serial) => sample(req, serial));
    const fresh = (await (await f.send("observe", scope, "owner")).json()).context;
    assert.equal(fresh.delta, null);
    assert.equal(fresh.sampleSequence, 1);
  } finally { pending.resolve(sample({ environmentId: "tab", requestedBy: "owner" }, 1)); await f.close(); }
});

test("a replacement adapter observed during busy work invalidates original scope even if original identity is restored", async () => {
  const f = await fixture({ maxInFlight: 1 });
  const pending = deferred<EnvironmentObservation>();
  const entered = deferred<{ req: ObservationRequest; serial: number }>();
  try {
    f.setObserve(async (req, serial) => { entered.resolve({ req, serial }); return pending.promise; });
    const first = f.send("observe", scope, "owner");
    const work = await entered.promise;
    f.replaceAdapter();
    assert.equal((await f.send("observe", scope, "owner")).status, 409);
    f.restoreAdapter();
    pending.resolve(sample(work.req, work.serial));
    assert.equal((await first).status, 409);
    f.setObserve(async (req, serial) => sample(req, serial));
    assert.equal((await (await f.send("observe", scope, "owner")).json()).context.sampleSequence, 1);
  } finally { pending.resolve(sample({ environmentId: "tab", requestedBy: "owner" }, 1)); await f.close(); }
});

test("owner authorization revocation observed by active work invalidates that actor's other idle contexts", async () => {
  const f = await fixture();
  const other = { ...scope, environmentId: "tab2" };
  const pending = deferred<EnvironmentObservation>();
  const entered = deferred<{ req: ObservationRequest; serial: number }>();
  try {
    assert.equal((await f.send("observe", other, "owner")).status, 200);
    assert.equal((await f.send("observe", other, "owner2")).status, 200);
    f.setObserve(async (req, serial) => { entered.resolve({ req, serial }); return pending.promise; });
    const first = f.send("observe", scope, "owner");
    const work = await entered.promise;
    f.owners.delete("owner");
    pending.resolve(sample(work.req, work.serial));
    assert.equal((await first).status, 403);
    f.owners.add("owner");
    f.setObserve(async (req, serial) => sample(req, serial));
    const fresh = (await (await f.send("observe", other, "owner")).json()).context;
    assert.equal(fresh.delta, null);
    assert.equal(fresh.sampleSequence, 1);
    const unaffected = (await (await f.send("observe", other, "owner2")).json()).context;
    assert.equal(unaffected.sampleSequence, 2);
  } finally { pending.resolve(sample({ environmentId: "tab", requestedBy: "owner" }, 1)); await f.close(); }
});

test("explicit catalog bootstraps first-sample SDK target selection without extra observation or private fields", async () => {
  const f = await fixture();
  f.setObserve(async (req, serial) => {
    const base = sample(req, serial);
    return {
      ...base,
      metadata: { ...base.metadata, elementsTruncated: serial === 1 },
      elements: [
        { elementId: "z", role: "Private-custom-role", label: "Private custom label",
          attributes: { private: "raw" }, frameId: "viewport", bounds: { x: 30, y: 0, width: 10, height: 10 } },
        { ...base.elements[0], elementId: "b", role: "Button", enabled: false },
        { elementId: "a", role: "link", visible: false, enabled: true },
      ],
    };
  });
  try {
    for (const value of [0, -1, 257, 1.5, "2", true, null, []]) {
      const response = await f.send("observe", { ...scope, elementCatalogLimit: value }, "owner");
      assert.equal(response.status, 400);
    }
    const request = { ...scope, elementCatalogLimit: 2, deltaElementIds: [] };
    assert.equal((await f.send("observe", request)).status, 401);
    assert.equal((await f.send("observe", request, "guest")).status, 403);
    assert.equal((await f.send("reset", { ...scope, elementCatalogLimit: 2 }, "owner")).status, 400);
    assert.equal(f.calls.length, 0);

    const client = createStructuralContextClient({ origin: f.origin, auth: { kind: "development", actorId: "owner" } });
    const initial = await client.observe(request);
    assert.equal(initial.delta, null);
    assert.deepEqual(initial.elementCatalog, {
      adapterId: scope.adapterId, environmentId: scope.environmentId,
      observation: initial.observation, observedCount: 3, coverage: "bounded_or_unknown",
      outputTruncated: true, entries: [
        { elementId: "a", role: "link", visible: false, enabled: true },
        { elementId: "b", role: "button", visible: true, enabled: false },
      ],
    });
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0], { environmentId: "tab", requestedBy: "owner", includeVisualEvidence: false,
      includeLabels: false, includePageTitle: false, geometryTargetIds: [] });
    assert.doesNotMatch(JSON.stringify(initial), /private|raw|secret|internal.test|bounds/i);
    const selectedId = initial.elementCatalog!.entries[1].elementId;
    const selected = await client.observe({ ...scope, diagnoseElementIds: [selectedId],
      geometryElementIds: [selectedId], deltaElementIds: [selectedId] });
    assert.equal(selected.elementCatalog, undefined, "catalog is never implicit on later targeted calls");
    assert.equal(selected.geometry?.[0].presence, "observed");
    assert.equal(selected.diagnoses[0].findings.some(item => item.code === "enabled_reported_false"), true);
    assert.equal(selected.delta?.previous.observationId, initial.observation.observationId);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.calls[1].geometryTargetIds, [selectedId]);

    // Captured private/unrecognized roles and data remain unavailable, even when
    // all observed rows fit the projection. Adapter attestation is distinct.
    const all = await client.observe({ ...scope, elementCatalogLimit: 3, deltaElementIds: [] });
    assert.equal(all.elementCatalog?.coverage, "adapter_reports_not_truncated");
    assert.equal(all.elementCatalog?.outputTruncated, false);
    assert.deepEqual(all.elementCatalog?.entries[2], { elementId: "z", role: "other", visible: null, enabled: null });
    assert.doesNotMatch(JSON.stringify(all), /private|raw|secret|internal.test/i);
  } finally { await f.close(); }
});

test("catalog rejects malformed unreturned row identities and duplicate identities rather than committing a false baseline", async () => {
  const f = await fixture();
  try {
    for (const badId of ["z\u000a", "z\u202e", "node", " z", "z".repeat(513)]) {
      f.setObserve(async (req, serial) => {
        const base = sample(req, serial);
        return { ...base, elements: [...base.elements, { elementId: badId, role: "button" }] };
      });
      assert.equal((await f.send("observe", { ...scope, elementCatalogLimit: 1 }, "owner")).status, 502);
    }
    f.setObserve(async (req, serial) => ({ ...sample(req, serial), elements: [] }));
    const valid = await (await f.send("observe", { ...scope, elementCatalogLimit: 1 }, "owner")).json();
    assert.equal(valid.context.delta, null);
    assert.equal(valid.context.sampleSequence, 1);
    assert.equal(valid.context.elementCatalog.observedCount, 0);
    assert.deepEqual(valid.context.elementCatalog.entries, []);
    assert.equal(valid.context.elementCatalog.outputTruncated, false);
  } finally { await f.close(); }
});
