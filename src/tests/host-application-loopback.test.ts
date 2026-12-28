import assert from "node:assert/strict";
import { test } from "node:test";
import { startHostApplicationLoopbackFixture } from "../environment/examples/host-application-loopback.js";

test("host selector, Context routes and typed client exchange only selected structural evidence", async () => {
  const fixture = await startHostApplicationLoopbackFixture();
  try {
    const { client, scope } = fixture;
    const id = await fixture.selectSharedElement();
    const request = { ...scope, diagnoseElementIds: [id], geometryElementIds: [id], deltaElementIds: [id] };
    const initial = await client.observe(request);
    assert.equal(initial.delta, null);
    assert.equal(initial.geometry?.[0].local2D?.bounds.x, 20);
    assert.equal(initial.geometry?.[0].local2D?.frame.screenOffsetX, null);
    assert.equal(initial.geometry?.[0].world3D, null);
    assert.ok(initial.diagnoses[0].findings.some(finding => finding.code === "inside_frame"));
    fixture.movePrivate(222);
    assert.deepEqual((await client.observe(scope)).delta?.changes, []);
    fixture.moveShared(385);
    const moved = await client.observe(request);
    assert.deepEqual(moved.delta?.changes, [{ subject: "element", id, kind: "changed", fields: ["bounds"] }]);
    assert.equal(moved.geometry?.[0].local2D?.bounds.x, 385);
    assert.ok(moved.diagnoses[0].findings.some(finding => finding.code === "partly_outside_frame"));

    fixture.replaceView();
    const replaced = await client.observe(request);
    assert.equal(replaced.delta?.documentBoundaryChanged, true);
    assert.deepEqual(replaced.geometry, [{ elementId: id, presence: "not_observed", local2D: null, world3D: null }]);
    assert.equal(replaced.diagnoses[0].continuity, "document_boundary");
    assert.notEqual(await fixture.selectSharedElement(), id);
    const transmitted = [initial, moved, replaced];
    for (const update of transmitted) {
      assert.doesNotMatch(JSON.stringify(update), /private-inventory|unshared-row|shared-item|private-item|fixture-view/);
      assert.equal("elements" in update, false);
    }
  } finally {
    await fixture.close();
  }
});

test("loopback owner and host scope, entity revocation, reset and stale data are isolated", async () => {
  const fixture = await startHostApplicationLoopbackFixture();
  try {
    const { client, nonOwnerClient, scope } = fixture;
    const requestsBeforeDenials = fixture.reads();
    const anonymous = await fetch(fixture.origin + "/api/environment/context/observe", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope),
    });
    assert.equal(anonymous.status, 401);
    await anonymous.arrayBuffer();
    await assert.rejects(nonOwnerClient.observe(scope), { status: 403 });
    await assert.rejects(nonOwnerClient.reset(scope), { status: 403 });
    await assert.rejects(client.observe({ ...scope, adapterId: "unregistered" }), { status: 404 });
    assert.equal(fixture.reads(), requestsBeforeDenials);
    await assert.rejects(client.observe({ ...scope, environmentId: "other" }), { status: 502 });
    assert.equal(fixture.reads(), requestsBeforeDenials);

    const id = await fixture.selectSharedElement();
    const selected = { ...scope, diagnoseElementIds: [id], geometryElementIds: [id], deltaElementIds: [id] };
    assert.equal((await client.observe(selected)).sampleSequence, 1);
    fixture.shareShared(false);
    const revokedEntity = await client.observe(selected);
    assert.equal(revokedEntity.geometry?.[0].presence, "not_observed");
    assert.equal(revokedEntity.diagnoses[0].continuity, "document_boundary");
    assert.equal(revokedEntity.delta?.coverage, "bounded_or_unknown");
    assert.equal(revokedEntity.delta?.changes.some(change => change.subject === "element"), false);

    fixture.allowOwner(false);
    await assert.rejects(client.observe(selected), { status: 403 });
    await assert.rejects(client.reset(scope), { status: 403 });
    fixture.allowOwner(true);
    fixture.allowHostReader(false);
    await assert.rejects(client.observe(selected), { status: 404 });
    assert.deepEqual(await client.reset(scope), { reset: true, pendingObservation: false });
    fixture.allowHostReader(true);
    fixture.shareShared(true);
    const restoredId = await fixture.selectSharedElement();
    assert.notEqual(restoredId, id);
    const restored = { ...scope, geometryElementIds: [restoredId], deltaElementIds: [restoredId] };
    const afterReset = await client.observe(restored);
    assert.equal(afterReset.sampleSequence, 1);
    assert.equal(afterReset.delta, null);
    fixture.expireState();
    await assert.rejects(client.observe(selected), { status: 502 });
    fixture.moveShared(120);
    const fresh = await client.observe(restored);
    assert.equal(fresh.sampleSequence, 1);
    assert.equal(fresh.delta, null);
    assert.equal(fresh.geometry?.[0].local2D?.bounds.x, 120);
  } finally {
    await fixture.close();
  }
});

