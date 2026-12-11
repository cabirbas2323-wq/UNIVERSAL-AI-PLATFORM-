"""Coordinate frames for translating environment geometry into a common space.

Frames are parented (for example screen -> window -> viewport -> element).
Each child frame declares its offset and scale into its parent. This keeps
physical pixels, CSS pixels, and application/world units explicit rather than
mixing unrelated coordinate origins.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from math import isfinite


class CoordinateOrigin(str, Enum):
    TOP_LEFT = "top_left"
    CENTER = "center"


@dataclass(frozen=True)
class CoordinateFrame:
    frame_id: str
    parent_id: str | None
    units: str
    width: float
    height: float
    origin: CoordinateOrigin = CoordinateOrigin.TOP_LEFT
    offset_x_to_parent: float = 0.0
    offset_y_to_parent: float = 0.0
    scale_x_to_parent: float = 1.0
    scale_y_to_parent: float = 1.0

    def __post_init__(self) -> None:
        if not isinstance(self.frame_id, str) or not self.frame_id.strip():
            raise ValueError("Coordinate frame ID is required.")
        if not isinstance(self.units, str) or not self.units.strip():
            raise ValueError("Coordinate frame units are required.")
        object.__setattr__(self, "origin", CoordinateOrigin(self.origin))
        numeric = (
            self.width,
            self.height,
            self.offset_x_to_parent,
            self.offset_y_to_parent,
            self.scale_x_to_parent,
            self.scale_y_to_parent,
        )
        if not all(isfinite(value) for value in numeric):
            raise ValueError("Coordinate frame values must be finite numbers.")
        if self.width <= 0 or self.height <= 0:
            raise ValueError("Coordinate frame dimensions must be positive.")
        if self.scale_x_to_parent <= 0 or self.scale_y_to_parent <= 0:
            raise ValueError("Coordinate frame scales must be positive.")
        if self.parent_id == self.frame_id:
            raise ValueError("A coordinate frame cannot parent itself.")
        if self.parent_id is None:
            if (
                self.offset_x_to_parent != 0
                or self.offset_y_to_parent != 0
                or self.scale_x_to_parent != 1
                or self.scale_y_to_parent != 1
            ):
                raise ValueError("The root frame cannot transform into a parent.")
            if self.origin != CoordinateOrigin.TOP_LEFT:
                raise ValueError("The root frame must use a top-left origin.")


@dataclass(frozen=True)
class CoordinatePoint:
    frame_id: str
    x: float
    y: float

    def __post_init__(self) -> None:
        if not self.frame_id.strip() or not isfinite(self.x) or not isfinite(self.y):
            raise ValueError("Coordinate point requires a frame ID and finite x/y values.")


@dataclass(frozen=True)
class CoordinateRect:
    frame_id: str
    x: float
    y: float
    width: float
    height: float

    def __post_init__(self) -> None:
        if not self.frame_id.strip():
            raise ValueError("Coordinate rectangle requires a frame ID.")
        if not all(isfinite(value) for value in (self.x, self.y, self.width, self.height)):
            raise ValueError("Coordinate rectangle values must be finite numbers.")
        if self.width < 0 or self.height < 0:
            raise ValueError("Coordinate rectangle dimensions cannot be negative.")


class CoordinateSpace:
    """A tree of coordinate frames with reversible affine scale/offset transforms."""

    def __init__(self) -> None:
        self._frames: dict[str, CoordinateFrame] = {}
        self._root_id: str | None = None

    @property
    def root_id(self) -> str | None:
        return self._root_id

    def add_frame(self, frame: CoordinateFrame) -> None:
        if frame.frame_id in self._frames:
            raise ValueError(f"Coordinate frame already exists: {frame.frame_id}")
        if frame.parent_id is None:
            if self._root_id is not None:
                raise ValueError("A coordinate space can contain only one root frame.")
            self._root_id = frame.frame_id
        elif frame.parent_id not in self._frames:
            raise ValueError(f"Unknown parent coordinate frame: {frame.parent_id}")
        self._frames[frame.frame_id] = frame

    def get_frame(self, frame_id: str) -> CoordinateFrame:
        try:
            return self._frames[frame_id]
        except KeyError as exc:
            raise ValueError(f"Unknown coordinate frame: {frame_id}") from exc

    def _path_to_root(self, frame_id: str) -> list[CoordinateFrame]:
        frame = self.get_frame(frame_id)
        path = [frame]
        visited = {frame.frame_id}
        while frame.parent_id is not None:
            frame = self.get_frame(frame.parent_id)
            if frame.frame_id in visited:
                raise ValueError("Coordinate frame hierarchy contains a cycle.")
            visited.add(frame.frame_id)
            path.append(frame)
        if not path or path[-1].frame_id != self._root_id:
            raise ValueError("Coordinate frame is not connected to the root.")
        return path

    @staticmethod
    def _to_parent_point(
        frame: CoordinateFrame, x: float, y: float
    ) -> tuple[float, float]:
        if frame.origin == CoordinateOrigin.CENTER:
            x += frame.width / 2
            y += frame.height / 2
        return (
            frame.offset_x_to_parent + x * frame.scale_x_to_parent,
            frame.offset_y_to_parent + y * frame.scale_y_to_parent,
        )

    @staticmethod
    def _from_parent_point(
        frame: CoordinateFrame, x: float, y: float
    ) -> tuple[float, float]:
        local_x = (x - frame.offset_x_to_parent) / frame.scale_x_to_parent
        local_y = (y - frame.offset_y_to_parent) / frame.scale_y_to_parent
        if frame.origin == CoordinateOrigin.CENTER:
            local_x -= frame.width / 2
            local_y -= frame.height / 2
        return local_x, local_y

    def to_root(self, point: CoordinatePoint) -> CoordinatePoint:
        path = self._path_to_root(point.frame_id)
        x, y = point.x, point.y
        for frame in path[:-1]:
            x, y = self._to_parent_point(frame, x, y)
        return CoordinatePoint(path[-1].frame_id, x, y)

    def from_root(self, point: CoordinatePoint, target_frame_id: str) -> CoordinatePoint:
        if point.frame_id != self._root_id:
            raise ValueError("from_root requires a point expressed in the root frame.")
        path = self._path_to_root(target_frame_id)
        x, y = point.x, point.y
        for frame in reversed(path[:-1]):
            x, y = self._from_parent_point(frame, x, y)
        return CoordinatePoint(target_frame_id, x, y)

    def convert_point(
        self, point: CoordinatePoint, target_frame_id: str
    ) -> CoordinatePoint:
        if point.frame_id == target_frame_id:
            self.get_frame(point.frame_id)
            return point
        return self.from_root(self.to_root(point), target_frame_id)

    @staticmethod
    def _to_parent_rect(
        frame: CoordinateFrame,
        x: float,
        y: float,
        width: float,
        height: float,
    ) -> tuple[float, float, float, float]:
        if frame.origin == CoordinateOrigin.CENTER:
            x += frame.width / 2
            y += frame.height / 2
        return (
            frame.offset_x_to_parent + x * frame.scale_x_to_parent,
            frame.offset_y_to_parent + y * frame.scale_y_to_parent,
            width * frame.scale_x_to_parent,
            height * frame.scale_y_to_parent,
        )

    @staticmethod
    def _from_parent_rect(
        frame: CoordinateFrame,
        x: float,
        y: float,
        width: float,
        height: float,
    ) -> tuple[float, float, float, float]:
        x = (x - frame.offset_x_to_parent) / frame.scale_x_to_parent
        y = (y - frame.offset_y_to_parent) / frame.scale_y_to_parent
        if frame.origin == CoordinateOrigin.CENTER:
            x -= frame.width / 2
            y -= frame.height / 2
        return (
            x,
            y,
            width / frame.scale_x_to_parent,
            height / frame.scale_y_to_parent,
        )

    def to_root_rect(self, rect: CoordinateRect) -> CoordinateRect:
        path = self._path_to_root(rect.frame_id)
        x, y, width, height = rect.x, rect.y, rect.width, rect.height
        for frame in path[:-1]:
            x, y, width, height = self._to_parent_rect(
                frame, x, y, width, height
            )
        return CoordinateRect(path[-1].frame_id, x, y, width, height)

    def convert_rect(
        self, rect: CoordinateRect, target_frame_id: str
    ) -> CoordinateRect:
        if rect.frame_id == target_frame_id:
            self.get_frame(rect.frame_id)
            return rect
        root_rect = self.to_root_rect(rect)
        target_path = self._path_to_root(target_frame_id)
        x, y, width, height = (
            root_rect.x, root_rect.y, root_rect.width, root_rect.height
        )
        for frame in reversed(target_path[:-1]):
            x, y, width, height = self._from_parent_rect(
                frame, x, y, width, height
            )
        return CoordinateRect(target_frame_id, x, y, width, height)
