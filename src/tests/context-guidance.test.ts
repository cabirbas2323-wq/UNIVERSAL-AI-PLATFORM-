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

function selectedUpdate() {
  return new StructuralContextSession(scope).accept(snapshot(), ["chosen"], ["chosen"]);
}

function withGeometry(update: StructuralContextUpdate, value: unknown): StructuralContextUpdate {
  return { ...update, geometry: [value] as unknown as StructuralContextUpdate["geometry"] };
}

test("malformed selected numeric evidence is uncertain for every goal, never a visual hint", () => {
  const update = selectedUpdate();
  const entry = update.geometry![0], local = entry.local2D!;
  const malformed: unknown[] = [
    { ...entry, presence: "present" },
    { ...entry, presence: "not_observed" },
    { ...entry, local2D: undefined },
    { ...entry, local2D: { ...local, frame: null } },
    { ...entry, local2D: { ...local, frame: [] } },
    { ...entry, local2D: { ...local, bounds: null } },
    { ...entry, local2D: { ...local, bounds: { ...local.bounds, z: 10, depth: 10 } } },
    { ...entry, local2D: { ...local, bounds: { ...local.bounds, x: "10" } } },
    { ...entry, local2D: { ...local, bounds: { ...local.bounds, x: Infinity } } },
    { ...entry, local2D: { ...local, bounds: { ...local.bounds, height: -1 } } },
    { ...entry, local2D: { ...local, bounds: { ...local.bounds, width: NaN } } },
    { ...entry, local2D: { ...local, bounds: { ...local.bounds, x: Number.MAX_VALUE, width: Number.MAX_VALUE } } },
    { ...entry, local2D: { ...local, bounds: { ...local.bounds, x: 1e20, width: 1 } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, frameId: "" } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, width: 0 } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, height: Infinity } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, scaleFactor: -1 } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, origin: "centerish" } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, xAxis: "positive_up" } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, screenOffsetX: 10, screenOffsetY: null } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, unit: "world" } } },
    { ...entry, local2D: { ...local, frame: { ...local.frame, space: "unknown" } } },
  ];
  const goals: ContextGuidanceGoal[] = ["structure", "local_geometry", "world_geometry", "event_history"];
  for (const value of malformed) {
    for (const goal of goals) {
      assert.deepEqual(decide(withGeometry(update, value), goal, true), {
        elementId: "chosen", recommendation: "uncertain", reason: "inconsistent_evidence",
      });
    }
  }
});

test("world-only evidence must be finite, unambiguously dimensional and not claim a screen projection", () => {
  const world = new CoordinateFrame({ frameId: "world2", space: CoordinateSpace.GAME_WORLD,
    unit: CoordinateUnit.WORLD, width: 100, height: 100 });
  const world3D = { frameId: "world3", basis: "right_handed_y_up", unit: "world", bounds: { ...bounds, z: 3, depth: 6 } };
  const update = selectedUpdate(), entry = update.geometry![0];
  const samples = [
    { ...entry, world3D }, // simultaneous local and world frames don't establish projection
    { ...entry, local2D: { frame: world, bounds }, world3D }, // ambiguous two world dimensions
    { ...entry, local2D: null, world3D: { ...world3D, frameId: "" } },
    { ...entry, local2D: null, world3D: { ...world3D, basis: "left_handed" } },
    { ...entry, local2D: null, world3D: { ...world3D, unit: "pixel" } },
    { ...entry, local2D: null, world3D: { ...world3D, bounds: null } },
    { ...entry, local2D: null, world3D: { ...world3D, bounds: { ...world3D.bounds, depth: -1 } } },
    { ...entry, local2D: null, world3D: { ...world3D, bounds: { ...world3D.bounds, z: Infinity } } },
    { ...entry, local2D: null, world3D: { ...world3D, bounds: { ...world3D.bounds, z: 1e10 } } },
    { ...entry, local2D: { frame: { ...world, unit: "pixel" }, bounds }, world3D: null },
    { ...entry, local2D: { frame: { ...world, screenOffsetX: 0, screenOffsetY: 0 }, bounds }, world3D: null },
  ];
  for (const sample of samples) {
    const value = withGeometry({ ...update, diagnoses: [] }, sample);
    assert.equal(decide(value, "world_geometry").reason, "inconsistent_evidence");
    assert.equal(decide(value, "local_geometry", true).reason, "inconsistent_evidence");
    assert.equal(decide(value, "structure").reason, "inconsistent_evidence");
  }
});

