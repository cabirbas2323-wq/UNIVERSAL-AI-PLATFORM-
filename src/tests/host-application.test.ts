import assert from "node:assert/strict";
import { test } from "node:test";
import { HostApplicationAdapter, type HostApplicationState } from "../adapters/host-application.js";
import { StructuralContextSession } from "../environment/context.js";
import { CoordinateSpace, CoordinateUnit } from "../environment/coordinates.js";
import { AdapterRegistry } from "../environment/registry.js";

const adapterId = "inventory-structure";
const environmentId = "shared-inventory";
const request = { environmentId, requestedBy: "owner" };
const start = Date.parse("2026-12-28T00:00:00.000Z");

function state(overrides: Partial<HostApplicationState> = {}): HostApplicationState {
  return {
    schemaVersion: 1, environmentId, instanceId: "view-opaque-1", revision: 1,
    capturedAt: new Date(start).toISOString(),
    frame: { width: 800, height: 400, unit: CoordinateUnit.DIP },
    elements: [
      { id: "host-control-1", role: "button", visible: true, bounds: { x: 20, y: 10, width: 60, height: 25 } },
      { id: "host-control-2", role: "status" },
    ],
    elementsTruncated: false, eventCoverage: "sample_only", events: [],
    ...overrides,
  };
}

test("registry host fixture supplies scoped selected geometry, delta, diagnosis and payload-free events", async () => {
  let now = start;
  const privateControl = {
    id: "host-control-1", role: "button" as const, visible: true,
    bounds: { x: 20, y: 10, width: 60, height: 25 }, label: "private customer",
  };
  let current = state({ elements: [privateControl, state().elements[1]] });
  const adapter = new HostApplicationAdapter({
    adapterId, environmentId, now: () => now, authorize: actor => actor === "owner",
    readState: () => current,
  });
  const registry = new AdapterRegistry();
  registry.register(adapter);
  const read = registry.getAdapter(adapterId);
  const first = await read.observe(request);
  assert.equal(first.metadata.sourceRevision, 1);
  const id = first.elements[0].elementId;
  assert.equal(first.frames[0].space, CoordinateSpace.APPLICATION);
  assert.equal(first.frames[0].screenOffsetX, null);
  assert.equal(first.elements[0].enabled, null);
  assert.equal(first.elements[1].visible, null);
  assert.doesNotMatch(JSON.stringify(first), /private customer|host-control|view-opaque/);
  const context = new StructuralContextSession({ adapterId, environmentId });
  assert.equal(context.accept(first, [id], [id], [id]).geometry?.[0].local2D?.bounds.x, 20);

  now += 100;
  const event = { id: "host-event-id", kind: "application_state_changed" as const,
    occurredAt: new Date(now).toISOString(), payload: { secret: "customer account" } };
  current = state({
    revision: 2, capturedAt: new Date(now).toISOString(),
    elements: [
      { ...privateControl, bounds: { ...privateControl.bounds, x: 790 } },
      { ...state().elements[1], visible: false },
    ],
    events: [event],
  });
  const sample = await read.observe(request);
  assert.equal(sample.elements[0].elementId, id);
  assert.deepEqual(sample.events[0].payload, {});
  assert.doesNotMatch(JSON.stringify(sample), /host-event-id|customer account/);
  const second = context.accept(sample, [id], [id], [id]);
  assert.equal(second.eventSummary.sourceRevision, 2);
  assert.equal(second.eventSummary.sourceContinuity, "advanced");
  assert.deepEqual(second.delta?.changes, [{ subject: "element", id, kind: "changed", fields: ["bounds"] }]);
  assert.equal(second.geometry?.[0].local2D?.bounds.x, 790);
  assert.equal(second.geometry?.[0].world3D, null);
  assert.ok(second.diagnoses[0].findings.some(finding => finding.code === "partly_outside_frame"));
  assert.deepEqual(second.eventSummary.counts, [{ kind: "application_state_changed", count: 1 }]);
  assert.doesNotMatch(JSON.stringify(second), /private customer|host-event-id|customer account/);
});

