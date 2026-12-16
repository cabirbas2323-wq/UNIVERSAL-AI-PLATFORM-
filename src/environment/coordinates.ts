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
    if (typeof config.frameId !== "string" || !config.frameId.trim()) {
      throw new ValidationError("frame_id must not be empty");
    }
    this.frameId = config.frameId.trim();
    this.space = config.space;
    this.width = config.width;
    this.height = config.height;
    this.unit = config.unit ?? CoordinateUnit.PIXEL;
    this.origin = config.origin ?? CoordinateOrigin.TOP_LEFT;
    this.xAxis = config.xAxis ?? AxisDirection.POSITIVE_RIGHT;
    this.yAxis = config.yAxis ?? AxisDirection.POSITIVE_DOWN;
    this.scaleFactor = config.scaleFactor ?? 1.0;
    this.screenOffsetX = config.screenOffsetX === undefined ? 0.0 : config.screenOffsetX;
    this.screenOffsetY = config.screenOffsetY === undefined ? 0.0 : config.screenOffsetY;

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
    if (this.unit === CoordinateUnit.WORLD || this.space === CoordinateSpace.GAME_WORLD) {
      return;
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
    assertFinite("x", point.x);
    assertFinite("y", point.y);
    this.requireScreenMapping();
    let x = this.xAxis === AxisDirection.POSITIVE_RIGHT ? point.x : -point.x;
    let y = this.yAxis === AxisDirection.POSITIVE_DOWN ? point.y : -point.y;
    if (this.origin === CoordinateOrigin.CENTER) {
      x += this.width / 2;
      y += this.height / 2;
    }
    return {
      x: x * this.scaleFactor + this.screenOffsetX!,
      y: y * this.scaleFactor + this.screenOffsetY!,
    };
  }

  fromScreenPoint(point: Point2D): Point2D {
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
    return { x, y };
  }

  toScreenRect(rect: Rect): Rect {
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
    return { x: left, y: top, width: right - left, height: bottom - top };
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
