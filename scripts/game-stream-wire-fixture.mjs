// Use with the deterministic Java and C# fixtures. Only reads a trusted local pipe.
import assert from "node:assert/strict";
import { readLocalGameLines } from "../dist/adapters/game-stream/engine-lines.js";
import { createLocalGameStream } from "../dist/adapters/game-stream/local.js";
import { createGamePublisher, legacyGameSample } from "../dist/adapters/game-stream/publisher.js";
import { StructuralContextSession } from "../dist/environment/context.js";

const profile = process.argv[2];
assert.ok(profile === "java" || profile === "unity");
const prefix = profile === "java" ? "UAP_MINECRAFT_JAVA_V1 " : "UAP_UNITY_V1 ";
const scope = { environmentId: "fixture-room", instanceId: "fixture-world",
  frame: { id: "main", basis: "right_handed_y_up", unit: profile === "java" ? "block" : "world" } };
const expects = profile === "java" ? [2, 4] : [-8, -9, null];
const actor = { requestedBy: "fixture-agent", environmentId: scope.environmentId };
let now = Date.parse("2026-12-27T00:00:00.000Z");
const stream = createLocalGameStream({ scope, canPublish: () => true,
  canShareEntity: id => id === (profile === "java" ? "fixture-box" : "opaque-1"),
  canObserve: id => id === actor.requestedBy, now: () => now });
const publisher = createGamePublisher(scope, stream.attach());
const context = new StructuralContextSession({ environmentId: scope.environmentId,
  adapterId: stream.adapter.descriptor.adapterId });
let count = 0;
try {
  for await (const line of readLocalGameLines(process.stdin, prefix)) {
    const value = legacyGameSample(JSON.parse(line.slice(prefix.length)), scope);
    now = Date.parse(value.capturedAt);
    assert.ok(count < expects.length && publisher.publish(value));
    const observation = await stream.adapter.observe(actor);
    const box = observation.elements[0]?.worldGeometry3D.bounds;
    const coordinate = profile === "java" ? box?.x : box?.z;
    assert.equal(coordinate ?? null, expects[count]);
    const update = context.accept(observation);
    if (count === 1) assert.deepEqual(update.eventSummary.counts, [{ kind: "entity_moved", count: 1 }]);
    count++;
  }
  assert.equal(count, expects.length);
  console.log(`PASS ${profile} fixture pipe -> V2 validation -> UAP stream and structural context (${count} samples)`);
} finally {
  stream.close();
}
