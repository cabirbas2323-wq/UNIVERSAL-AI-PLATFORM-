import assert from "node:assert/strict";
import { test } from "node:test";
import { compareStructuralObservations, diagnoseStructuralElement, StructuralContextSession } from "../environment/context.js";
import { guideStructuralContext } from "../environment/context-guidance.js";
import { CoordinateFrame, CoordinateSpace } from "../environment/coordinates.js";
import type { ElementSnapshot, EnvironmentObservation, WorldGeometry3D } from "../environment/models.js";
import { ValidationError } from "../platform/models.js";

const scope = { adapterId: "index-fixture", environmentId: "index-view" };
const time = Date.parse("2026-12-28T12:00:00.000Z");
const local = new CoordinateFrame({ frameId: "v", space: CoordinateSpace.VIEWPORT, width: 800, height: 600 });
const world = new CoordinateFrame({ frameId: "w", space: CoordinateSpace.GAME_WORLD, width: 250, height: 250 });
const box = { x: 12, y: 20, width: 5, height: 6 };
const aabb: WorldGeometry3D = { frameId: "world3", basis: "right_handed_y_up", unit: "world",
  bounds: { ...box, z: 4, depth: 3 } };
function element(elementId: string, changes: Partial<ElementSnapshot> = {}): ElementSnapshot {
  return { elementId, role: "button", frameId: "v", bounds: { ...box },
    label: "private-label-canary", attributes: { secret: "private-attribute-canary" }, ...changes };
}
function sample(elements: ElementSnapshot[], revision = 1): EnvironmentObservation {
  return { ...scope, observationId: "sample-" + revision, capturedAt: new Date(time + revision).toISOString(),
    frames: [local, world], elements, evidence: [], events: [],
    metadata: { elementsTruncated: false, windowActive: false, private: "private-metadata-canary" } };
}

test("one selected projection index preserves 64-target order, diagnosis equivalence, privacy and detached geometry across samples", () => {
  const nodes = [
    element("local"), element("two", { frameId: "w" }),
    element("three", { frameId: null, bounds: null, worldGeometry3D: aabb }),
    element("mixed", { worldGeometry3D: aabb }),
    element("missing-frame", { frameId: "missing" }),
    element("bad-bounds", { bounds: { ...box, width: -1 } }),
    element("zero-area", { bounds: { ...box, height: 0 } }),
    ...Array.from({ length: 56 }, (_, n) => element("node-" + n, { enabled: n % 2 === 0 })),
    element("not-selected"),
  ];
  const targets = ["absent", ...nodes.slice(0, 63).reverse().map(e => e.elementId)];
  assert.equal(targets.length, 64);
  const session = new StructuralContextSession(scope);
  const first = sample(nodes);
  const result = session.accept(first, targets, targets, targets);
  assert.deepEqual(result.diagnoses, targets.map(id => diagnoseStructuralElement(first, id)));
  assert.deepEqual(result.geometry?.map(g => g.elementId), targets);
  assert.equal(result.geometry?.length, 64);
  assert.doesNotMatch(JSON.stringify(result), /private-.*-canary|not-selected/);
  const geometry = (id: string) => result.geometry!.find(g => g.elementId === id)!;
  assert.equal(geometry("absent").presence, "not_observed");
  assert.equal(geometry("missing-frame").local2D, null);
  assert.equal(geometry("bad-bounds").local2D, null);
  assert.equal(geometry("two").local2D?.frame.space, CoordinateSpace.GAME_WORLD);
  assert.deepEqual(geometry("three").world3D, aabb);
  assert.equal(geometry("three").local2D, null);
  assert.equal(guideStructuralContext(result, [{ elementId: "mixed", goal: "local_geometry", visualSurfaceConfirmed: true }],
    { nowMs: time + 1 }).targets[0].reason, "inconsistent_evidence");
  // Mutating source and returned geometry cannot alter the retained baseline
  // or another target's independent projection.
  (nodes[0].bounds as { x: number }).x = 700;
  (geometry("local").local2D!.bounds as { x: number }).x = 123;
  assert.equal(geometry("node-1").local2D?.bounds.x, box.x);
  const replacement = sample(nodes.filter(e => e.elementId !== "three"), 2);
  const next = session.accept(replacement, targets, targets, targets);
  assert.equal(next.sampleSequence, 2);
  assert.equal(next.delta?.previous.observationId, "sample-1");
  assert.ok(next.delta?.changes.some(c => c.id === "local" && c.fields.includes("bounds")));
  assert.equal(next.geometry?.find(g => g.elementId === "local")?.local2D?.bounds.x, 700);
  assert.equal(next.geometry?.find(g => g.elementId === "three")?.presence, "not_observed");
  assert.equal(next.diagnoses.find(d => d.elementId === "three")?.continuity, "no_longer_observed");
  assert.doesNotMatch(JSON.stringify(next), /private-.*-canary|not-selected/);
});

