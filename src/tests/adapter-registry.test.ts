import assert from "node:assert/strict";
import { test } from "node:test";
import { AdapterHealth, AdapterRegistry } from "../environment/registry.js";
import { CoordinateSpace } from "../environment/coordinates.js";
import { ConflictError, NotFoundError, ValidationError } from "../platform/models.js";
import type { ReadOnlyEnvironmentAdapter } from "../environment/models.js";

function fixture(id = "vendor:inventory-v1") {
  let reads = 0;
  return {
    descriptor: {
      adapterId: id, displayName: "Örnek host adaptörü", version: "1.0.0-beta+2",
      supportedSpaces: [CoordinateSpace.WINDOW],
      capabilities: ["observe.vendor.structure"],
      metadata: { source: "trusted host" },
    },
    async observe() { reads++; throw new Error("Registry must not probe"); },
    get reads() { return reads; },
  };
}

test("register isolates descriptor and nested fields from later plugin mutations", () => {
  const registry = new AdapterRegistry();
  const adapter = fixture();
  const snapshot = registry.register(adapter);
  adapter.descriptor.adapterId = "new-id";
  adapter.descriptor.displayName = "changed";
  adapter.descriptor.version = "2.0.0";
  adapter.descriptor.supportedSpaces.push(CoordinateSpace.SCREEN);
  adapter.descriptor.capabilities.push("action.click");
  adapter.descriptor.metadata.source = "modified";
  const oldId = "vendor:inventory-v1";
  assert.deepEqual(snapshot.descriptor, {
    adapterId: oldId, displayName: "Örnek host adaptörü", version: "1.0.0-beta+2",
    supportedSpaces: [CoordinateSpace.WINDOW], capabilities: ["observe.vendor.structure"],
    metadata: { source: "trusted host" },
  });
  assert.deepEqual(registry.getRegistration(oldId), snapshot);
  assert.deepEqual(registry.listRegistrations({ capability: "action.click" }), []);
  assert.deepEqual(registry.listRegistrations({ capability: "observe.vendor.structure" }), [snapshot]);
  assert.throws(() => registry.getRegistration("new-id"), NotFoundError);
  assert.equal(registry.getAdapter(oldId), adapter);
  assert.throws(() => registry.register(adapter), ConflictError);
  assert.equal(adapter.reads, 0);
});

test("returned registrations are deeply frozen, detached lists cannot corrupt registry", () => {
  const registry = new AdapterRegistry();
  const adapter = fixture();
  const snapshot = registry.register(adapter);
  for (const returned of [
    snapshot, registry.getRegistration(adapter.descriptor.adapterId), registry.listRegistrations()[0],
  ]) {
    assert.ok(Object.isFrozen(returned));
    assert.ok(Object.isFrozen(returned.descriptor));
    assert.ok(Object.isFrozen(returned.descriptor.capabilities));
    assert.ok(Object.isFrozen(returned.descriptor.supportedSpaces));
    assert.ok(Object.isFrozen(returned.descriptor.metadata));
    assert.equal(Reflect.set(returned, "health", AdapterHealth.HEALTHY), false);
    assert.equal(Reflect.set(returned.descriptor, "adapterId", "forged"), false);
    assert.equal(Reflect.set(returned.descriptor.capabilities, "0", "action.click"), false);
    assert.equal(Reflect.set(returned.descriptor.supportedSpaces, "0", CoordinateSpace.SCREEN), false);
    assert.equal(Reflect.set(returned.descriptor.metadata, "source", "forged"), false);
  }
  const list = registry.listRegistrations();
  list.length = 0;
  assert.equal(registry.listRegistrations().length, 1);
  assert.equal(registry.getRegistration(adapter.descriptor.adapterId).health, AdapterHealth.UNKNOWN);
  assert.equal(adapter.reads, 0);
});

