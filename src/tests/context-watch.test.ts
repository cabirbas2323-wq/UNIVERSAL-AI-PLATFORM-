import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createServer } from "node:http";
import { createStructuralContextClient } from "../environment/context-client.js";
import { startHostApplicationLoopbackFixture } from "../environment/examples/host-application-loopback.js";
import { StructuralContextSession } from "../environment/context.js";
import { createContextWatch } from "../environment/context-watch.js";
import { CoordinateFrame, CoordinateSpace } from "../environment/coordinates.js";

const base = 1_800_000_000_000;
const scope = { adapterId: "fixture-watch", environmentId: "authorized-scope" };
const bounds = { x: 20, y: 10, width: 30, height: 20 };
const frame = new CoordinateFrame({ frameId: "v", space: CoordinateSpace.VIEWPORT, width: 400, height: 300 });
const option = { elementIds: ["selected"], maxSamples: 9, maxDurationMs: 20_000, minIntervalMs: 250, maxIntervalMs: 1_000 };

function fakeClock() {
  let now = 0;
  const callbacks = new Map<() => void, number>();
  return {
    now: () => now,
    schedule(wait: number, callback: () => void) {
      callbacks.set(callback, now + wait);
      return () => { callbacks.delete(callback); };
    },
    advance(wait: number) {
      now += wait;
      for (const [callback, at] of callbacks) if (at <= now) {
        callbacks.delete(callback);
        callback();
      }
    },
    deadlines: () => callbacks.size,
  };
}

function projector() {
  const ctx = new StructuralContextSession(scope);
  let id = 0;
  return (stamp: number, { moved = false, disabled = false, truncated = true, event = false, view = "a" } = {}) => {
    const capturedAt = new Date(base + stamp).toISOString();
    return ctx.accept({
      ...scope, observationId: "watch-sample-" + ++id, capturedAt, frames: [frame],
      elements: [
        { elementId: "selected", role: "button", frameId: "v", enabled: !disabled,
          bounds: { ...bounds, x: moved ? 80 : bounds.x }, label: "private fixture label" },
        { elementId: "other", role: "status", frameId: "v", bounds: { ...bounds, x: id * 5 } },
      ],
      metadata: { documentIdentity: view.repeat(64), elementsTruncated: truncated, eventCoverage: "sample_only",
        ignoredPrivateValue: "private adapter metadata" },
      events: event ? [{ schemaVersion: 1, eventId: "fixture-event", eventType: "document_updated",
        occurredAt: capturedAt, payload: { secret: "private event" } }] : [],
      evidence: [],
    }, ["selected"], [], ["selected"]);
  };
}

test("watch is lazy and coalesces four bounded quiet polls into a reference-only checkpoint", async () => {
  const timer = fakeClock();
  const sample = projector();
  sample(0); // A preexisting shared server baseline; it must not be forwarded as this watch's delta.
  const requested: number[] = [];
  const targets = [...option.elementIds];
  const watch = createContextWatch(async request => {
    requested.push(timer.now());
    assert.deepEqual(request.deltaElementIds, ["selected"]);
    assert.deepEqual(request.diagnoseElementIds, ["selected"]);
    assert.equal(request.geometryElementIds, undefined);
    return sample(timer.now());
  }, scope, { ...option, elementIds: targets, maxSamples: 5 }, timer);
  targets[0] = "changed-after-validation";
  assert.throws(() => createContextWatch(async () => sample(0), scope, { ...option, maxSamples: 129 }, timer));
  assert.throws(() => createContextWatch(async () => sample(0), scope, { ...option, elementIds: [] }, timer));
  assert.deepEqual(requested, []);
  assert.equal(timer.deadlines(), 0);
  const first = await watch.next();
  assert.equal(first.value?.kind, "initial");
  if (first.value?.kind === "initial") {
    assert.equal("delta" in first.value.context, false);
    assert.equal(first.value.evidence.coverage,"unknown");
  }
  timer.advance(1_000);
  assert.deepEqual(requested, [0]);

  const pending = watch.next();
  await assert.rejects(watch.next(), /pending next call/);
  for (const wait of [500, 1_000, 1_000]) {
    await Promise.resolve();
    await Promise.resolve();
    timer.advance(wait);
  }
  const latest = await pending;
  assert.equal(latest.value?.kind, "checkpoint");
  assert.equal(latest.value?.coalescedSamples, 3);
  assert.equal(latest.value?.evidence.observation.observationId, "watch-sample-6");
  assert.equal(latest.value?.evidence.observation.capturedAt, new Date(base + 3_500).toISOString());
  assert.equal("context" in latest.value!, false);
  assert.deepEqual(requested, [0, 1_000, 1_500, 2_500, 3_500]);
  assert.equal(timer.deadlines(), 0);
  assert.equal((await watch.next()).done, true);
});

