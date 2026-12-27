import assert from "node:assert/strict";
import test from "node:test";
import { CoordinateFrame, CoordinateSpace, CoordinateUnit } from "../environment/coordinates.js";
import { EnvironmentActionStatus, EvidenceSource, type EnvironmentObservation } from "../environment/models.js";
import { verifyStructuralAction, type StructuralExpectation } from "../environment/action-verification.js";

const start = Date.parse("2026-01-01T00:00:10Z");
const window = { actionId: "local-action-1", startedAtMs: start, completedAtMs: start + 100, verifiedAtMs: start + 200 };
const visibility: StructuralExpectation = { kind: "visibility", elementId: "opaque-1", expected: true };
const moving: StructuralExpectation = { kind: "position_changed", elementId: "opaque-1", minDistance: 5 };
function observation(before: boolean, patch: Partial<EnvironmentObservation> = {}): EnvironmentObservation {
  const capturedAt = new Date(before ? start - 100 : start + 150).toISOString();
  return {
    observationId: before ? "before" : "after", adapterId: "fake-adapter", environmentId: "fake-env", capturedAt,
    frames: [new CoordinateFrame({ frameId: "viewport", space: CoordinateSpace.VIEWPORT, width: 800, height: 600,
      screenOffsetX: null, screenOffsetY: null })],
    elements: [{ elementId: "opaque-1", role: "button", visible: !before, enabled: !before,
      frameId: "viewport", bounds: { x: before ? 1 : 4, y: before ? 2 : 6, width: 20, height: 10 },
      label: "secret label", attributes: { value: "private raw text" } }],
    events: [], evidence: [{ source: EvidenceSource.STRUCTURAL, capturedAt, description: "trusted adapter evidence" }],
    metadata: { pageOrigin: "https://example.invalid", pageTitle: "private page title" },
    ...patch,
  };
}
function changed(before: boolean, element: Partial<EnvironmentObservation["elements"][number]>): EnvironmentObservation {
  const o = observation(before);
  return { ...o, elements: [{ ...o.elements[0], ...element }] };
}
function verify(before = observation(true), after = observation(false), expectation = visibility) {
  return verifyStructuralAction(before, after, expectation, window);
}
function assertUnverified(result: ReturnType<typeof verify>, reason: string) {
  assert.equal(result.status, EnvironmentActionStatus.UNVERIFIED);
  assert.equal(result.reason, reason);
  assert.equal(result.evidenceRef, null);
}

