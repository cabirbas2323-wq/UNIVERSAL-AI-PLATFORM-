"""Explicit coordinate-frame definitions and deterministic screen conversion."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
import math


class CoordinateSpace(str, Enum):
    SCREEN = "screen"
    WINDOW = "window"
    VIEWPORT = "viewport"
    DOCUMENT = "document"
    APPLICATION = "application"
    GAME_WORLD = "game_world"
    CUSTOM = "custom"


class CoordinateUnit(str, Enum):
    PIXEL = "pixel"
    DIP = "dip"
    WORLD = "world"


class CoordinateOrigin(str, Enum):
    TOP_LEFT = "top_left"
    CENTER = "center"


class AxisDirection(str, Enum):
    POSITIVE_RIGHT = "positive_right"
    POSITIVE_LEFT = "positive_left"
    POSITIVE_DOWN = "positive_down"
    POSITIVE_UP = "positive_up"


@dataclass(frozen=True, slots=True)
class Point2D:
    x: float
    y: float

    def __post_init__(self) -> None:
        _finite("x", self.x)
        _finite("y", self.y)


@dataclass(frozen=True, slots=True)
class Rect:
    """Rectangle anchored at (x, y), extending along the frame's positive axes."""

    x: float
    y: float
    width: float
    height: float

    def __post_init__(self) -> None:
        for name, value in (("x", self.x), ("y", self.y), ("width", self.width), ("height", self.height)):
            _finite(name, value)
        if self.width < 0 or self.height < 0:
            raise ValueError("Rectangle width and height must be non-negative")


@dataclass(frozen=True, slots=True)
class CoordinateFrame:
    """A named coordinate frame with an optional mapping to physical screen pixels.

    Width and height are expressed in the frame's own units. Scale factor
    converts those units to physical pixels. Screen offsets locate the frame's
    top-left corner in physical screen pixels. Set both offsets to None when
    that relationship is unknown (for example, a browser viewport without
    desktop-window geometry). A game-world frame requires an explicit camera or
    projection transform and is never treated as pixels by this class.
    """

    frame_id: str
    space: CoordinateSpace
    width: float
    height: float
    unit: CoordinateUnit = CoordinateUnit.PIXEL
    origin: CoordinateOrigin = CoordinateOrigin.TOP_LEFT
    x_axis: AxisDirection = AxisDirection.POSITIVE_RIGHT
    y_axis: AxisDirection = AxisDirection.POSITIVE_DOWN
    scale_factor: float = 1.0
    screen_offset_x: float | None = 0.0
    screen_offset_y: float | None = 0.0

    def __post_init__(self) -> None:
        if not self.frame_id.strip():
            raise ValueError("frame_id must not be empty")
        for name, value in (
            ("width", self.width),
            ("height", self.height),
            ("scale_factor", self.scale_factor),
        ):
            _finite(name, value)
        if (self.screen_offset_x is None) != (self.screen_offset_y is None):
            raise ValueError("screen_offset_x and screen_offset_y must both be known or both be None")
        if self.screen_offset_x is not None:
            _finite("screen_offset_x", self.screen_offset_x)
            _finite("screen_offset_y", self.screen_offset_y)
        if self.width <= 0 or self.height <= 0:
            raise ValueError("Coordinate frame width and height must be positive")
        if self.scale_factor <= 0:
            raise ValueError("scale_factor must be positive")
        if self.unit is CoordinateUnit.WORLD or self.space is CoordinateSpace.GAME_WORLD:
            return
        if self.x_axis not in (AxisDirection.POSITIVE_RIGHT, AxisDirection.POSITIVE_LEFT):
            raise ValueError("x_axis must describe a horizontal direction")
        if self.y_axis not in (AxisDirection.POSITIVE_DOWN, AxisDirection.POSITIVE_UP):
            raise ValueError("y_axis must describe a vertical direction")

    def to_screen_point(self, point: Point2D) -> Point2D:
        """Convert a frame-local point to physical screen pixels."""
        self._require_screen_mapping()
        x = point.x if self.x_axis is AxisDirection.POSITIVE_RIGHT else -point.x
        y = point.y if self.y_axis is AxisDirection.POSITIVE_DOWN else -point.y
        if self.origin is CoordinateOrigin.CENTER:
            x += self.width / 2
            y += self.height / 2
        return Point2D(
            x * self.scale_factor + self.screen_offset_x,
            y * self.scale_factor + self.screen_offset_y,
        )

    def from_screen_point(self, point: Point2D) -> Point2D:
        """Convert physical screen pixels back into this frame's coordinates."""
        self._require_screen_mapping()
        x = (point.x - self.screen_offset_x) / self.scale_factor
        y = (point.y - self.screen_offset_y) / self.scale_factor
        if self.origin is CoordinateOrigin.CENTER:
            x -= self.width / 2
            y -= self.height / 2
        if self.x_axis is AxisDirection.POSITIVE_LEFT:
            x = -x
        if self.y_axis is AxisDirection.POSITIVE_UP:
            y = -y
        return Point2D(x, y)

    def to_screen_rect(self, rect: Rect) -> Rect:
        """Convert a frame-local rectangle into a normalized screen rectangle."""
        first = self.to_screen_point(Point2D(rect.x, rect.y))
        second = self.to_screen_point(Point2D(rect.x + rect.width, rect.y + rect.height))
        left, right = sorted((first.x, second.x))
        top, bottom = sorted((first.y, second.y))
        return Rect(left, top, right - left, bottom - top)

    def _require_screen_mapping(self) -> None:
        if self.unit is CoordinateUnit.WORLD or self.space is CoordinateSpace.GAME_WORLD:
            raise ValueError(
                "World coordinates need an explicit camera/projection transform; "
                "they cannot be treated as screen pixels"
            )
        if self.screen_offset_x is None or self.screen_offset_y is None:
            raise ValueError(
                "Physical screen mapping is unavailable because the screen offset is unknown"
            )


def _finite(name: str, value: float) -> None:
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
