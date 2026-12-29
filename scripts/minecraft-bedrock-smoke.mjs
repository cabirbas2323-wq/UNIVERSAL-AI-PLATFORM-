// Simulated Bedrock Entity API, real compiled UAP adapter and structural session.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBedrockPublisher } from "../integrations/minecraft-bedrock/publisher.mjs";
import { createMinecraftBedrockAdapter, MINECRAFT_BEDROCK_PREFIX } from "../dist/adapters/minecraft-bedrock.js";
import { StructuralContextSession } from "../dist/environment/context.js";

const environmentId = "bedrock-room";
const request = { environmentId, requestedBy: "agent-allowed" };
const ownerTime = Date.parse("2026-12-27T00:00:00.000Z");

function fixture() {
  let time = ownerTime;
  let reads = 0;
  let line;
  const publisher = createBedrockPublisher({
    environmentId, instanceId: "world-fixture", dimensionId: "minecraft:overworld",
    canShare: entity => entity.consent, now: () => time,
  });
  const adapter = createMinecraftBedrockAdapter({
    environmentId, authorize: actor => actor === request.requestedBy,
    readLine: async () => { reads++; return line; }, now: () => time,
  });
  return {
    adapter, reads: () => reads,
    publish: sample => { line = publisher(sample); return line; },
    assign: value => { line = value; },
    advance: ms => { time += ms; },
  };
}

function mockEntity() {
  return {
    isValid: true, consent: true, dimension: { id: "minecraft:overworld" },
    location: { x: -4, y: 65, z: 2 },
    nameTag: "private-name-fixture",
    getAABB() {
      return { center: { ...this.location, y: this.location.y + 1 }, extent: { x: 0.5, y: 1, z: 0.25 } };
    },
  };
}

test("publisher to common structural context, including geometry, events and privacy", async () => {
  const f = fixture();
  const entity = mockEntity();
  const entry = { id: "opaque-1", entity, role: "player" };
  let hiddenReads = 0;
  const hidden = { ...mockEntity(), consent: false, getAABB: () => { hiddenReads++; } };
  const otherDimension = { ...mockEntity(), dimension: { id: "minecraft:nether" } };
  const entries = [entry, { id: "hidden", entity: hidden, role: "npc" },
    { id: "other", entity: otherDimension, role: "npc" }];
  const context = new StructuralContextSession({ environmentId, adapterId: f.adapter.descriptor.adapterId });
  const first = f.publish({ tick: 10, entries, collided: [hidden] });
  assert.doesNotMatch(first, /private-name-fixture|hidden|other/);
  const sample = await f.adapter.observe(request);
  assert.equal(sample.elements.length, 1);
  assert.deepEqual(sample.frames, []);
  assert.equal(sample.metadata.elementsTruncated, true);
  assert.equal(sample.metadata.screenProjectionAvailable, false);
  assert.deepEqual(sample.elements[0].worldGeometry3D.bounds,
    { x: -4.5, y: 65, z: 1.75, width: 1, height: 2, depth: 0.5 });
  assert.deepEqual(sample.events, []);
  assert.equal(hiddenReads, 0);
  context.accept(sample);

  f.advance(50);
  entity.location.z = 5;
  f.publish({ tick: 11, entries, collided: [entity, hidden] });
  const moved = await f.adapter.observe(request);
  assert.equal(moved.elements[0].elementId, sample.elements[0].elementId);
  assert.equal(moved.elements[0].worldGeometry3D.bounds.z, 4.75);
  assert.deepEqual(moved.events.map(event => [event.eventType, event.payload]),
    [["entity_moved", {}], ["collision_reported", {}]]);
  const update = context.accept(moved);
  assert.ok(update.delta.changes.some(change => change.fields.includes("worldGeometry3D")));
  assert.equal(update.eventSummary.counts.length, 2);

  f.advance(50);
  entity.isValid = false;
  f.publish({ tick: 12, entries });
  const missing = await f.adapter.observe(request);
  assert.ok(context.accept(missing).delta.changes.some(change => change.kind === "no_longer_observed"));
});

test("permission gate runs before reads and discards an in-flight sample after revocation", async () => {
  const f = fixture();
  const line = f.publish({ tick: 1, entries: [] });
  await assert.rejects(f.adapter.observe({ ...request, requestedBy: "outsider" }), { statusCode: 403 });
  await assert.rejects(f.adapter.observe({ ...request, environmentId: "other-room" }), { statusCode: 403 });
  assert.equal(f.reads(), 0);

  let permitted = true;
  let release;
  const adapter = createMinecraftBedrockAdapter({
    environmentId, authorize: () => permitted,
    readLine: () => new Promise(resolve => { release = resolve; }), now: () => ownerTime,
  });
  const pending = adapter.observe(request);
  permitted = false;
  release(line);
  await assert.rejects(pending, { statusCode: 403 });
});