test("contradictory diagnostic claims or mismatched geometry never justify sufficiency", () => {
  const update = selectedUpdate();
  const diagnosis = update.diagnoses[0];
  const inside = diagnosis.findings.find(f => f.code === "inside_frame")!;
  const visibility = diagnosis.findings.find(f => f.code === "visibility_unreported")!;
  const malformed: unknown[] = [
    { ...diagnosis, schemaVersion: 2 },
    { ...diagnosis, findings: [null] },
    { ...diagnosis, findings: [{ ...inside, code: "clickable" }] },
    { ...diagnosis, findings: [{ ...inside, basis: "reported" }] },
    { ...diagnosis, findings: [{ ...inside, evidence: null }] },
    { ...diagnosis, findings: [{ ...inside, geometryIssue: "bounds_unreported" }] },
    { ...diagnosis, findings: [inside, inside] },
    { ...diagnosis, findings: [inside, { ...inside, code: "outside_frame" }] },
    { ...diagnosis, findings: [{ ...inside, code: "outside_frame" }] }, // numbers show inside
    { ...diagnosis, findings: [{ ...inside, code: "zero_area" }] },
    { ...diagnosis, findings: [visibility, { ...visibility, code: "visibility_reported_hidden", basis: "reported" }] },
    { ...diagnosis, findings: [{ ...visibility, code: "not_observed", basis: "reported" }] },
    { ...diagnosis, findings: [{ ...visibility, code: "geometry_unavailable", geometryIssue: "bounds_unreported" }] },
    { ...diagnosis, findings: [{ ...visibility, code: "geometry_unavailable", geometryIssue: "world_geometry_only" }] },
    { ...diagnosis, continuity: "no_longer_observed" },
  ];
  for (const value of malformed) {
    const altered = { ...update, diagnoses: [value] as unknown as StructuralContextUpdate["diagnoses"] };
    assert.equal(decide(altered, "structure").reason, "inconsistent_evidence");
    assert.equal(decide(altered, "local_geometry", true).reason, "inconsistent_evidence");
  }
  const noBox = withGeometry(update, { ...update.geometry![0], local2D: null });
  assert.equal(decide(noBox, "local_geometry", true).reason, "inconsistent_evidence");
  const noBounds = new StructuralContextSession(scope).accept(snapshot({
    elements: [{ elementId: "chosen", role: "button", visible: true }],
  }), ["chosen"], ["chosen"]);
  const unavailable = noBounds.diagnoses[0].findings[0];
  const ambiguous = { ...noBounds, diagnoses: [{ ...noBounds.diagnoses[0], findings: [
    unavailable, { ...unavailable, geometryIssue: "bounds_invalid" as const },
  ] }] };
  assert.equal(decide(ambiguous, "local_geometry", true).reason, "inconsistent_evidence");
});

