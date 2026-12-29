// Bedrock Script API publisher. Call on the server script thread.
// No world discovery, command execution, storage or transport.
const prefix = "UAP_MINECRAFT_BEDROCK_V1 ";
const maxEntities = 512;
const maxEvents = 128;
const opaqueId = /^[A-Za-z0-9:_-]{1,120}$/;
const roles = new Set(["player", "npc", "obstacle", "object", "zone"]);

function readEntity(entity, dimensionId, canShare) {
  try {
    if (!entity.isValid || entity.dimension.id !== dimensionId) return null;
    const { center, extent } = entity.getAABB();
    // Before requesting location, stop if the geometry read revealed a lost
    // entity, a changed dimension, or withdrawn publication consent.
    if (!entity.isValid || entity.dimension.id !== dimensionId || canShare(entity) !== true) return null;
    const { x, y, z } = entity.location;
    const values = [center.x, center.y, center.z, extent.x, extent.y, extent.z, x, y, z];
    if (values.some(value => !Number.isFinite(value) || Math.abs(value) > 1e9) ||
        [extent.x, extent.y, extent.z].some(value => value < 0)) return null;
    const bounds = {
      x: center.x - extent.x, y: center.y - extent.y, z: center.z - extent.z,
      width: 2 * extent.x, height: 2 * extent.y, depth: 2 * extent.z,
    };
    if (Object.values(bounds).some(value => Math.abs(value) > 1e9)) return null;
    // Successful API reads need not prove that the entity remained usable
    // or in this owner's selected dimension throughout capture.
    if (!entity.isValid || entity.dimension.id !== dimensionId) return null;
    return { bounds, position: [x, y, z] };
  } catch {
    // An entity can become invalid between Script API reads.
    return null;
  }
}

export function createBedrockPublisher({ environmentId, instanceId, dimensionId, canShare, now = Date.now }) {
  if (typeof environmentId !== "string" || !opaqueId.test(environmentId) ||
      typeof instanceId !== "string" || !opaqueId.test(instanceId) ||
      typeof dimensionId !== "string" || !opaqueId.test(dimensionId) || typeof canShare !== "function") {
    throw new TypeError("Invalid Bedrock publisher scope");
  }
  let previous = new Map();
  let lastTick = -1;
  let lastTime = -Infinity;

  // collided contains references explicitly reported by the owner's game logic
  // during this tick. Only collisions involving a shared entity are emitted.
  return function sample({ tick, entries, collided = [], paused = false }) {
    if (!Number.isSafeInteger(tick) || tick <= lastTick || !Array.isArray(entries) ||
        !Array.isArray(collided) || typeof paused !== "boolean") {
      throw new TypeError("Invalid Bedrock tick or sample input");
    }
    const timestamp = now();
    if (!Number.isSafeInteger(timestamp) || timestamp < lastTime) throw new TypeError("Invalid Bedrock sample time");
    const capturedAt = new Date(timestamp).toISOString();
    const contacts = new Set(collided.slice(0, maxEvents));
    let truncated = entries.length > maxEntities || collided.length > maxEvents;
    const entities = [];
    const events = [];
    const current = new Map();
    const seenIds = new Set();
    const seenEntities = new Set();

    function addEvent(kind) {
      if (events.length === maxEvents) {
        truncated = true;
        return;
      }
      events.push({ id: `ev-${tick}-${events.length}`, kind, tick, occurredAt: capturedAt });
    }

    for (const { entity, id, role } of entries.slice(0, maxEntities)) {
      if (!entity || typeof id !== "string" || !opaqueId.test(id) || !roles.has(role) ||
          seenIds.has(id) || seenEntities.has(entity)) throw new TypeError("Invalid or duplicate Bedrock entry");
      seenIds.add(id);
      seenEntities.add(entity);
      if (canShare(entity) !== true) {
        truncated = true;
        continue;
      }

      const state = readEntity(entity, dimensionId, canShare);
      // Recheck explicit publication consent before projecting any entity or
      // event. A withheld sample cannot bridge subsequent movement continuity.
      if (!state || canShare(entity) !== true) {
        truncated = true;
        continue;
      }
      entities.push({ id, role, ...state.bounds });
      current.set(id, { entity, position: state.position });
      const prior = previous.get(id);
      if (prior?.entity === entity && prior.position.some((value, index) => value !== state.position[index])) {
        addEvent("entity_moved");
      }
      if (contacts.has(entity)) addEvent("collision_reported");
    }

    const line = prefix + JSON.stringify({
      schemaVersion: 2, basis: "right_handed_y_up", environmentId, instanceId,
      tick, capturedAt, paused, truncated, entities, events,
    });
    previous = current;
    lastTick = tick;
    lastTime = timestamp;
    return line;
  };
}