test("entry point rejects malformed, oversized, stale, cross-room and regressed data", async () => {
  const f = fixture();
  const first = f.publish({ tick: 4, entries: [] });
  await f.adapter.observe(request);
  for (const badLine of ["wrong {}", first + "\n", MINECRAFT_BEDROCK_PREFIX + "{",
    MINECRAFT_BEDROCK_PREFIX + "é".repeat(140_000)]) {
    f.assign(badLine);
    await assert.rejects(f.adapter.observe(request));
  }
  f.assign(first.replace(environmentId, "another-room"));
  await assert.rejects(f.adapter.observe(request), /scope/);
  f.assign(first.replace('"tick":4', '"tick":3'));
  await assert.rejects(f.adapter.observe(request), /tick moved backwards/);
  f.assign(first);
  f.advance(5001);
  await assert.rejects(f.adapter.observe(request), /stale/);
});

test("publisher bounds counts, rejects duplicate entries and does not advance after a failed tick", async () => {
  const f = fixture();
  const entries = Array.from({ length: 513 }, (_, i) => ({
    entity: mockEntity(), id: `opaque-${i}`, role: "object",
  }));
  assert.throws(() => f.publish({ tick: 1, entries: [entries[0], entries[0]] }), /duplicate/);
  f.publish({ tick: 1, entries, collided: entries.map(entry => entry.entity) });
  const sample = await f.adapter.observe(request);
  assert.equal(sample.elements.length, 512);
  assert.equal(sample.events.length, 128);
  assert.equal(sample.metadata.eventsTruncated, true);
  assert.throws(() => f.publish({ tick: 1, entries: [] }), /tick/);
});

for (const loss of ["invalid", "dimension", "consent"]) for (const phase of ["aabb", "location"]) {
  test("mid-read " + phase + " " + loss + " suppresses the synthetic Bedrock entity and event", async () => {
    const f = fixture();
    const entity = mockEntity();
    const entry = { id: "opaque", entity, role: "object" };
    const authority = { id: "sentinel", entity: mockEntity(), role: "object" };
    const context = new StructuralContextSession({ environmentId, adapterId: f.adapter.descriptor.adapterId });
    f.publish({ tick: 1, entries: [entry, authority] });
    const first = await f.adapter.observe(request);
    const selected = first.elements[0].elementId;
    context.accept(first, [selected], [selected], [selected]);
    f.advance(50);
    const original = entity.getAABB;
    const location = entity.location;
    location.x += 100;
    let lost = false, unapprovedLocationReads = 0;
    const lose = () => {
      lost = true;
      if (loss === "invalid") entity.isValid = false;
      if (loss === "dimension") entity.dimension = { id: "minecraft:nether" };
      if (loss === "consent") entity.consent = false;
    };
    entity.getAABB = function() {
      const result = { center: { ...location, y: location.y + 1 }, extent: { x: 0.5, y: 1, z: 0.25 } };
      if (phase === "aabb") lose();
      return result; // Read succeeded, but the source may no longer be valid/authorized.
    };
    Object.defineProperty(entity, "location", { configurable: true, get: () => {
      if (lost) unapprovedLocationReads++;
      if (phase === "location") lose();
      return location;
    }});
    const line = f.publish({ tick: 2, entries: [entry, authority], collided: [entity] });
    const frame = JSON.parse(line.slice(MINECRAFT_BEDROCK_PREFIX.length));
    assert.equal(unapprovedLocationReads, 0, "no location read after detected AABB authority loss");
    assert.equal(frame.truncated, true, loss);
    assert.deepEqual(frame.entities.map(e => e.id), ["sentinel"], loss);
    assert.deepEqual(frame.events, [], loss);
    const observed = await f.adapter.observe(request);
    assert.equal(observed.elements.length, 1, loss);
    assert.equal(observed.metadata.elementsTruncated, true, loss);
    const update = context.accept(observed, [selected], [selected], [selected]);
    assert.equal(update.delta.coverage, "bounded_or_unknown", loss);
    assert.equal(update.delta.changes[0].kind, "no_longer_observed", loss);
    assert.equal(update.diagnoses[0].continuity, "no_longer_observed", loss);
    assert.equal(update.geometry[0].presence, "not_observed", loss);
    // A later valid, explicitly shared sample is a fresh observation, with no
    // movement continuity inferred across the withheld interval.
    f.advance(50);
    entity.isValid = true; entity.dimension = { id: "minecraft:overworld" }; entity.consent = true;
    entity.getAABB = original;
    Object.defineProperty(entity, "location", { configurable: true, writable: true, value: location });
    entity.location.x += 100;
    f.publish({ tick: 3, entries: [entry, authority] });
    const recovered = await f.adapter.observe(request);
    assert.equal(recovered.elements.length, 2, loss);
    assert.equal(recovered.events.length, 0, loss);
    const fresh = context.accept(recovered, [selected], [selected], [selected]);
    assert.equal(fresh.delta.changes[0].kind, "first_observed", loss);
    assert.equal(fresh.geometry[0].presence, "observed", loss);
  });
}
