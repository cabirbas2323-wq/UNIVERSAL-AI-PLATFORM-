/** Explicit coordinate-frame definitions and deterministic screen conversion. */

import { ValidationError } from "../platform/models.js";

export enum CoordinateSpace {
  SCREEN = "screen",
  WINDOW = "window",
  VIEWPORT = "viewport",
  DOCUMENT = "document",
  APPLICATION = "application",
  GAME_WORLD = "game_world",
  CUSTOM = "custom",
}

export enum CoordinateUnit {
  PIXEL = "pixel",
  DIP = "dip",
  WORLD = "world",
}

export enum CoordinateOrigin {
  TOP_LEFT = "top_left",
  CENTER = "center",
}

export enum AxisDirection {
  POSITIVE_RIGHT = "positive_right",
  POSITIVE_LEFT = "positive_left",
  POSITIVE_DOWN = "positive_down",
  POSITIVE_UP = "positive_up",
}

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function assertFinite(name: string, value: number): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ValidationError(`${name} must be a finite number`);
  }
}

function requireRecord(name: string, value: unknown): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ValidationError(`${name} must be an object`);
  }
}

function assertEnum<T extends string>(name: string, value: T, values: readonly T[]): void {
  if (!values.includes(value)) throw new ValidationError(`${name} must be a supported value`);
}

function finitePoint(point: Point2D): Point2D {
  assertFinite("converted x", point.x);
  assertFinite("converted y", point.y);
  return point;
}

export interface CoordinateFrameConfig {
  frameId: string;
  space: CoordinateSpace;
  width: number;
  height: number;
  unit?: CoordinateUnit;
  origin?: CoordinateOrigin;
  xAxis?: AxisDirection;
  yAxis?: AxisDirection;
  scaleFactor?: number;
  screenOffsetX?: number | null;
  screenOffsetY?: number | null;
}

export class CoordinateFrame {
  public readonly frameId: string;
  public readonly space: CoordinateSpace;
  public readonly width: number;
  public readonly height: number;
  public readonly unit: CoordinateUnit;
  public readonly origin: CoordinateOrigin;
  public readonly xAxis: AxisDirection;
  public readonly yAxis: AxisDirection;
  public readonly scaleFactor: number;
  public readonly screenOffsetX: number | null;
  public readonly screenOffsetY: number | null;

  constructor(config: CoordinateFrameConfig) {
    requireRecord("frame", config);
    if (typeof config.frameId !== "string" || !config.frameId.trim()) {
      throw new ValidationError("frame_id must not be empty");
    }
    this.frameId = config.frameId.trim();
    this.space = config.space;
    this.width = config.width;
    this.height = config.height;
    this.unit = config.unit === undefined ? (this.space === CoordinateSpace.GAME_WORLD ? CoordinateUnit.WORLD : CoordinateUnit.PIXEL) : config.unit;
    this.origin = config.origin === undefined ? CoordinateOrigin.TOP_LEFT : config.origin;
    this.xAxis = config.xAxis === undefined ? AxisDirection.POSITIVE_RIGHT : config.xAxis;
    this.yAxis = config.yAxis === undefined ? AxisDirection.POSITIVE_DOWN : config.yAxis;
    this.scaleFactor = config.scaleFactor === undefined ? 1.0 : config.scaleFactor;
    // Physical screen coordinates are not inferred for window, viewport,
    // document, application or world frames. Only screen itself defaults to 0.
    const noOffsets = config.screenOffsetX === undefined && config.screenOffsetY === undefined;
    if (!noOffsets && (config.screenOffsetX === undefined || config.screenOffsetY === undefined)) {
      throw new ValidationError("screen offsets must be supplied as a pair");
    }
    const defaultOffset = this.space === CoordinateSpace.SCREEN ? 0 : null;
    this.screenOffsetX = noOffsets ? defaultOffset : config.screenOffsetX!;
    this.screenOffsetY = noOffsets ? defaultOffset : config.screenOffsetY!;

    assertEnum("space", this.space, Object.values(CoordinateSpace));
    assertEnum("unit", this.unit, Object.values(CoordinateUnit));
    assertEnum("origin", this.origin, Object.values(CoordinateOrigin));

    assertFinite("width", this.width);
    assertFinite("height", this.height);
    assertFinite("scale_factor", this.scaleFactor);

    if ((this.screenOffsetX === null) !== (this.screenOffsetY === null)) {
      throw new ValidationError(
        "screen_offset_x and screen_offset_y must both be known or both be null"
      );
    }
    if (this.screenOffsetX !== null && this.screenOffsetY !== null) {
      assertFinite("screen_offset_x", this.screenOffsetX);
      assertFinite("screen_offset_y", this.screenOffsetY);
    }
    if (this.width <= 0 || this.height <= 0) {
      throw new ValidationError("Coordinate frame width and height must be positive");
    }
    if (this.scaleFactor <= 0) {
      throw new ValidationError("scale_factor must be positive");
    }
    if (
      this.xAxis !== AxisDirection.POSITIVE_RIGHT &&
      this.xAxis !== AxisDirection.POSITIVE_LEFT
    ) {
      throw new ValidationError("x_axis must describe a horizontal direction");
    }
    if (
      this.yAxis !== AxisDirection.POSITIVE_DOWN &&
      this.yAxis !== AxisDirection.POSITIVE_UP
    ) {
      throw new ValidationError("y_axis must describe a vertical direction");
    }
  }