test("rejects malformed descriptors, sparse arrays, duplicate or invalid capabilities and malformed metadata", () => {
  const registry = new AdapterRegistry();
  const adapter = fixture();
  const base = adapter.descriptor;
  const malformedDescriptors = [
    null, [], {}, { ...base, adapterId: " " }, { ...base, adapterId: "x\n" },
    { ...base, adapterId: "https://private.test" }, { ...base, adapterId: "x".repeat(129) },
    { ...base, adapterId: "a/b" }, { ...base, adapterId: "a b" },
    { ...base, displayName: "" }, { ...base, displayName: "x".repeat(161) },
    { ...base, displayName: "name\nother" }, { ...base, version: "bad\n" },
    { ...base, version: "1".repeat(81) }, { ...base, version: 1 },
    { ...base, supportedSpaces: null }, { ...base, supportedSpaces: ["invalid"] },
    { ...base, supportedSpaces: ["viewport", "viewport"] }, { ...base, supportedSpaces: new Array(1) },
    { ...base, capabilities: "observe" }, { ...base, capabilities: ["observe a"] },
    { ...base, capabilities: ["observe.x", "observe.x"] }, { ...base, capabilities: ["x\n"] },
    { ...base, capabilities: new Array(1) }, { ...base, capabilities: Array.from({ length: 65 }, (_, i) => "a" + i) },
    { ...base, metadata: null }, { ...base, metadata: [] }, { ...base, metadata: { x: {} } },
    { ...base, metadata: { x: "a".repeat(1025) } }, { ...base, metadata: { ["__proto__"]: "evil" } },
    { ...base, metadata: { constructor: "forged" } }, { ...base, metadata: { [Symbol("secret")]: "hidden" } },
    { ...base, metadata: Object.fromEntries(Array.from({ length: 65 }, (_, i) => ["a" + i, "b"])) },
  ];
  for (const descriptor of malformedDescriptors) {
    assert.throws(() => registry.register({ descriptor, observe: adapter.observe } as unknown as ReadOnlyEnvironmentAdapter),
      ValidationError);
    assert.deepEqual(registry.listRegistrations(), []);
  }
  let invoked = 0;
  const withAccessor = { ...base, metadata: Object.defineProperty({}, "source", {
    enumerable: true, get() { invoked++; return "dynamic"; },
  }) };
  assert.throws(() => registry.register({ descriptor: withAccessor, observe: adapter.observe }), ValidationError);
  assert.equal(invoked, 0);
  assert.throws(() => registry.register({ descriptor: base } as unknown as ReadOnlyEnvironmentAdapter), ValidationError);
  assert.equal(adapter.reads, 0);
});

test("trusted extension IDs, names, metadata and capability matching remain available locally", () => {
  const registry = new AdapterRegistry();
  // Metadata may contain static upstream documentation URL, but callers must
  // never put target URLs or credentials into these host-local declarations.
  const adapter = fixture("_custom.vendor:3");
  registry.register({ ...adapter, descriptor: { ...adapter.descriptor,
    capabilities: ["vendor.read", "vendor.report-v2"],
    supportedSpaces: [CoordinateSpace.CUSTOM, CoordinateSpace.GAME_WORLD],
    metadata: { upstream: "https://example.invalid/project", license: "MIT" },
  } });
  registry.register(fixture("Zebra"));
  registry.register(fixture("alpha"));
  assert.deepEqual(registry.listRegistrations().map(r => r.descriptor.adapterId), ["Zebra", "_custom.vendor:3", "alpha"]);
  assert.equal(registry.listRegistrations({ capability: "vendor.read" }).length, 1);
  assert.equal(registry.listRegistrations({ capability: "vendor", health: AdapterHealth.UNKNOWN }).length, 0);
  assert.deepEqual(registry.getRegistration("_custom.vendor:3").descriptor.metadata,
    { upstream: "https://example.invalid/project", license: "MIT" });
  assert.throws(() => registry.listRegistrations({ capability: "" }), ValidationError);
  assert.throws(() => registry.listRegistrations({ health: "available" as AdapterHealth }), ValidationError);
  for (const id of [" x", ".", "/path", "a\n", null]) {
    assert.throws(() => registry.getRegistration(id as string), ValidationError);
    assert.throws(() => registry.getAdapter(id as string), ValidationError);
    assert.throws(() => registry.unregister(id as string), ValidationError);
  }
});