test("host scope loss during a live HTTP observation suppresses state and leaves a fresh baseline", async () => {
  let hold = false;
  let announce = () => {};
  let resume = () => {};
  const entered = new Promise<void>(resolve => { announce = resolve; });
  const ready = new Promise<void>(resolve => { resume = resolve; });
  const fixture = await startHostApplicationLoopbackFixture({
    async beforeRead() {
      if (hold) {
        announce();
        await ready;
      }
    },
  });
  try {
    const { client, scope } = fixture;
    assert.equal((await client.observe(scope)).sampleSequence, 1);
    hold = true;
    const pending = client.observe(scope);
    const rejected = assert.rejects(pending, { status: 502 });
    await entered;
    fixture.allowHostReader(false);
    resume();
    await rejected;
    fixture.allowHostReader(true);
    assert.equal((await client.observe(scope)).delta, null);
  } finally {
    resume();
    await fixture.close();
  }
});

test("entity policy isolates two owners and seals pre-revocation references after regrant", async () => {
  const fixture = await startHostApplicationLoopbackFixture();
  try {
    const { client, secondOwnerClient, scope } = fixture;
    const ownerId = await fixture.selectSharedElement();
    const secondId = await fixture.selectSharedElement("fixture-owner-2");
    const request = { ...scope, geometryElementIds: [ownerId, secondId], diagnoseElementIds: [secondId] };
    const first = await client.observe(request);
    assert.equal(first.geometry?.[0].local2D?.bounds.x, 20);
    assert.deepEqual(first.geometry?.[1], { elementId: secondId, presence: "not_observed", local2D: null, world3D: null });
    assert.ok(first.diagnoses[0].findings.some(finding => finding.code === "observation_bounded_or_unknown"));
    assert.equal(first.eventSummary.truncated, true);
    const other = await secondOwnerClient.observe(request);
    assert.deepEqual(other.geometry?.[0], { elementId: ownerId, presence: "not_observed", local2D: null, world3D: null });
    assert.equal(other.geometry?.[1].local2D?.bounds.x, 100);

    // The host advances only policy revision. No caller samples the denied interval.
    fixture.shareShared(false);
    fixture.shareShared(true);
    const next = await client.observe(request);
    assert.equal(next.delta?.documentBoundaryChanged, true);
    assert.equal(next.delta?.changes.some(change => change.subject === "element"), false);
    assert.equal(next.geometry?.every(item => item.presence === "not_observed"), true);
    const newId = await fixture.selectSharedElement();
    assert.notEqual(newId, ownerId);
    assert.equal((await client.observe({ ...scope, geometryElementIds: [newId] })).geometry?.[0].local2D?.bounds.x, 20);
    assert.doesNotMatch(JSON.stringify([first, other, next]), /private-inventory|unshared-row|shared-item|private-item/);
  } finally {
    await fixture.close();
  }
});
