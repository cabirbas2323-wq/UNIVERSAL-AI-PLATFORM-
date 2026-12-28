import assert from "node:assert/strict";
import { test } from "node:test";
import { StructuralContextSession, type StructuralContextUpdate } from "../environment/context.js";
import { guideStructuralContext, type ContextGuidanceGoal } from "../environment/context-guidance.js";
import { CoordinateFrame, CoordinateSpace, CoordinateUnit } from "../environment/coordinates.js";
import { startHostApplicationLoopbackFixture } from "../environment/examples/host-application-loopback.js";
import type { ElementSnapshot, EnvironmentObservation } from "../environment/models.js";

const time = Date.parse("2026-12-28T12:00:00.000Z");
const options = { nowMs: time };
const scope = { adapterId: "guidance-scope", environmentId: "fixture-view" };
const frame = new CoordinateFrame({ frameId: "local-frame", space: CoordinateSpace.VIEWPORT, width: 100, height: 100 });
const bounds = { x: 10, y: 10, width: 25, height: 10 };

function snapshot(overrides: Partial<EnvironmentObservation> = {}): EnvironmentObservation {
  return {
    ...scope, observationId: "fixture-observation", capturedAt: new Date(time).toISOString(),
    frames: [frame], elements: [{ elementId: "chosen", role: "button", frameId: frame.frameId, bounds }],
    metadata: {}, evidence: [], events: [], ...overrides,
  };
}

function decide(update: StructuralContextUpdate, goal: ContextGuidanceGoal, visualSurfaceConfirmed = false) {
  return guideStructuralContext(update, [{ elementId: "chosen", goal, visualSurfaceConfirmed }], options).targets[0];
}

test("selected local geometry supports a structural response and preserves clipping as evidence only", () => {
  const unseen: ElementSnapshot = { elementId: "unselected-private-id", role: "status", label: "private label" };
  const session = new StructuralContextSession(scope);
  const update = session.accept(snapshot({
    elements: [{ elementId: "chosen", role: "button", frameId: frame.frameId, bounds: { ...bounds, x: 92 } }, unseen],
  }), ["chosen", unseen.elementId], ["chosen", unseen.elementId]);
  const result = guideStructuralContext(update, [{ elementId: "chosen", goal: "local_geometry" }], options);
  assert.deepEqual(result.targets, [
    { elementId: "chosen", recommendation: "structure_may_suffice", reason: "partly_outside_frame" },
  ]);
  assert.equal(result.observationId, update.observation.observationId);
  assert.doesNotMatch(JSON.stringify(result), /unselected|private label|click|success|deleted/);
  assert.deepEqual(guideStructuralContext(update, [], options).targets, []);
});

test("missing target, wrong evidence reference and absent selection cannot justify visual review", () => {
  const session = new StructuralContextSession(scope);
  const first = session.accept(snapshot({ elements: [], metadata: { elementsTruncated: true } }), ["chosen"], ["chosen"]);
  assert.deepEqual(decide(first, "local_geometry", true), {
    elementId: "chosen", recommendation: "refresh_structural_sample", reason: "not_observed_bounded",
  });
  const missing = new StructuralContextSession(scope).accept(snapshot());
  assert.equal(decide(missing, "structure", true).reason, "selected_evidence_missing");
  const staleDiagnosis = { ...first.diagnoses[0], observation: { ...first.observation, observationId: "other" } };
  assert.equal(decide({ ...first, diagnoses: [staleDiagnosis] }, "local_geometry", true).reason, "inconsistent_evidence");
  const contradicted = { ...first, geometry: [{ ...first.geometry![0], presence: "observed" as const }] };
  assert.equal(decide(contradicted, "local_geometry", true).reason, "inconsistent_evidence");
  assert.throws(() => guideStructuralContext(first, [
    { elementId: "chosen", goal: "structure" }, { elementId: "chosen", goal: "event_history" },
  ], options), /duplicate/);
});

