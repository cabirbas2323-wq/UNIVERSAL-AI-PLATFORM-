import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalGameStream } from "../adapters/game-stream/local.js";
import { createGamePublisher, godotGameSample, legacyGameSample } from "../adapters/game-stream/publisher.js";
import { decodeGameFrame, MAX_ENTITIES, MAX_FRAME_BYTES, type GameEntity, type GameScope } from "../adapters/game-stream/protocol.js";
import { StructuralContextSession } from "../environment/context.js";

const time = Date.parse("2026-12-27T00:00:00.000Z");
const scope: GameScope = {
  environmentId: "game-room", instanceId: "world", frame: { id: "main", basis: "right_handed_y_up", unit: "block" },
};
const request = { environmentId: scope.environmentId, requestedBy: "permitted-agent" };
const entity: GameEntity = { id: "e1", role: "object", x: 1, y: 2, z: 3, width: 1, height: 2, depth: 3 };
const manyEntities = Array.from({ length: 80 }, (_, i) => ({ ...entity, id: `e${i + 1}` }));
const captured = new Date(time).toISOString();

function sample(tick: number, entities = [entity]) {
  return { tick, capturedAt: captured, paused: false, truncated: false, entities, events: [] };
}

function snapshot(seq: number, tick: number, entities = [entity], binding = scope) {
  return { ...sample(tick, entities), scope: binding, version: 1, kind: "snapshot", seq };
}

function harness(binding = scope) {
  const state = { publish: true, observe: true, denied: "", now: time };
  const stream = createLocalGameStream({
    scope: binding,
    canPublish: () => state.publish,
    canObserve: actor => state.observe && actor === request.requestedBy,
    canShareEntity: id => id !== state.denied,
    now: () => state.now,
  });
  return { ...stream, state };
}

test("uses filtered deltas through the normal structural context entry point", async () => {
  const engine = harness();
  const port = engine.attach();
  const lines: string[] = [];
  const publisher = createGamePublisher(scope, {
    offer(line) { lines.push(line); return port.offer(line); },
    close: () => port.close(),
  });
  const context = new StructuralContextSession({ environmentId: scope.environmentId, adapterId: engine.adapter.descriptor.adapterId });
  assert.equal(publisher.publish(sample(1, manyEntities)), true);
  const first = await engine.adapter.observe(request);
  context.accept(first);
  engine.state.now++;
  const nextTime = new Date(engine.state.now).toISOString();
  const second = { ...sample(2, [{ ...entity, z: 9 }, ...manyEntities.slice(2)]), capturedAt: nextTime };
  assert.equal(publisher.publish({
    ...second, events: [{ kind: "entity_moved", tick: 2, occurredAt: nextTime }],
  }), true);
  const delta = decodeGameFrame(lines[1]);
  assert.equal(delta.kind, "delta");
  if (delta.kind !== "delta") assert.fail("Expected delta");
  assert.deepEqual(delta.remove, ["e2"]);
  assert.deepEqual(delta.upsert.map(value => value.id), ["e1"]);
  assert.ok(Buffer.byteLength(lines[1]) < Buffer.byteLength(lines[0]) / 3);
  const observed = await engine.adapter.observe(request);
  assert.equal(observed.metadata.sourceGameUnit, "block");
  assert.equal(observed.frames.length, 0);
  assert.equal(observed.elements.length, 79);
  assert.equal(observed.elements[0].worldGeometry3D?.bounds.z, 9);
  assert.deepEqual(context.accept(observed).eventSummary.counts, [{ kind: "entity_moved", count: 1 }]);
  assert.deepEqual(context.accept(await engine.adapter.observe(request)).eventSummary.counts, []);
});

test("one-slot backpressure preserves the accepted baseline and rejects competing registration", async () => {
  const h = harness();
  const publisher = createGamePublisher(scope, h.attach());
  assert.throws(() => h.attach(), { statusCode: 409 });
  assert.equal(publisher.publish(sample(1)), true);
  for (let tick = 2; tick <= 100; tick++) assert.equal(publisher.publish(sample(tick)), false);
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 1);
  assert.equal(publisher.publish(sample(101)), true);
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 101);
  publisher.close();
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
});