  toScreenPoint(point: Point2D): Point2D {
    requireRecord("point", point);
    assertFinite("x", point.x);
    assertFinite("y", point.y);
    this.requireScreenMapping();
    let x = this.xAxis === AxisDirection.POSITIVE_RIGHT ? point.x : -point.x;
    let y = this.yAxis === AxisDirection.POSITIVE_DOWN ? point.y : -point.y;
    if (this.origin === CoordinateOrigin.CENTER) {
      x += this.width / 2;
      y += this.height / 2;
    }
    return finitePoint({
      x: x * this.scaleFactor + this.screenOffsetX!,
      y: y * this.scaleFactor + this.screenOffsetY!,
    });
  }

  fromScreenPoint(point: Point2D): Point2D {
    requireRecord("point", point);
    assertFinite("x", point.x);
    assertFinite("y", point.y);
    this.requireScreenMapping();
    let x = (point.x - this.screenOffsetX!) / this.scaleFactor;
    let y = (point.y - this.screenOffsetY!) / this.scaleFactor;
    if (this.origin === CoordinateOrigin.CENTER) {
      x -= this.width / 2;
      y -= this.height / 2;
    }
    if (this.xAxis === AxisDirection.POSITIVE_LEFT) {
      x = -x;
    }
    if (this.yAxis === AxisDirection.POSITIVE_UP) {
      y = -y;
    }
    return finitePoint({ x, y });
  }

  toScreenRect(rect: Rect): Rect {
    requireRecord("rect", rect);
    assertFinite("rect.x", rect.x);
    assertFinite("rect.y", rect.y);
    assertFinite("rect.width", rect.width);
    assertFinite("rect.height", rect.height);
    if (rect.width < 0 || rect.height < 0) {
      throw new ValidationError("Rectangle width and height must be non-negative");
    }
    const first = this.toScreenPoint({ x: rect.x, y: rect.y });
    const second = this.toScreenPoint({
      x: rect.x + rect.width,
      y: rect.y + rect.height,
    });
    const left = Math.min(first.x, second.x);
    const right = Math.max(first.x, second.x);
    const top = Math.min(first.y, second.y);
    const bottom = Math.max(first.y, second.y);
    const width = right - left, height = bottom - top;
    assertFinite("converted width", width);
    assertFinite("converted height", height);
    return { x: left, y: top, width, height };
  }

  private requireScreenMapping(): void {
    if (this.unit === CoordinateUnit.WORLD || this.space === CoordinateSpace.GAME_WORLD) {
      throw new ValidationError(
        "World coordinates need an explicit camera/projection transform; they cannot be treated as screen pixels"
      );
    }
    if (this.screenOffsetX === null || this.screenOffsetY === null) {
      throw new ValidationError(
        "Physical screen mapping is unavailable because the screen offset is unknown"
      );
    }
  }
}