test("invalid unselected geometry, duplicate identities/selection, and detached-clone duplicate leave no reusable partial index", () => {
  const session = new StructuralContextSession(scope);
  const targets = ["a", "b"];
  const nodes = [element("a"), element("b"), element("unselected")];
  session.accept(sample(nodes), targets, targets, targets);
  const malformedWorld = { ...aabb, bounds: { ...aabb.bounds, z: NaN } };
  assert.throws(() => session.accept(sample([...nodes.slice(0, 2),
    element("unselected", { worldGeometry3D: malformedWorld })], 2), targets, targets, targets), ValidationError);
  assert.throws(() => session.accept(sample([...nodes, element("unselected")], 2), targets, targets, targets), ValidationError);
  assert.throws(() => session.accept(sample(nodes, 2), ["a", "a"], targets, targets), ValidationError);
  assert.throws(() => session.accept(sample(nodes, 2), targets, ["a", ""], targets), ValidationError);
  const next = session.accept(sample(nodes, 2), targets, targets, targets);
  assert.equal(next.sampleSequence, 2);
  assert.equal(next.delta?.previous.observationId, "sample-1");
  assert.deepEqual(next.geometry?.map(g => g.elementId), targets);

  // The raw identity pre-check is not a substitute for validating the detached
  // snapshot. A host object that changes its identity as it is copied still
  // cannot create duplicate keys in the first accepted selection index.
  const fresh = new StructuralContextSession(scope);
  let idReads = 0;
  const unstable: ElementSnapshot = {
    ...element("unstable"),
    get elementId() { return ++idReads === 1 ? "temporary" : "a"; },
  };
  assert.throws(() => fresh.accept(sample([element("a"), unstable]), ["a"], ["a"]), ValidationError);
  assert.equal(fresh.accept(sample(nodes), targets, targets).sampleSequence, 1);
});

test("shared delta/selection maps retain detached snapshot validation and independent request scope", () => {
  const session = new StructuralContextSession(scope);
  const first = sample([element("a"), element("b"), element("c")]);
  assert.equal(session.accept(first).delta, null);
  const second = sample([element("a", { enabled: false }), element("c", { bounds: { ...box, x: 42 } })], 2);
  const update = session.accept(second, ["b", "a"], ["c", "b"], ["a"]);
  assert.deepEqual(update.delta, compareStructuralObservations(first, second, ["a"]));
  assert.deepEqual(update.delta?.changes.map(c => c.id), ["a"]);
  assert.equal(update.diagnoses[0].continuity, "no_longer_observed");
  assert.deepEqual(update.geometry?.map(g => g.presence), ["observed", "not_observed"]);
  // Both raw and cloned source are checked. An unstable getter that changes
  // the detached snapshot ID must not commit an unauthorized new baseline.
  let read = 0;
  const malformed: EnvironmentObservation = {
    ...sample([element("a")], 3),
    get observationId() { return ++read === 1 ? "sample-3" : ""; },
  };
  assert.throws(() => session.accept(malformed, ["a"], ["a"], ["a"]), ValidationError);
  const selection = ["a"];
  let idReads = 0;
  const unstableTarget = { ...element("a"),
    get elementId() { if (++idReads === 2) selection.push("a"); return "a"; } };
  assert.throws(() => session.accept(sample([unstableTarget], 3), ["a"], ["a"], selection), ValidationError);
  const third = sample([element("a"), element("b")], 3);
  assert.throws(() => session.accept({ ...third, capturedAt: first.capturedAt }, ["a"]), ValidationError);
  const next = session.accept(third, ["b"], ["b"], ["b"]);
  assert.equal(next.sampleSequence, 3);
  assert.equal(next.delta?.previous.observationId, "sample-2");
  assert.deepEqual(next.delta, compareStructuralObservations(second, third, ["b"]));
  session.reset();
  const clean = session.accept(third, ["b"], ["b"], ["b"]);
  assert.equal(clean.sampleSequence, 1);
  assert.equal(clean.delta, null);
  assert.equal(clean.diagnoses[0].continuity, undefined);
});