test("connection replacement requires fresh full state and retires old port", async () => {
  const h = harness();
  const old = h.attach();
  assert.ok(old.offer(JSON.stringify(snapshot(0, 4))));
  await h.adapter.observe(request);
  old.close();
  const next = h.attach();
  assert.throws(() => old.offer(JSON.stringify(snapshot(1, 5))), { statusCode: 409 });
  old.close();
  assert.throws(() => next.offer(JSON.stringify(snapshot(0, 4))), /replayed/);
  const { entities: _entries, ...header } = snapshot(0, 5);
  assert.throws(() => next.offer(JSON.stringify({ ...header, kind: "delta", base: 0, remove: [], upsert: [] })), /sequence/);
  assert.ok(next.offer(JSON.stringify(snapshot(0, 5))));
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 5);
  h.close();
  assert.throws(() => h.attach(), { statusCode: 403 });
});

test("actor, world and object authorization stays isolated and survives no in-flight reconnect", async () => {
  const h = harness();
  const port = h.attach();
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1))));
  await assert.rejects(h.adapter.observe({ ...request, requestedBy: "another-agent" }), { statusCode: 403 });
  const other = harness({ ...scope, instanceId: "different-world" });
  assert.throws(() => other.attach().offer(JSON.stringify(snapshot(0, 1))), /scope mismatch/);
  h.state.denied = entity.id;
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  h.state.denied = "";
  const pending = h.adapter.observe(request);
  port.close();
  const replacement = h.attach();
  await assert.rejects(pending, { statusCode: 403 });
  assert.ok(replacement.offer(JSON.stringify(snapshot(0, 2))));
  const duringPermission = h.adapter.observe(request);
  h.state.observe = false;
  await assert.rejects(duringPermission, { statusCode: 403 });
  h.state.observe = true;
  const duringEntity = h.adapter.observe(request);
  h.state.denied = entity.id;
  await assert.rejects(duringEntity, { statusCode: 403 });
  h.state.publish = false;
  assert.throws(() => replacement.offer(JSON.stringify(snapshot(1, 3))), { statusCode: 403 });
});

test("rejects malformed, oversized, private, unknown and invalid geometry fields", () => {
  for (const line of [
    "{", "{}\n", "é".repeat(MAX_FRAME_BYTES / 2 + 1),
    JSON.stringify({ ...snapshot(0, 1), secret: "private" }),
    JSON.stringify(snapshot(0, 1, [{ ...entity, depth: -1 }])),
    JSON.stringify(snapshot(0, 1, [{ ...entity, z: Infinity }])),
    JSON.stringify(snapshot(0, 1, Array.from({ length: MAX_ENTITIES + 1 }, () => entity))),
    JSON.stringify(snapshot(0, 1, [entity, entity])),
    JSON.stringify({ ...snapshot(0, 1), capturedAt: "2026-02-30T00:00:00.000Z" }),
    JSON.stringify({ ...snapshot(0, 1), events: Array.from({ length: 129 }, () => ({ kind: "entity_moved", tick: 1, occurredAt: captured })) }),
  ]) assert.throws(() => decodeGameFrame(line));
});

test("expired mailbox recovers, gaps and event replay cannot advance it", async () => {
  const h = harness();
  const port = h.attach();
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1))));
  h.state.now += 5100;
  await assert.rejects(h.adapter.observe(request), /expired/);
  const tick2 = { ...snapshot(1, 2), capturedAt: new Date(h.state.now).toISOString() };
  assert.throws(() => port.offer(JSON.stringify({ ...tick2, seq: 2 })), /sequence/);
  assert.throws(() => port.offer(JSON.stringify({ ...tick2, capturedAt: new Date(h.state.now + 1001).toISOString() })), /future/);
  const badEvent = { kind: "entity_moved", tick: 1, occurredAt: tick2.capturedAt };
  assert.throws(() => port.offer(JSON.stringify({ ...tick2, events: [badEvent] })), /replayed/);
  const { entities: _second, ...header } = tick2;
  assert.throws(() => port.offer(JSON.stringify({ ...header, kind: "delta", base: 0, remove: ["absent"], upsert: [] })), /unknown entity/);
  assert.ok(port.offer(JSON.stringify(tick2)));
  const recovered = await h.adapter.observe(request);
  assert.equal(recovered.metadata.gameTick, 2);
  assert.equal(recovered.metadata.eventsTruncated, true);
  assert.equal(recovered.metadata.elementsTruncated, false);
});