test("malformed sample envelopes and selection identity are ValidationError, not arbitrary exceptions", () => {
  const update = selectedUpdate();
  const malformed: unknown[] = [
    null, { ...update, observation: { ...update.observation, capturedAt: 10 } },
    { ...update, sampleSequence: 0 }, { ...update, sampleSequence: 2 },
    { ...update, delta: undefined }, { ...update, delta: [] },
    { ...update, eventSummary: null },
    { ...update, eventSummary: { ...update.eventSummary, truncated: "false" } },
    { ...update, eventSummary: { ...update.eventSummary, coverage: "complete" } },
    { ...update, eventSummary: { ...update.eventSummary, gap: "lookback_exceeded" } },
    { ...update, eventSummary: { ...update.eventSummary, counts: [
      { kind: "page_loaded", count: 1 }, { kind: "page_loaded", count: 1 },
    ] } },
    { ...update, diagnoses: [null] }, { ...update, diagnoses: [undefined] },
    { ...update, geometry: null }, { ...update, geometry: new Array(1) },
  ];
  for (const input of malformed) {
    assert.throws(() => decide(input as StructuralContextUpdate, "structure", true), { name: "ValidationError" });
  }
  assert.throws(() => guideStructuralContext(update, [{ elementId: "chosen", goal: "local_geometry", visualSurfaceConfirmed: "yes" } as never], options),
    { name: "ValidationError" });
  assert.throws(() => guideStructuralContext(update, [], null as never), { name: "ValidationError" });
});

test("selected evidence contradictions in delta do not establish observed presence", () => {
  const session = new StructuralContextSession(scope);
  session.accept(snapshot({ elements: [] }));
  const current = session.accept(snapshot({ observationId: "next" }), ["chosen"], ["chosen"], ["chosen"]);
  const delta = current.delta!;
  assert.equal(decide(current, "local_geometry").reason, "local_geometry_reported");
  const changed = { ...current, delta: { ...delta, changes: [
    { subject: "element" as const, id: "chosen", kind: "no_longer_observed" as const, fields: [] },
  ] } };
  assert.equal(decide(changed, "local_geometry").reason, "inconsistent_evidence");
  assert.throws(() => decide({ ...current, delta: { ...delta, changes: [...delta.changes, ...delta.changes] } }, "local_geometry"),
    { name: "ValidationError" });
});

test("valid host world diagnoses and document-local geometry remain useful without claiming a projection", () => {
  const world = new CoordinateFrame({ frameId: "world2", space: CoordinateSpace.GAME_WORLD,
    unit: CoordinateUnit.WORLD, width: 100, height: 100 });
  for (const [example, reason] of [
    [{ frames: [world], elements: [{ elementId: "chosen", role: "entity", frameId: world.frameId, bounds }] }, "world_2d_reported"],
    [{ frames: [], elements: [{ elementId: "chosen", role: "entity", worldGeometry3D: {
      frameId: "world3", basis: "right_handed_y_up" as const, unit: "world" as const, bounds: { ...bounds, z: 3, depth: 6 },
    } }] }, "world_3d_reported"],
  ] as const) {
    const update = new StructuralContextSession(scope).accept(snapshot({
      frames: [...example.frames], elements: [...example.elements],
    }), ["chosen"], ["chosen"]);
    assert.equal(decide(update, "world_geometry").reason, reason);
    assert.equal(decide(update, "local_geometry", true).reason, "world_geometry_has_no_local_projection");
  }
  const document = new CoordinateFrame({ frameId: "doc", space: CoordinateSpace.DOCUMENT, width: 1000, height: 1000 });
  const update = new StructuralContextSession(scope).accept(snapshot({ frames: [document],
    elements: [{ elementId: "chosen", role: "document-element", frameId: document.frameId, bounds }] }), ["chosen"], ["chosen"]);
  assert.equal(decide(update, "local_geometry").reason, "local_geometry_reported");
  // A legitimate zero-area rectangle remains reported structure, not local usable area.
  const zero = new StructuralContextSession(scope).accept(snapshot({
    elements: [{ elementId: "chosen", role: "button", frameId: frame.frameId, bounds: { ...bounds, width: 0 } }],
  }), ["chosen"], ["chosen"]);
  assert.equal(decide(zero, "structure").reason, "target_observed");
  assert.equal(decide(zero, "local_geometry", true).reason, "local_geometry_unavailable");
});