test("meaningful selected changes, event gap and document boundaries remain visible", async () => {
  const timer = fakeClock();
  const sample = projector();
  let reads = 0;
  const steps = [
    { stamp: 0 },
    { stamp: 250, moved: true, disabled: true, event: true },
    { stamp: 120_251, moved: true, disabled: true, truncated: false },
    { stamp: 120_501, view: "b" },
  ];
  const watcher = createContextWatch(async () => {
    const { stamp, ...state } = steps[reads++];
    return sample(stamp, state);
  }, scope, option, timer);
  assert.equal((await watcher.next()).value?.kind, "initial");
  const pull = (ms: number) => {
    const result = watcher.next();
    timer.advance(ms);
    return result;
  };
  const changed = (await pull(250)).value!;
  assert.equal(changed.kind, "update");
  if (changed.kind !== "update") assert.fail("expected update");
  assert.deepEqual(changed.context.delta?.changes.map(change => change.id), ["selected"]);
  assert.ok(changed.reasons.includes("selected_state_changed"));
  assert.ok(changed.reasons.includes("structural_delta"));
  assert.ok(changed.reasons.includes("events_reported"));
  assert.deepEqual(changed.context.eventSummary.counts, [{ kind: "document_updated", count: 1 }]);
  assert.ok(changed.context.diagnoses[0].findings.some(finding => finding.code === "enabled_reported_false"));
  assert.doesNotMatch(JSON.stringify(changed), /private|watch-sample-\d+:token|fixture-event|other/);
  const gap = (await pull(250)).value!;
  assert.equal(gap.kind, "update");
  assert.equal(gap.evidence.eventGap, true);
  if (gap.kind === "update") assert.ok(gap.reasons.includes("event_window_gap"));
  const boundary = (await pull(250)).value!;
  assert.equal(boundary.kind, "refresh");
  if (boundary.kind === "refresh") assert.equal(boundary.reason, "document_boundary");
  assert.equal("context" in boundary, false);
  assert.equal((await watcher.next()).done, true);
  assert.equal(reads, 4);
});

test("deadline cancels an in-flight observation and iterator return cancels a wait", async () => {
  const timer = fakeClock();
  const sample = projector();
  let calls = 0;
  let requestSignal: AbortSignal | undefined;
  const expired = createContextWatch((_request, signal) => {
    calls++;
    requestSignal = signal;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("closed")), { once: true }));
  }, scope, { ...option, maxDurationMs: 100 }, timer);
  const pending = expired.next();
  await Promise.resolve();
  assert.equal(requestSignal?.aborted, false);
  timer.advance(100);
  assert.equal((await pending).done, true);
  assert.equal(requestSignal?.aborted, true);
  assert.equal((await expired.next()).done, true);
  assert.equal(calls, 1);
  const stopped = createContextWatch(async () => { calls++; return sample(timer.now()); }, scope, option, timer);
  await stopped.next();
  const waiting = stopped.next();
  await stopped.return!();
  assert.equal((await waiting).done, true);
  timer.advance(10_000);
  assert.equal(calls, 2);
  assert.equal(timer.deadlines(), 0);
});