test("converts existing Godot V1 and Bedrock/Godot V2 samples without carrying raw fields", async () => {
  const plane: GameScope = { ...scope, frame: { id: "plane", basis: "x_right_y_down", unit: "world", width: 12, height: 16 } };
  const h = harness(plane);
  const legacy = { ...sample(1, []), schemaVersion: 1, ...scope, width: 12, height: 16,
    entities: [{ id: "p", role: "player", x: 2, y: 3, width: 1, height: 2, name: "private" }] };
  const publisher = createGamePublisher(plane, h.attach());
  assert.ok(publisher.publish(godotGameSample("UAP_GAME_V1 " + JSON.stringify(legacy), plane)));
  const observed = await h.adapter.observe(request);
  assert.equal(observed.frames.length, 1);
  assert.deepEqual(observed.elements[0].bounds, { x: 2, y: 3, width: 1, height: 2 });
  assert.doesNotMatch(JSON.stringify(observed), /private/);
  const v2 = { ...sample(2), environmentId: scope.environmentId, instanceId: scope.instanceId,
    schemaVersion: 2, basis: "right_handed_y_up" };
  assert.deepEqual(legacyGameSample(v2, scope).entities, [entity]);
  assert.deepEqual(godotGameSample("UAP_GAME_V2 " + JSON.stringify(v2), scope).entities, [entity]);
  assert.throws(() => legacyGameSample(v2, plane), /scope/);
});

test("local pipe frames split UTF-8 and CRLF, drops other logs and cancels the source on early exit", async () => {
  const { readLocalGameLines } = await import("../adapters/game-stream/engine-lines.js");
  const output = Buffer.from('ignored\r\nUAP_DEMO {"value":"ç"}\r\nUAP_DEMO {}\n');
  let closed = false;
  async function* source() {
    try {
      for (const byte of output) yield Uint8Array.of(byte);
    } finally { closed = true; }
  }
  for await (const line of readLocalGameLines(source(), "UAP_DEMO ")) {
    assert.equal(line, 'UAP_DEMO {"value":"ç"}');
    break;
  }
  assert.ok(closed);
  async function* once(buffer: Uint8Array) { yield buffer; }
  for (const [bad, message] of [
    [Buffer.from("UAP_DEMO {}"), /Incomplete/],
    [Buffer.concat([Buffer.from("UAP_DEMO "), Buffer.from([255, 10])]), /UTF-8/],
    [Buffer.alloc(MAX_FRAME_BYTES + 1), /Oversized/],
  ] as const) {
    await assert.rejects(async () => {
      for await (const ignored of readLocalGameLines(once(bad), "UAP_DEMO ")) void ignored;
    }, message);
  }
});

test("delta cannot exceed aggregate entity capacity or conflict with a removal", async () => {
  const h = harness();
  const port = h.attach();
  const full = Array.from({ length: MAX_ENTITIES }, (_, i) => ({ ...entity, id: `full-${i}` }));
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1, full))));
  await h.adapter.observe(request);
  const { entities: _entries, ...header } = snapshot(1, 2);
  const delta = { ...header, kind: "delta", base: 0, upsert: [entity], remove: [] as string[] };
  assert.throws(() => port.offer(JSON.stringify(delta)), /entity limit/);
  assert.throws(() => port.offer(JSON.stringify({ ...delta, remove: [entity.id] })), /conflicting/);
  assert.ok(port.offer(JSON.stringify({ ...delta, remove: ["full-0"] })));
  assert.equal((await h.adapter.observe(request)).elements.length, MAX_ENTITIES);
});