test("visual review is only an explicit hint for missing bounds on a reviewable local surface", () => {
  function observed(example: Partial<ElementSnapshot>, metadata = {}) {
    return new StructuralContextSession(scope).accept(snapshot({
      metadata, elements: [{ elementId: "chosen", role: "button", ...example }],
    }), ["chosen"], ["chosen"]);
  }
  const noBounds = observed({ visible: true });
  assert.equal(decide(noBounds, "local_geometry").reason, "local_geometry_unavailable");
  assert.equal(decide(noBounds, "local_geometry", true).recommendation, "visual_review_may_help");
  const hidden = observed({ visible: false });
  assert.equal(decide(hidden, "structure").reason, "reported_hidden");
  assert.equal(decide(hidden, "local_geometry", true).recommendation, "uncertain");
  assert.equal(decide(observed({}, { windowVisible: false }), "local_geometry", true).recommendation, "uncertain");
  const invalid = observed({ frameId: frame.frameId, bounds: { ...bounds, width: -1 } });
  assert.equal(decide(invalid, "local_geometry", true).recommendation, "uncertain");
  const outside = observed({ frameId: frame.frameId, bounds: { ...bounds, x: 120 } });
  assert.equal(decide(outside, "local_geometry", true).reason, "outside_frame");
});

test("world 2D and 3D geometry are never inferred to be local or visually reviewable", () => {
  const world = new CoordinateFrame({ frameId: "world2", space: CoordinateSpace.GAME_WORLD,
    unit: CoordinateUnit.WORLD, width: 100, height: 100 });
  const examples = [
    { frames: [world], elements: [{ elementId: "chosen", role: "entity", frameId: world.frameId, bounds }] },
    { frames: [], elements: [{ elementId: "chosen", role: "entity", worldGeometry3D: {
      frameId: "world3", basis: "right_handed_y_up" as const, unit: "world" as const,
      bounds: { ...bounds, z: 3, depth: 6 },
    } }] },
  ];
  for (const [index, example] of examples.entries()) {
    const update = new StructuralContextSession(scope).accept(snapshot(example), [], ["chosen"]);
    assert.equal(decide(update, "world_geometry").reason, index === 0 ? "world_2d_reported" : "world_3d_reported");
    assert.deepEqual(decide(update, "local_geometry", true), {
      elementId: "chosen", recommendation: "uncertain", reason: "world_geometry_has_no_local_projection",
    });
  }
});

test("new document or world demands a fresh structural selection despite valid-looking geometry", () => {
  for (const [key, reason] of [["documentIdentity", "document_boundary"], ["worldIdentity", "world_boundary"]]) {
    const session = new StructuralContextSession(scope);
    session.accept(snapshot({ metadata: { [key]: "a".repeat(64) } }));
    const update = session.accept(snapshot({ observationId: "replacement", metadata: { [key]: "b".repeat(64) } }),
      ["chosen"], ["chosen"]);
    assert.deepEqual(decide(update, "local_geometry", true), {
      elementId: "chosen", recommendation: "refresh_structural_sample", reason,
    });
  }
});

test("stale and future samples require refresh, event gaps never establish target history", () => {
  const session = new StructuralContextSession(scope);
  session.accept(snapshot({ observationId: "old", capturedAt: new Date(time - 120_001).toISOString() }));
  const update = session.accept(snapshot({ metadata: { eventCoverage: "sample_only", eventsTruncated: true } }), [], ["chosen"]);
  const current = guideStructuralContext(update, [{ elementId: "chosen", goal: "event_history" }], options);
  assert.ok(current.sampleCaveats.includes("event_window_gap"));
  assert.ok(current.sampleCaveats.includes("event_sample_truncated"));
  assert.equal(current.targets[0].reason, "event_window_gap");
  assert.equal(decide(update, "local_geometry").reason, "local_geometry_reported");
  const guideAt = (nowMs: number) => guideStructuralContext(update, [{ elementId: "chosen", goal: "structure" }], { nowMs });
  assert.equal(guideAt(time + 5_001).targets[0].reason, "stale_sample");
  assert.equal(guideAt(time - 1).targets[0].reason, "future_sample");
  const latest = new StructuralContextSession(scope).accept(snapshot({ metadata: { eventCoverage: "sample_only" } }));
  assert.equal(decide(latest, "event_history").reason, "event_history_unavailable");
});

test("the same opt-in helper accepts a validated TypeScript client response over loopback", async () => {
  const fixture = await startHostApplicationLoopbackFixture();
  try {
    const id = await fixture.selectSharedElement();
    const update = await fixture.client.observe({ ...fixture.scope, geometryElementIds: [id], diagnoseElementIds: [id] });
    const result = guideStructuralContext(update, [{ elementId: id, goal: "local_geometry" }],
      { nowMs: Date.parse(update.observation.capturedAt) });
    assert.equal(result.targets[0].reason, "local_geometry_reported");
    assert.equal(result.targets[0].recommendation, "structure_may_suffice");
    assert.doesNotMatch(JSON.stringify(result), /private-inventory|unshared-row|bounds|customer/);
  } finally {
    await fixture.close();
  }
});