test("health reports replace immutable snapshot without changing descriptor or old status", () => {
  const registry = new AdapterRegistry();
  const adapter = fixture();
  const initial = registry.register(adapter);
  const id = initial.descriptor.adapterId;
  const first = registry.reportHealth(id, AdapterHealth.HEALTHY, {
    checkedAt: "2026-12-28T12:01:00.000Z", message: "  Host reported ready  ",
  });
  const second = registry.reportHealth(id, AdapterHealth.UNHEALTHY, {
    checkedAt: "2026-12-28T12:02:00.000Z",
  });
  assert.equal(initial.health, AdapterHealth.UNKNOWN);
  assert.equal(initial.lastHealthCheckAt, null);
  assert.equal(first.health, AdapterHealth.HEALTHY);
  assert.equal(first.healthMessage, "Host reported ready");
  assert.equal(second.healthMessage, null);
  assert.equal(second.descriptor, initial.descriptor);
  assert.ok(Object.isFrozen(second));
  for (const checkedAt of ["not-a-date", "2026-12-28T12:00:00.000Z", "x".repeat(65)]) {
    assert.throws(() => registry.reportHealth(id, AdapterHealth.HEALTHY, { checkedAt }), ValidationError);
    assert.equal(registry.getRegistration(id), second);
  }
  assert.throws(() => registry.reportHealth(id, "ready" as AdapterHealth), ValidationError);
  assert.throws(() => registry.reportHealth(id, AdapterHealth.HEALTHY, { message: "x".repeat(257) }), ValidationError);
  assert.deepEqual(registry.listRegistrations({ health: AdapterHealth.UNHEALTHY }), [second]);
  assert.equal(adapter.reads, 0);
});

test("duplicate registration is rejected; explicit unregister/re-register starts a new independent health snapshot", () => {
  const registry = new AdapterRegistry();
  const adapter = fixture();
  const id = adapter.descriptor.adapterId;
  registry.register(adapter);
  const old = registry.reportHealth(id, AdapterHealth.HEALTHY, { message: "old" });
  assert.throws(() => registry.register(fixture(id)), ConflictError);
  assert.equal(registry.getRegistration(id), old);
  assert.equal(registry.unregister(id), true);
  assert.equal(registry.unregister(id), false);
  assert.throws(() => registry.reportHealth(id, AdapterHealth.UNKNOWN), NotFoundError);
  const replacement = fixture(id);
  replacement.descriptor.version = "2.0.0";
  const next = registry.register(replacement);
  assert.equal(registry.getAdapter(id), replacement);
  assert.equal(next.descriptor.version, "2.0.0");
  assert.equal(next.health, AdapterHealth.UNKNOWN);
  assert.equal(next.healthMessage, null);
  assert.equal(next.lastHealthCheckAt, null);
  assert.equal(old.descriptor.version, "1.0.0-beta+2");
  assert.equal(old.health, AdapterHealth.HEALTHY);
  assert.equal(registry.unregister(id), true);
  assert.equal(registry.register(adapter).health, AdapterHealth.UNKNOWN);
  assert.equal(adapter.reads + replacement.reads, 0);
});

test("a reentrant health report cannot bring back a removed adapter registration", () => {
  const registry = new AdapterRegistry();
  const adapter = fixture();
  const id = adapter.descriptor.adapterId;
  registry.register(adapter);
  const replacement = fixture(id);
  assert.throws(() => registry.reportHealth(id, AdapterHealth.HEALTHY, {
    get message() {
      registry.unregister(id);
      registry.register(replacement);
      return "stale";
    },
  }), ConflictError);
  assert.equal(registry.getAdapter(id), replacement);
  assert.equal(registry.getRegistration(id).health, AdapterHealth.UNKNOWN);
});

test("owner-only local registry HTTP retains diagnostics, rejects invalid filters and does not observe", async () => {
  process.env.NODE_ENV = "test";
  delete process.env.UAP_LOCAL_AUTH_JSON;
  delete process.env.UAP_TOUCHPOINT_ENABLED;
  const { app, registry } = await import("../server.js");
  const adapter = fixture("local-diagnostic-test");
  registry.register(adapter);
  registry.reportHealth(adapter.descriptor.adapterId, AdapterHealth.HEALTHY, { message: "reported fixture diagnostic" });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listener failed");
  const path = `http://127.0.0.1:${address.port}/api/adapters`;
  const owner = { "x-actor-user-id": "user_owner" };
  try {
    const result = await fetch(path + "?capability=observe.vendor.structure&health=healthy", { headers: owner });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { adapters: [registry.getRegistration(adapter.descriptor.adapterId)] });
    assert.equal((await fetch(path, { headers: { "x-actor-user-id": "guest" } })).status, 403);
    assert.equal((await fetch(path)).status, 401);
    assert.equal((await fetch(path + "?capability=", { headers: owner })).status, 400);
    assert.equal((await fetch(path + "?health=available", { headers: owner })).status, 400);
    assert.equal(adapter.reads, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