test("a dropped pending frame retains the high-water mark across reconnect", () => {
  const h = harness();
  const original = h.attach();
  assert.ok(original.offer(JSON.stringify(snapshot(0, 10))));
  original.close();
  const replacement = h.attach();
  assert.throws(() => replacement.offer(JSON.stringify(snapshot(0, 10))), /replayed/);
  assert.ok(replacement.offer(JSON.stringify(snapshot(0, 11))));
});

test("fresh reconnect flags an incomplete event window without hiding current geometry", async () => {
  const h = harness();
  const original = h.attach();
  const context = new StructuralContextSession({ adapterId: h.adapter.descriptor.adapterId, environmentId: scope.environmentId });
  assert.ok(original.offer(JSON.stringify(snapshot(0, 1))));
  assert.equal(context.accept(await h.adapter.observe(request)).eventSummary.truncated, false);
  original.close();
  const replacement = h.attach();
  await assert.rejects(h.adapter.observe(request), /No game snapshot/);
  assert.ok(replacement.offer(JSON.stringify(snapshot(0, 2))));
  const first = await h.adapter.observe(request);
  assert.equal(first.metadata.elementsTruncated, false);
  assert.equal(first.elements[0].worldGeometry3D?.bounds.z, 3);
  assert.equal(context.accept(first).eventSummary.truncated, true);
  assert.ok(replacement.offer(JSON.stringify(snapshot(1, 3))));
  assert.equal(context.accept(await h.adapter.observe(request)).eventSummary.truncated, false);
});

test("a reconnect during the final entity authorization cannot return the retired observation", async () => {
  let sharingChecks = 0;
  let reconnect = () => {};
  const h = createLocalGameStream({
    scope, now: () => time, canPublish: () => true, canObserve: () => true,
    canShareEntity: () => {
      if (++sharingChecks === 3) reconnect();
      return true;
    },
  });
  const original = h.attach();
  const fresh = JSON.stringify(snapshot(0, 2));
  reconnect = () => {
    original.close();
    assert.ok(h.attach().offer(fresh));
  };
  assert.ok(original.offer(JSON.stringify(snapshot(0, 1))));
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 2);
});

test("a reconnect while reading entities preserves the replacement mailbox", async () => {
  let sharingChecks = 0;
  let reconnect = () => {};
  const h = createLocalGameStream({
    scope, now: () => time, canPublish: () => true, canObserve: () => true,
    canShareEntity: () => {
      if (++sharingChecks === 2) reconnect();
      return true;
    },
  });
  const original = h.attach();
  let replacement: ReturnType<typeof h.attach> | undefined;
  reconnect = () => {
    original.close();
    replacement = h.attach();
    assert.ok(replacement.offer(JSON.stringify(snapshot(0, 2))));
  };
  assert.ok(original.offer(JSON.stringify(snapshot(0, 1))));
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  assert.ok(replacement);
  assert.equal(replacement.offer(JSON.stringify(snapshot(1, 3))), false);
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 2);
  assert.ok(replacement.offer(JSON.stringify(snapshot(1, 3))));
});

test("final share authorization follows the frame actually read after a reentrant publication", async () => {
  const newer = { ...entity, id: "newly-restricted", z: 99 };
  let phase = false, checks = 0, denied = "";
  let port: ReturnType<ReturnType<typeof createLocalGameStream>["attach"]>;
  const h = createLocalGameStream({
    scope, now: () => time, canPublish: () => true,
    canObserve: () => {
      if (phase) {
        if (++checks === 1) assert.ok(port.offer(JSON.stringify(snapshot(1, 2, [newer]))));
        if (checks === 2) denied = newer.id;
      }
      return true;
    },
    canShareEntity: id => id !== denied,
  });
  port = h.attach();
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1))));
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 1);
  phase = true;
  // Frame 2 arrives during authorization and is read before its entity grant
  // is revoked. Rechecking the entity IDs of frame 1 must not authorize it.
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  phase = false;
  denied = "";
  assert.equal((await h.adapter.observe(request)).elements[0].worldGeometry3D?.bounds.z, 99);
});

