import assert from "node:assert/strict";
import test from "node:test";
import { StructuralContextSession } from "../environment/context.js";
import { AxisDirection, CoordinateFrame, CoordinateOrigin, CoordinateSpace, CoordinateUnit } from "../environment/coordinates.js";
import type { EnvironmentEvent, EnvironmentObservation } from "../environment/models.js";

const frame = new CoordinateFrame({ frameId: "v", space: CoordinateSpace.VIEWPORT, width: 10, height: 10,
  unit: CoordinateUnit.DIP, origin: CoordinateOrigin.TOP_LEFT, xAxis: AxisDirection.POSITIVE_RIGHT,
  yAxis: AxisDirection.POSITIVE_DOWN, scaleFactor: 1, screenOffsetX: null, screenOffsetY: null });
const time = (n: number) => `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`;
function observation(id: string, revision: number, second: number, events: EnvironmentEvent[] = [], source = "a".repeat(64)):
  EnvironmentObservation {
  return { observationId: id, adapterId: "adapter", environmentId: "env", capturedAt: time(second),
    frames: [frame], elements: [], events, evidence: [], metadata: { sourceIdentity: source, sourceRevision: revision,
      sourceRevisionSemantics: "contiguous_sample_counter", eventCoverage: "sample_only",
      eventSequenceSemantics: "contiguous_event_counter" } };
}
const event = (id: string, second: number, sequence: number): EnvironmentEvent => ({ eventId: id,
  eventType: "document_updated", occurredAt: time(second), schemaVersion: 1, sequence, payload: { private: "omit" } });

test("revision continuity detects gaps, rollback and source replacement", () => {
  const context = new StructuralContextSession({ adapterId: "adapter", environmentId: "env" });
  assert.equal(context.accept(observation("a", 10, 1)).eventSummary.sourceContinuity, "initial");
  assert.equal(context.accept(observation("b", 11, 2)).eventSummary.sourceContinuity, "continuous");
  assert.equal(context.accept(observation("c", 14, 3)).eventSummary.sourceContinuity, "gap");
  assert.equal(context.accept(observation("d", 12, 4)).eventSummary.sourceContinuity, "stale");
  assert.equal(context.accept(observation("e", 15, 5, [], "b".repeat(64))).eventSummary.sourceContinuity, "source_changed");
});

test("contiguous event sequence reports numeric gaps and rejects reordered or replayed evidence", () => {
  const context = new StructuralContextSession({ adapterId: "adapter", environmentId: "env" });
  context.accept(observation("a", 1, 1));
  const gap = context.accept(observation("b", 2, 2, [event("x", 2, 4), event("y", 2, 6)]));
  assert.equal(gap.eventSummary.sourceContinuity, "continuous");
  assert.equal(gap.eventSummary.eventOrder, "ordered");
  assert.equal(gap.eventSummary.sequenceGap, "detected");
  assert.deepEqual(gap.eventSummary.counts, []);
  const bad = context.accept(observation("c", 3, 3, [event("z", 3, 8), event("z", 3, 7), event("old", 2, 9)]));
  assert.equal(bad.eventSummary.eventOrder, "reordered");
  assert.equal(bad.eventSummary.sequenceGap, "unknown");
  assert.equal(bad.eventSummary.staleEvents, true);
  assert.equal(bad.eventSummary.duplicateEvents, true);
  assert.deepEqual(bad.eventSummary.counts, []);
  assert.doesNotMatch(JSON.stringify([gap, bad]), /private|"x"|"y"|"z"|"old"/);
});

test("unknown counter semantics and tick-based samples never claim a sequence gap", () => {
  const context = new StructuralContextSession({ adapterId: "adapter", environmentId: "env" });
  const sample = observation("a", 4, 1, [event("x", 1, 20), event("y", 1, 90)]);
  const first = { ...sample, metadata: { ...sample.metadata, sourceRevisionSemantics: "monotonic_tick", eventSequenceSemantics: "sample_tick" } };
  assert.equal(context.accept(first).eventSummary.sequenceGap, "unknown");
  const next = { ...observation("b", 90, 2, [event("z", 2, 200)]),
    metadata: { ...sample.metadata, sourceRevision: 90, sourceRevisionSemantics: "monotonic_tick", eventSequenceSemantics: "sample_tick" } };
  const update = context.accept(next);
  assert.equal(update.eventSummary.sourceContinuity, "advanced");
  assert.equal(update.eventSummary.sequenceGap, "unknown");
});

test("scope reset clears revision and replay state before the next authorized observation", () => {
  const context = new StructuralContextSession({ adapterId: "adapter", environmentId: "env" });
  context.accept(observation("a", 90, 1, [event("reused", 1, 1)]));
  context.reset();
  const after = context.accept(observation("b", 1, 2, [event("reused", 2, 2)]));
  assert.equal(after.sampleSequence, 1);
  assert.equal(after.eventSummary.sourceContinuity, "initial");
  assert.equal(after.eventSummary.counts[0]?.count, 1);
});

test("missing or incomparable source identity and revision semantics never assert continuity", () => {
  const context = new StructuralContextSession({ adapterId: "adapter", environmentId: "env" });
  const withMetadata = (id: string, revision: number, second: number, metadata: Record<string, unknown>) => {
    const original = observation(id, revision, second);
    return { ...original, metadata: { ...original.metadata, ...metadata } };
  };
  assert.equal(context.accept(withMetadata("a", 1, 1, { sourceIdentity: undefined })).eventSummary.sourceContinuity, "unknown");
  assert.equal(context.accept(withMetadata("b", 7, 2, { sourceIdentity: "bad-id" })).eventSummary.sourceContinuity, "unknown");
  assert.equal(context.accept(observation("c", 8, 3)).eventSummary.sourceContinuity, "unknown");
  assert.equal(context.accept(observation("d", 9, 4)).eventSummary.sourceContinuity, "continuous");
  assert.equal(context.accept(withMetadata("e", 1, 5, { sourceRevisionSemantics: "monotonic_tick" })).eventSummary.sourceContinuity, "unknown");
  assert.equal(context.accept(withMetadata("f", 2, 6, { sourceRevisionSemantics: "unrecognized" })).eventSummary.sourceContinuity, "unknown");
  assert.equal(context.accept(withMetadata("g", 2, 7, { sourceIdentity: undefined })).eventSummary.sourceContinuity, "unknown");
});

test("reliable sample-only counts resume without reviving previously suppressed event IDs", () => {
  const context = new StructuralContextSession({ adapterId: "adapter", environmentId: "env" });
  context.accept(observation("a", 1, 1));
  const gap = context.accept(observation("b", 3, 2, [event("seen", 2, 1)]));
  assert.equal(gap.eventSummary.sourceContinuity, "gap");
  assert.deepEqual(gap.eventSummary.counts, []);
  const replay = context.accept(observation("c", 4, 3, [event("seen", 3, 1), event("fresh", 3, 2)]));
  assert.equal(replay.eventSummary.duplicateEvents, true);
  assert.deepEqual(replay.eventSummary.counts, []);
  const fresh = context.accept(observation("d", 5, 4, [event("new", 4, 3)]));
  assert.equal(fresh.eventSummary.duplicateEvents, false);
  assert.deepEqual(fresh.eventSummary.counts, [{kind: "document_updated", count: 1}]);
});