test("visibility transition yields deterministic digest without private data", () => {
  const result = verify();
  assert.equal(result.status, EnvironmentActionStatus.SUCCEEDED);
  assert.match(result.evidenceRef!, /^structural:v1:sha256:[0-9a-f]{64}$/);
  assert.deepEqual(result, verify());
  const redacted = changed(false, { label: "other secret", attributes: { value: "different value" } });
  assert.deepEqual(result, verify(observation(true), redacted));
  assert.doesNotMatch(JSON.stringify(result), /secret|private|https:/);
  assert.notEqual(verifyStructuralAction(observation(true), observation(false), visibility, { ...window, actionId: "different" }).evidenceRef, result.evidenceRef);
});
test("hidden and enabled transitions require both explicit booleans", () => {
  const hidden: StructuralExpectation = { kind: "visibility", elementId: "opaque-1", expected: false };
  assert.equal(verify(changed(true, { visible: true }), changed(false, { visible: false }), hidden).status, EnvironmentActionStatus.SUCCEEDED);
  const enabled: StructuralExpectation = { kind: "enabled", elementId: "opaque-1", expected: true };
  assert.equal(verify(observation(true), observation(false), enabled).status, EnvironmentActionStatus.SUCCEEDED);
  assertUnverified(verify(changed(true, { enabled: undefined }), observation(false), enabled), "state_unreported");
  assertUnverified(verify(observation(true), changed(false, { visible: null })), "state_unreported");
});
test("same state already meeting goal is not success; contrary state is failed", () => {
  assertUnverified(verify(changed(true, { visible: true })), "already_satisfied");
  const result = verify(observation(true), changed(false, { visible: false }));
  assert.equal(result.status, EnvironmentActionStatus.FAILED);
  assert.equal(result.reason, "postcondition_not_met");
  assert.ok(result.evidenceRef);
});
test("absence and duplicate identities never prove hidden, even with nontruncated metadata", () => {
  const missing = observation(false, { elements: [], metadata: { pageOrigin: "https://example.invalid", elementsTruncated: false } });
  assertUnverified(verify(observation(true), missing, { kind: "visibility", elementId: "opaque-1", expected: false }), "target_missing_or_ambiguous");
  const actual = observation(false);
  assertUnverified(verify(observation(true), { ...actual, elements: [actual.elements[0], actual.elements[0]] }), "target_missing_or_ambiguous");
  assertUnverified(verify(observation(true), changed(false, { role: "textbox" })), "identity_mismatch");
});
test("adapter, target environment and navigation-origin mismatch fail closed", () => {
  assertUnverified(verify(observation(true), observation(false, { adapterId: "other" })), "scope_mismatch");
  assertUnverified(verify(observation(true), observation(false, { environmentId: "other" })), "scope_mismatch");
  assertUnverified(verify(observation(true), observation(false, { metadata: { pageOrigin: "https://other.invalid" } })), "origin_changed_or_unknown");
  assertUnverified(verify(observation(true), observation(false, { metadata: {} })), "origin_changed_or_unknown");
});
test("invalid, stale, pre-completion and replayed timestamps fail closed", () => {
  assertUnverified(verifyStructuralAction(observation(true), observation(false), visibility, { ...window, completedAtMs: start - 1 }), "invalid_time_window");
  assertUnverified(verifyStructuralAction(observation(true), observation(false), visibility, { ...window, verifiedAtMs: start + 70_000 }), "invalid_time_window");
  assertUnverified(verify(observation(true, { capturedAt: new Date(start - 60_001).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true, { capturedAt: new Date(start).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true), observation(false, { capturedAt: new Date(start + 99).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true), observation(false, { capturedAt: new Date(start + 201).toISOString() })), "stale_or_unordered_observation");
  assertUnverified(verify(observation(true), observation(false, { observationId: "before" })), "stale_or_unordered_observation");
});
test("fresh structural evidence rather than visual or stale evidence is required", () => {
  const o = observation(false);
  assertUnverified(verify(observation(true), { ...o, evidence: [{ ...o.evidence[0], source: EvidenceSource.VISUAL }] }), "structural_evidence_missing");
  assertUnverified(verify(observation(true, { evidence: [] }), o), "structural_evidence_missing");
  assertUnverified(verify(observation(true), { ...o, evidence: [{ ...o.evidence[0], capturedAt: new Date(start - 1).toISOString() }] }), "structural_evidence_missing");
});
test("position change uses identical explicit local coordinate frame and minimum distance", () => {
  assert.equal(verify(observation(true), observation(false), moving).status, EnvironmentActionStatus.SUCCEEDED);
  assert.equal(verify(observation(true), observation(false), { ...moving, minDistance: 6 }).status, EnvironmentActionStatus.FAILED);
  assertUnverified(verify(observation(true), observation(false), { ...moving, minDistance: NaN }), "invalid_input");
  assertUnverified(verify(observation(true), changed(false, { bounds: null }), moving), "geometry_unavailable");
  assertUnverified(verify(observation(true), changed(false, { bounds: { x: 4, y: 6, width: 0, height: 10 } }), moving), "geometry_unavailable");
});
test("frame resize, offset or scale changes cannot prove position change", () => {
  const af = observation(false).frames[0];
  for (const change of [{ width: 801 }, { scaleFactor: 2 }, { screenOffsetX: 10, screenOffsetY: 10 }]) {
    assertUnverified(verify(observation(true), observation(false, { frames: [new CoordinateFrame({ ...af, ...change })] }), moving), "frame_changed");
  }
  assertUnverified(verify(observation(true), observation(false, { frames: [af, af] }), moving), "geometry_unavailable");
  assertUnverified(verify(observation(true), changed(false, { frameId: "other" }), moving), "frame_changed");
  assertUnverified(verify(observation(true), observation(false, { frames: [new CoordinateFrame({ ...af, space: CoordinateSpace.GAME_WORLD, unit: CoordinateUnit.WORLD })] }), moving), "geometry_unavailable");
});

test("action verification refuses same-origin document replacement and unknown identity", () => {
  const a = observation(true,{metadata:{pageOrigin:"https://example.invalid",documentIdentity:"a".repeat(64)}});
  for(const documentIdentity of ["b".repeat(64), undefined, "bad"]) {
    const b = observation(false,{metadata:{pageOrigin:"https://example.invalid",documentIdentity}});
    assertUnverified(verify(a,b), "document_changed_or_unknown");
  }
});