test("host reader requires explicit authorization and suppresses in-flight revoked output", async () => {
  let reads = 0;
  const denied = new HostApplicationAdapter({ adapterId, environmentId, readState: () => { reads++; return state(); } });
  await assert.rejects(denied.observe(request), { statusCode: 403 });
  assert.equal(reads, 0);

  let allowed = true;
  let finish: (value: HostApplicationState) => void = () => {};
  const adapter = new HostApplicationAdapter({
    adapterId, environmentId, now: () => start, authorize: actor => allowed && actor === "owner",
    readState: () => {
      reads++;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  await assert.rejects(adapter.observe({ ...request, environmentId: "elsewhere" }), { statusCode: 403 });
  for (const extra of [{ includeVisualEvidence: true }, { includeLabels: true },
    { includePageTitle: true }, { sinceEventId: "cursor" }]) {
    await assert.rejects(adapter.observe({ ...request, ...extra }), /bounded structural/);
  }
  assert.equal(reads, 0);
  const pending = adapter.observe(request);
  await assert.rejects(adapter.observe(request), { statusCode: 409 });
  allowed = false;
  finish(state());
  await assert.rejects(pending, { statusCode: 403 });
  allowed = true;
  const valid = adapter.observe(request);
  finish(state());
  assert.equal((await valid).elements.length, 2);
});

test("invalid scope, timestamps, coordinates, revision and size cannot replace an accepted snapshot", async () => {
  let current = state();
  const adapter = new HostApplicationAdapter({
    adapterId, environmentId, now: () => start, authorize: () => true, readState: () => current,
  });
  const first = await adapter.observe(request);
  for (const invalid of [
    state({ environmentId: "other", revision: 40 }),
    state({ capturedAt: new Date(start - 5_001).toISOString() }),
    state({ capturedAt: new Date(start + 1_001).toISOString() }),
    state({ capturedAt: "2026-02-30T00:00:00.000Z" }),
    state({ revision: 0 }),
    state({ frame: undefined }),
    state({ elements: [state().elements[0], state().elements[0]] }),
    state({ elements: Array.from({ length: 513 }, () => state().elements[0]) }),
    state({ elements: [{ ...state().elements[0], bounds: { x: Infinity, y: 0, width: 10, height: 5 } }] }),
    state({ events: [{ id: "event", kind: "document_updated", occurredAt: new Date(start + 1).toISOString() }] }),
    state({ elements: [{ id: "host-control-1", role: "button", visible: false }] }),
  ]) {
    current = invalid;
    await assert.rejects(adapter.observe(request));
  }
  current = state({ revision: 2, elements: [...state().elements].reverse() });
  const next = await adapter.observe(request);
  assert.equal(next.elements[1].elementId, first.elements[0].elementId);
});

test("replacement views rotate element references and block replay of retired views", async () => {
  let current = state();
  const adapter = new HostApplicationAdapter({
    adapterId, environmentId, now: () => start, authorize: () => true, readState: () => current,
  });
  const context = new StructuralContextSession({ adapterId, environmentId });
  const first = await adapter.observe(request);
  const id = first.elements[0].elementId;
  context.accept(first);
  current = state({ instanceId: "view-opaque-2", revision: 0, frame: undefined,
    elements: [{ id: "host-control-1", role: "status" }], events: undefined, eventCoverage: "sample_only" });
  const replacement = await adapter.observe(request);
  assert.notEqual(replacement.elements[0].elementId, id);
  assert.equal(replacement.frames.length, 0);
  assert.equal(replacement.metadata.eventCoverage, "unknown");
  const update = context.accept(replacement, [id], [id]);
  assert.equal(update.delta?.documentBoundaryChanged, true);
  assert.equal(update.diagnoses[0].continuity, "document_boundary");
  assert.equal(update.geometry?.[0].presence, "not_observed");
  current = state({ revision: 10 });
  await assert.rejects(adapter.observe(request), /Retired application view/);
});

test("host reader exception messages do not escape the adapter", async () => {
  const adapter = new HostApplicationAdapter({
    adapterId, environmentId, authorize: () => true, readState() { throw new Error("private credential"); },
  });
  await assert.rejects(adapter.observe(request), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(String(error), /private credential/);
    return error.message === "Application state reader failed";
  });
});

test("entity filter runs before hidden fields and rejects a rolled-back sharing revision", async () => {
  let revision = 2;
  let privateAccesses = 0;
  const hidden = {
    id: "hidden-control",
    get role(): "status" { privateAccesses++; throw new Error("private role"); },
    get bounds(): null { privateAccesses++; throw new Error("private geometry"); },
  };
  const adapter = new HostApplicationAdapter({
    adapterId, environmentId, authorize: () => true, now: () => start,
    canShareEntity: (_actor, _environment, id) => {
      if (id === hidden.id) throw new Error("private policy failure");
      return true;
    },
    sharingRevision: () => revision,
    readState: () => state({ elements: [state().elements[0], hidden],
      events: [{ id: "unattributed-event", kind: "document_updated", occurredAt: new Date(start).toISOString() }],
    }),
  });
  const observation = await adapter.observe(request);
  assert.equal(privateAccesses, 0);
  assert.equal(observation.elements.length, 1);
  assert.equal(observation.metadata.elementsTruncated, true);
  assert.equal(observation.metadata.eventCoverage, "unknown");
  assert.equal(observation.metadata.eventsTruncated, true);
  assert.deepEqual(observation.events, []);
  revision--;
  await assert.rejects(adapter.observe(request), { statusCode: 403 });
  assert.equal(privateAccesses, 0);
});

test("selected deltas keep equivalent selected geometry and diagnosis with a bounded JSON cost", async () => {
  let now = start;
  const entities = Array.from({ length: 96 }, (_, n) => ({
    id: "fixture-item-" + n, role: "button" as const,
    bounds: { x: 2 * n, y: 10, width: 10, height: 10 },
  }));
  let current = state({ elements: entities });
  const adapter = new HostApplicationAdapter({
    adapterId, environmentId, authorize: () => true, now: () => now,
    canShareEntity: (_actor, _environment, id) => id !== entities[0].id,
    sharingRevision: () => 0,
    readState: () => current,
  });
  const full = new StructuralContextSession({ adapterId, environmentId });
  const selected = new StructuralContextSession({ adapterId, environmentId });
  const baseline = await adapter.observe(request);
  const ids = baseline.elements.slice(0, 4).map(element => element.elementId);
  assert.equal(baseline.elements.length, 95);
  full.accept(baseline);
  selected.accept(baseline);
  now++;
  current = state({ revision: 2, capturedAt: new Date(now).toISOString(),
    elements: entities.map(element => ({ ...element, bounds: { ...element.bounds, x: element.bounds.x + 10 } })),
  });
  const next = await adapter.observe(request);
  const all = full.accept(next, ids.slice(0, 2), ids.slice(0, 2));
  const filtered = selected.accept(next, ids.slice(0, 2), ids.slice(0, 2), ids);
  assert.equal(all.delta?.changes.length, 95);
  assert.deepEqual(filtered.delta?.changes, all.delta?.changes.filter(change => ids.includes(change.id)));
  assert.deepEqual(filtered.diagnoses, all.diagnoses);
  assert.deepEqual(filtered.geometry, all.geometry);
  assert.deepEqual(filtered.eventSummary, all.eventSummary);
  assert.equal(filtered.delta?.coverage, "bounded_or_unknown");
  assert.equal(filtered.delta?.outputTruncated, false);
  const bytes = (context: typeof all) => Buffer.byteLength(JSON.stringify({ context }), "utf8");
  assert.ok(bytes(filtered) * 2 < bytes(all));
});
