import { createLocalGameStream } from "../dist/adapters/game-stream/local.js";
import { createGamePublisher } from "../dist/adapters/game-stream/publisher.js";
import { StructuralContextSession } from "../dist/environment/context.js";

const scope = {
  environmentId: "example-room", instanceId: "example-world",
  frame: { id: "main", basis: "right_handed_y_up", unit: "world" },
};
const allowed = new Set(["demo-player", "demo-obstacle"]);
const stream = createLocalGameStream({
  scope,
  canPublish: () => true, // Only this in-process fixture owns the port.
  canObserve: actor => actor === "demo-agent",
  canShareEntity: id => allowed.has(id),
});
const publisher = createGamePublisher(scope, stream.attach());
const context = new StructuralContextSession({ environmentId: scope.environmentId,
  adapterId: stream.adapter.descriptor.adapterId });
try {
  const captured = Date.now();
  for (const tick of [1, 2]) {
    const capturedAt = new Date(tick === 1 ? captured : Math.max(Date.now(), captured + 1)).toISOString();
    const entities = [
      { id: "demo-player", role: "player", x: tick, y: 0, z: 0, width: 1, height: 2, depth: 1 },
      { id: "demo-obstacle", role: "obstacle", x: 12, y: 0, z: 0, width: 2, height: 2, depth: 2 },
    ];
    const sample = { tick, capturedAt, entities, truncated: false, paused: false,
      events: tick === 1 ? [] : [{ kind: "entity_moved", tick, occurredAt: capturedAt }] };
    if (!publisher.publish(sample)) throw new Error("Unexpected demo backpressure");
    const observation = await stream.adapter.observe({ environmentId: scope.environmentId, requestedBy: "demo-agent" });
    const update = context.accept(observation);
    console.log(JSON.stringify({ tick, count: observation.elements.length, events: update.eventSummary.counts,
      changed: update.delta?.changes.length ?? 0 }));
  }
} finally {
  stream.close();
}
