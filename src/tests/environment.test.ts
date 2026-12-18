import assert from "node:assert/strict";
import test from "node:test";
import {
  AxisDirection,
  CoordinateFrame,
  CoordinateOrigin,
  CoordinateSpace,
  CoordinateUnit,
} from "../environment/coordinates.js";
import { AdapterHealth, AdapterRegistry } from "../environment/registry.js";
import { ConflictError, ValidationError } from "../platform/models.js";

test("coordinate conversion uses explicit scale and screen offset", () => {
  const frame = new CoordinateFrame({
    frameId: "browser-window",
    space: CoordinateSpace.WINDOW,
    width: 800,
    height: 600,
    unit: CoordinateUnit.PIXEL,
    origin: CoordinateOrigin.TOP_LEFT,
    xAxis: AxisDirection.POSITIVE_RIGHT,
    yAxis: AxisDirection.POSITIVE_DOWN,
    scaleFactor: 2,
    screenOffsetX: 100,
    screenOffsetY: 50,
  });

  assert.deepEqual(frame.toScreenPoint({ x: 10, y: 20 }), { x: 120, y: 90 });
  assert.deepEqual(frame.fromScreenPoint({ x: 120, y: 90 }), { x: 10, y: 20 });
});

test("unknown screen offsets and game-world coordinates are never guessed", () => {
  const viewport = new CoordinateFrame({
    frameId: "viewport",
    space: CoordinateSpace.VIEWPORT,
    width: 1280,
    height: 720,
    screenOffsetX: null,
    screenOffsetY: null,
  });
  assert.throws(() => viewport.toScreenPoint({ x: 10, y: 20 }), ValidationError);

  const world = new CoordinateFrame({
    frameId: "game-world",
    space: CoordinateSpace.GAME_WORLD,
    width: 100,
    height: 100,
    unit: CoordinateUnit.WORLD,
  });
  assert.throws(() => world.toScreenPoint({ x: 10, y: 20 }), ValidationError);
});

test("adapter registry filters capabilities and validates health reports", () => {
  const registry = new AdapterRegistry();
  const adapter = {
    descriptor: {
      adapterId: "test-adapter",
      displayName: "Test Adapter",
      version: "1.0.0",
      supportedSpaces: [CoordinateSpace.VIEWPORT],
      capabilities: ["observe.dom"],
      metadata: {},
    },
    async observe() {
      throw new Error("observe is not part of this registry test");
    },
  };

  registry.register(adapter);
  assert.equal(registry.listRegistrations({ capability: "observe.dom" }).length, 1);
  assert.throws(() => registry.register(adapter), ConflictError);

  const healthy = registry.reportHealth("test-adapter", AdapterHealth.HEALTHY);
  assert.equal(healthy.health, AdapterHealth.HEALTHY);
  assert.throws(
    () => registry.reportHealth("test-adapter", AdapterHealth.HEALTHY, {
      checkedAt: "not-a-date",
    }),
    ValidationError
  );
});
