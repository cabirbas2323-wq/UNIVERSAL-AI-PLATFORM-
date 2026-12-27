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

test("screen offsets are explicit; non-screen frames never silently assume screen origin", () => {
  const base = { frameId: "frame", width: 800, height: 600 };
  for (const space of [CoordinateSpace.WINDOW, CoordinateSpace.VIEWPORT, CoordinateSpace.DOCUMENT, CoordinateSpace.APPLICATION, CoordinateSpace.CUSTOM]) {
    const frame = new CoordinateFrame({ ...base, space });
    assert.equal(frame.screenOffsetX, null);
    assert.equal(frame.screenOffsetY, null);
    assert.throws(() => frame.toScreenPoint({ x: 10, y: 20 }), ValidationError);
  }
  const screen = new CoordinateFrame({ ...base, space: CoordinateSpace.SCREEN });
  assert.deepEqual(screen.toScreenPoint({ x: 10, y: 20 }), { x: 10, y: 20 });
  assert.throws(() => new CoordinateFrame({ ...base, space: CoordinateSpace.SCREEN, screenOffsetX: 1 }), ValidationError);
  const game = new CoordinateFrame({ ...base, space: CoordinateSpace.GAME_WORLD });
  assert.equal(game.unit, CoordinateUnit.WORLD);
  assert.throws(() => game.toScreenPoint({ x: 10, y: 20 }), ValidationError);
});

test("rejects invalid runtime enum/null inputs rather than guessing coordinates", () => {
  const frame = { frameId: "screen", space: CoordinateSpace.SCREEN, width: 100, height: 100 };
  for (const delta of [{ space: "unknown" }, { unit: "bad" }, { origin: "bottom_right" }, { origin: null }, { unit: null }, { scaleFactor: null }, { xAxis: AxisDirection.POSITIVE_UP }, { yAxis: AxisDirection.POSITIVE_RIGHT }]) {
    assert.throws(() => new CoordinateFrame({ ...frame, ...delta } as never), ValidationError);
  }
  const world = { ...frame, space: CoordinateSpace.GAME_WORLD, unit: CoordinateUnit.WORLD };
  assert.throws(() => new CoordinateFrame({ ...world, xAxis: AxisDirection.POSITIVE_DOWN }), ValidationError);
  const coordinateFrame = new CoordinateFrame(frame);
  assert.throws(() => coordinateFrame.toScreenPoint(null as never), ValidationError);
  assert.throws(() => coordinateFrame.fromScreenPoint([] as never), ValidationError);
  assert.throws(() => coordinateFrame.toScreenRect(null as never), ValidationError);
});

test("center origin and reversed axes round trip and normalize rectangles", () => {
  const frame = new CoordinateFrame({ frameId: "window", space: CoordinateSpace.WINDOW,
    width: 400, height: 200, origin: CoordinateOrigin.CENTER,
    xAxis: AxisDirection.POSITIVE_LEFT, yAxis: AxisDirection.POSITIVE_UP,
    scaleFactor: 2, screenOffsetX: -800, screenOffsetY: 30 });
  const point = { x: 25, y: -20 };
  assert.deepEqual(frame.toScreenPoint(point), { x: -450, y: 270 });
  assert.deepEqual(frame.fromScreenPoint(frame.toScreenPoint(point)), point);
  assert.deepEqual(frame.toScreenRect({ ...point, width: 10, height: 20 }), { x: -470, y: 230, width: 20, height: 40 });
});

test("coordinate overflow never serializes infinity as null", () => {
  const base = { frameId: "screen", space: CoordinateSpace.SCREEN, width: 100, height: 100 };
  const big = new CoordinateFrame({ ...base, scaleFactor: Number.MAX_VALUE });
  assert.throws(() => big.toScreenPoint({x: 2, y: 1}), ValidationError);
  const tiny = new CoordinateFrame({ ...base, scaleFactor: Number.MIN_VALUE });
  assert.throws(() => tiny.fromScreenPoint({x: 1, y: 1}), ValidationError);
  const one = new CoordinateFrame(base);
  assert.throws(() => one.toScreenRect({x: Number.MAX_VALUE, y: 0, width: Number.MAX_VALUE, height: 1}), ValidationError);
});
