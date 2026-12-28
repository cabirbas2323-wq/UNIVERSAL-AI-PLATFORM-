import assert from "node:assert/strict";
import { test } from "node:test";
import { createBedrockPublisher } from "../integrations/minecraft-bedrock/publisher.mjs";
import { MINECRAFT_BEDROCK_PREFIX } from "../dist/adapters/minecraft-bedrock.js";
import { createLocalGameStream } from "../dist/adapters/game-stream/local.js";
import { createGamePublisher, legacyGameSample } from "../dist/adapters/game-stream/publisher.js";
import { StructuralContextSession } from "../dist/environment/context.js";

test("simulated Bedrock SDK through the stream, including fresh reconnect and dimension isolation", async () => {
  const scope = { environmentId: "bedrock-demo", instanceId: "world-1",
    frame: { id: "overworld", unit: "block", basis: "right_handed_y_up" } };
  const dimension = { id: "minecraft:overworld" };
  let now = Date.now();
  let canObserve = true;
  let canShare = true;
  const source = createBedrockPublisher({ ...scope, dimensionId: dimension.id,
    canShare: () => canShare, now: () => now });
  const stream = createLocalGameStream({ scope, canPublish: () => true, canShareEntity: id => id === "opaque-1",
    canObserve: actor => canObserve && actor === "fixture-agent", now: () => now });
  const actor = { environmentId: scope.environmentId, requestedBy: "fixture-agent" };
  const tested = { dimension, isValid: true, location: { x: 4, y: 62, z: 1 },
    getAABB() { return { center: this.location, extent: { x: 0.5, y: 1, z: 0.5 } }; } };
  const differentDimension = { ...tested, dimension: { id: "minecraft:nether" } };
  const entries = [{ id: "opaque-1", role: "player", entity: tested },
    { id: "disallowed-dimension", role: "player", entity: differentDimension }];
  const context = new StructuralContextSession({ environmentId: scope.environmentId,
    adapterId: stream.adapter.descriptor.adapterId });
  let publisher = createGamePublisher(scope, stream.attach());
  const publish = (tick, collided) => {
    now += 50;
    const line = source({ tick, entries, collided });
    return publisher.publish(legacyGameSample(JSON.parse(line.slice(MINECRAFT_BEDROCK_PREFIX.length)), scope));
  };
  assert.ok(publish(1, []));
  const initial = await stream.adapter.observe(actor);
  assert.equal(initial.elements.length, 1);
  context.accept(initial);
  tested.location = { ...tested.location, z: 5 };
  assert.ok(publish(2, [tested, differentDimension]));
  const position = await stream.adapter.observe(actor);
  assert.equal(position.elements[0].worldGeometry3D.bounds.z, 4.5);
  assert.deepEqual(context.accept(position).eventSummary.counts,
    [{ kind: "entity_moved", count: 1 }, { kind: "collision_reported", count: 1 }]);
  publisher.close();
  publisher = createGamePublisher(scope, stream.attach());
  canShare = false;
  assert.ok(publish(3, [tested]));
  canObserve = false;
  await assert.rejects(stream.adapter.observe(actor), { statusCode: 403 });
  canObserve = true;
  const revoked = await stream.adapter.observe(actor);
  assert.equal(revoked.elements.length, 0);
  assert.equal(revoked.events.length, 0);
  assert.equal(revoked.metadata.elementsTruncated, true);
  assert.equal(context.accept(revoked).eventSummary.truncated, true);
  canShare = true;
  assert.ok(publish(4, []));
  const restored = await stream.adapter.observe(actor);
  assert.equal(restored.elements.length, 1);
  assert.equal(restored.elements[0].worldGeometry3D.bounds.z, 4.5);
  assert.equal(restored.events.length, 0);

  stream.close();
});