test("existing loopback fixture detects a manual observe interleave and stops without forwarding that delta", async () => {
  const fixture = await startHostApplicationLoopbackFixture();
  try {
    const id = await fixture.selectSharedElement();
    const watch = fixture.client.watch(fixture.scope, { ...option, elementIds: [id], includeGeometry: true });
    const initial = (await watch.next()).value!;
    assert.equal(initial.kind, "initial");
    if (initial.kind === "initial") assert.equal(initial.context.geometry?.[0].local2D?.bounds.x, 20);
    fixture.moveShared(42);
    await fixture.client.observe(fixture.scope);
    fixture.moveShared(50);
    const interleaved = (await watch.next()).value!;
    assert.equal(interleaved.kind, "refresh");
    if (interleaved.kind === "refresh") assert.equal(interleaved.reason, "sequence_discontinuity");
    assert.equal("context" in interleaved, false);
    const reads = fixture.reads();
    assert.equal((await watch.next()).done, true);
    assert.equal(fixture.reads(), reads);
  } finally { await fixture.close(); }
});

test("HTTP owner rejection stops the iterator even if access is restored", async () => {
  const fixture = await startHostApplicationLoopbackFixture();
  try {
    const id = await fixture.selectSharedElement();
    const watch = fixture.client.watch(fixture.scope, { ...option, elementIds: [id] });
    await watch.next();
    fixture.allowOwner(false);
    await assert.rejects(watch.next(), { code: "http_error", status: 403 });
    const reads = fixture.reads();
    fixture.allowOwner(true);
    assert.equal((await watch.next()).done, true);
    assert.equal(fixture.reads(), reads);
  } finally { await fixture.close(); }
});

test("HTTP cancellation and disconnection leave no polling or duplicate requests", async () => {
  let count = 0;
  let enter = () => {};
  const started = new Promise<void>(resolve => { enter = resolve; });
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/api/environment/context/observe") {
      response.writeHead(405).end();
      return;
    }
    count++;
    if (count === 1) { enter(); return; }
    if (count === 2) { request.socket.destroy(); return; }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ context: "x".repeat(2_048) }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    const client = createStructuralContextClient({ origin: "http://127.0.0.1:" + address.port,
      auth: { kind: "development", actorId: "fixture-owner" }, maxResponseBytes: 1_024 });
    const controller = new AbortController();
    const watch = client.watch(scope, { ...option, signal: controller.signal });
    const next = watch.next();
    await started;
    controller.abort();
    assert.equal((await next).done, true);
    assert.equal((await watch.next()).done, true);
    const dropped = client.watch(scope, option);
    await assert.rejects(dropped.next(), { code: "transport_error" });
    assert.equal((await dropped.next()).done, true);
    const oversized = client.watch(scope, option);
    await assert.rejects(oversized.next(), { code: "response_too_large" });
    assert.equal((await oversized.next()).done, true);
    await delay(300);
    assert.equal(count, 3);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});


test("deadline emits one final authorized quiet reference but explicit cancellation emits nothing", async () => {
  async function exercise(cancel: boolean) {
    const timer=fakeClock(),sample=projector(),caller=new AbortController();
    sample(0); // prior server scope, current watch only uses own accepted samples
    let reads=0;
    const watch=createContextWatch(async()=>{reads++;return sample(timer.now());},scope,
      {...option,maxDurationMs:600,signal:caller.signal},timer);
    const first=await watch.next();
    assert.equal(first.value?.kind,"initial");
    const pending=watch.next();
    timer.advance(250);
    for(let i=0;i<8;i++)await Promise.resolve();
    assert.equal(reads,2);
    if(cancel)caller.abort();
    else timer.advance(350);
    const last=await pending;
    if(cancel)assert.equal(last.done,true);
    else {
      assert.equal(last.value?.kind,"checkpoint");
      assert.equal(last.value?.coalescedSamples,0);
      assert.equal(last.value?.evidence.observation.observationId,"watch-sample-3");
    }
    assert.equal((await watch.next()).done,true);
    assert.equal(reads,2);
    assert.equal(timer.deadlines(),0);
  }
  await exercise(false);
  await exercise(true);
});