test("event interruption belongs to the actual frame read after an authorization callback", async () => {
  let denied = false, publishNew = false;
  let port: ReturnType<ReturnType<typeof createLocalGameStream>["attach"]>;
  const h = createLocalGameStream({
    scope, now: () => time, canPublish: () => true,
    canObserve: () => {
      if (publishNew) {
        publishNew = false;
        assert.ok(port.offer(JSON.stringify(snapshot(1, 2))));
      }
      return true;
    },
    canShareEntity: () => !denied,
  });
  port = h.attach();
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1))));
  denied = true;
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  denied = false;
  publishNew = true;
  const update = await h.adapter.observe(request);
  assert.equal(update.metadata.gameTick, 2);
  assert.equal(update.metadata.elementsTruncated, false);
  assert.equal(update.metadata.eventsTruncated, true);
});

test("a consumed frame rejected in final authorization leaves an explicit event gap", async () => {
  let checks = 0, revokeAfterRead = true;
  const h = createLocalGameStream({
    scope, now: () => time, canPublish: () => true,
    canObserve: () => !revokeAfterRead || ++checks !== 2,
    canShareEntity: () => true,
  });
  const port = h.attach();
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1))));
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  revokeAfterRead = false;
  assert.ok(port.offer(JSON.stringify(snapshot(1, 2))));
  const update = await h.adapter.observe(request);
  assert.equal(update.metadata.gameTick, 2);
  assert.equal(update.metadata.eventsTruncated, true);
});

test("a reconnect during initial authorization cannot silently consume the replacement mailbox", async () => {
  let replaceNow = true;
  let original: ReturnType<ReturnType<typeof createLocalGameStream>["attach"]>;
  let replacement: ReturnType<ReturnType<typeof createLocalGameStream>["attach"]> | undefined;
  const h = createLocalGameStream({
    scope, now: () => time, canPublish: () => true,
    canObserve: () => {
      if (replaceNow) {
        replaceNow = false;
        original.close();
        replacement = h.attach();
        assert.ok(replacement.offer(JSON.stringify(snapshot(0, 2))));
      }
      return true;
    },
    canShareEntity: () => true,
  });
  original = h.attach();
  assert.ok(original.offer(JSON.stringify(snapshot(0, 1))));
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  assert.ok(replacement);
  assert.equal(replacement.offer(JSON.stringify(snapshot(1, 3))), false);
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 2);
  assert.ok(replacement.offer(JSON.stringify(snapshot(1, 3))));
});

test("denial after read marks a newer pending frame's event gap without releasing it", async () => {
  let checks = 0, deny = true;
  let port: ReturnType<ReturnType<typeof createLocalGameStream>["attach"]>;
  const h = createLocalGameStream({
    scope, now: () => time, canPublish: () => true,
    canObserve: () => {
      if (deny && ++checks === 2) {
        assert.ok(port.offer(JSON.stringify(snapshot(1, 2))));
        return false;
      }
      return true;
    },
    canShareEntity: () => true,
  });
  port = h.attach();
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1))));
  await assert.rejects(h.adapter.observe(request), { statusCode: 403 });
  deny = false;
  assert.equal(port.offer(JSON.stringify(snapshot(2, 3))), false);
  const next = await h.adapter.observe(request);
  assert.equal(next.metadata.gameTick, 2);
  assert.equal(next.metadata.eventsTruncated, true);
  assert.equal(next.metadata.elementsTruncated, false);
  assert.ok(port.offer(JSON.stringify(snapshot(2, 3))));
  assert.equal((await h.adapter.observe(request)).metadata.eventsTruncated, false);
});

test("competing observations cannot overwrite the active actor's sample binding", async () => {
  const h = harness();
  const port = h.attach();
  assert.ok(port.offer(JSON.stringify(snapshot(0, 1))));
  const active = h.adapter.observe(request);
  // Start both competitors before yielding back to the active promise.
  const outsider = h.adapter.observe({ ...request, requestedBy: "another-agent" });
  const duplicate = h.adapter.observe(request);
  await Promise.all([assert.rejects(outsider, { statusCode: 403 }), assert.rejects(duplicate, { statusCode: 409 })]);
  assert.equal((await active).metadata.gameTick, 1);
  assert.ok(port.offer(JSON.stringify(snapshot(1, 2))));
  assert.equal((await h.adapter.observe(request)).metadata.gameTick, 2);
});
