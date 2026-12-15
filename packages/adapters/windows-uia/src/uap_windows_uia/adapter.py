"""Read-only Windows UI Automation adapter backed by pywinauto.

pywinauto is imported lazily so the platform's core and other adapters remain
usable on non-Windows hosts without installing Windows-only dependencies.
"""

from __future__ import annotations

import asyncio
from collections import deque
import os
import uuid
from datetime import datetime, timezone
from typing import Callable, Iterable

from uap_environment import (
    AdapterDescriptor,
    CoordinateFrame,
    CoordinateOrigin,
    CoordinateSpace,
    CoordinateUnit,
    ElementSnapshot,
    EnvironmentObservation,
    Evidence,
    EvidenceSource,
    ObservationRequest,
    Rect,
)


class WindowsUIAUnavailableError(RuntimeError):
    """Raised when Windows UI Automation cannot be initialized."""


def _default_desktop_factory():
    if os.name != "nt":
        raise WindowsUIAUnavailableError(
            "Windows UI Automation is available only on Windows."
        )
    try:
        from pywinauto import Desktop
    except ImportError as exc:
        raise WindowsUIAUnavailableError(
            "pywinauto is not installed. Install this adapter with its [windows] extra."
        ) from exc
    return Desktop(backend="uia")


def _default_screen_geometry() -> tuple[int, int, int, int]:
    """Return virtual-screen origin and size: left, top, width, height."""
    if os.name != "nt":
        raise WindowsUIAUnavailableError(
            "Windows screen geometry is available only on Windows."
        )
    import ctypes

    user32 = ctypes.windll.user32
    left = int(user32.GetSystemMetrics(76))   # SM_XVIRTUALSCREEN
    top = int(user32.GetSystemMetrics(77))    # SM_YVIRTUALSCREEN
    width = int(user32.GetSystemMetrics(78))  # SM_CXVIRTUALSCREEN
    height = int(user32.GetSystemMetrics(79)) # SM_CYVIRTUALSCREEN
    if width <= 0 or height <= 0:
        width = int(user32.GetSystemMetrics(0))
        height = int(user32.GetSystemMetrics(1))
        left = 0
        top = 0
    if width <= 0 or height <= 0:
        raise WindowsUIAUnavailableError("Windows returned invalid virtual-screen geometry.")
    return left, top, width, height


def _member_value(instance, name: str):
    """Read a property or zero-argument method without assuming which is exposed."""
    try:
        value = getattr(instance, name)
        return value() if callable(value) else value
    except Exception:
        return None


def _optional_bool(wrapper, info, name: str) -> bool | None:
    for instance in (info, wrapper):
        for attribute in (f"is_{name}", name):
            value = _member_value(instance, attribute)
            if isinstance(value, bool):
                return value
    return None


def _rectangle(wrapper, info, screen_left: int, screen_top: int) -> Rect | None:
    value = _member_value(info, "rectangle")
    if value is None:
        value = _member_value(wrapper, "rectangle")
    if value is None:
        return None
    try:
        left = float(getattr(value, "left"))
        top = float(getattr(value, "top"))
        right = float(getattr(value, "right"))
        bottom = float(getattr(value, "bottom"))
        width = right - left
        height = bottom - top
        if width < 0 or height < 0:
            return None
        # UIA returns virtual-screen coordinates. Convert them to the named
        # frame's local origin; the frame retains the actual screen offset.
        return Rect(left - screen_left, top - screen_top, width, height)
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None


class WindowsUIAAdapter:
    """Expose a bounded, read-only snapshot of the Windows UIA control tree.

    Text labels are opt-in. This adapter never exposes action methods, so a
    discovered UI element cannot be clicked or edited through this package.
    """

    def __init__(
        self,
        *,
        max_elements: int = 500,
        include_labels: bool = False,
        desktop_factory: Callable[[], object] | None = None,
        screen_geometry_provider: Callable[[], tuple[int, int, int, int]] | None = None,
    ) -> None:
        if isinstance(max_elements, bool) or not isinstance(max_elements, int) or max_elements < 1:
            raise ValueError("max_elements must be a positive integer")
        if desktop_factory is not None and not callable(desktop_factory):
            raise TypeError("desktop_factory must be callable or None")
        if screen_geometry_provider is not None and not callable(screen_geometry_provider):
            raise TypeError("screen_geometry_provider must be callable or None")
        self._max_elements = max_elements
        self._include_labels = bool(include_labels)
        self._desktop_factory = desktop_factory or _default_desktop_factory
        self._screen_geometry_provider = screen_geometry_provider or _default_screen_geometry

    @property
    def descriptor(self) -> AdapterDescriptor:
        return AdapterDescriptor(
            adapter_id="windows.uia",
            display_name="Windows UI Automation",
            version="0.1.0",
            supported_spaces=(CoordinateSpace.SCREEN,),
            capabilities=("observe.desktop.uia", "observe.accessibility"),
            metadata={"backend": "uia", "read_only": "true"},
        )

    async def observe(self, request: ObservationRequest) -> EnvironmentObservation:
        """Collect a bounded snapshot without blocking the host event loop."""
        return await asyncio.to_thread(self._observe_sync, request)

    def _observe_sync(self, request: ObservationRequest) -> EnvironmentObservation:
        screen_left, screen_top, screen_width, screen_height = self._screen_geometry_provider()
        if screen_width <= 0 or screen_height <= 0:
            raise WindowsUIAUnavailableError("Screen geometry provider returned invalid dimensions.")

        frame_id = "windows.virtual-screen"
        frame = CoordinateFrame(
            frame_id=frame_id,
            space=CoordinateSpace.SCREEN,
            width=float(screen_width),
            height=float(screen_height),
            unit=CoordinateUnit.PIXEL,
            origin=CoordinateOrigin.TOP_LEFT,
            screen_offset_x=float(screen_left),
            screen_offset_y=float(screen_top),
        )

        desktop = self._desktop_factory()
        windows = list(desktop.windows())
        elements: list[ElementSnapshot] = []
        skipped = 0
        truncated = False

        nodes_visited = 0
        max_nodes_to_visit = self._max_elements * 4

        for window in windows:
            pending = deque((window,))
            while pending:
                if len(elements) >= self._max_elements or nodes_visited >= max_nodes_to_visit:
                    truncated = True
                    break

                wrapper = pending.popleft()
                nodes_visited += 1
                try:
                    info = getattr(wrapper, "element_info", wrapper)
                    control_type = _member_value(info, "control_type")
                    role = str(control_type).strip() if control_type else "UIAElement"
                    label = None
                    if self._include_labels:
                        name = _member_value(info, "name")
                        if name is not None and str(name).strip():
                            label = str(name).strip()

                    elements.append(
                        ElementSnapshot(
                            element_id=f"uia:{len(elements):06d}",
                            role=role,
                            label=label,
                            bounds=_rectangle(wrapper, info, screen_left, screen_top),
                            frame_id=frame_id,
                            visible=_optional_bool(wrapper, info, "visible"),
                            enabled=_optional_bool(wrapper, info, "enabled"),
                        )
                    )
                except Exception:
                    skipped += 1

                try:
                    pending.extend(wrapper.children())
                except Exception:
                    skipped += 1

            if truncated:
                break

        captured_at = datetime.now(timezone.utc)
        return EnvironmentObservation(
            observation_id=f"uia:{uuid.uuid4()}",
            environment_id=request.environment_id,
            adapter_id=self.descriptor.adapter_id,
            captured_at=captured_at,
            frames=(frame,),
            elements=tuple(elements),
            evidence=(
                Evidence(
                    source=EvidenceSource.STRUCTURAL,
                    description=(
                        "Read-only Windows UI Automation snapshot; "
                        "no screenshot or input action was used."
                    ),
                ),
            ),
            metadata={
                "backend": "uia",
                "windows_seen": len(windows),
                "elements_returned": len(elements),
                "elements_skipped": skipped,
                "nodes_visited": nodes_visited,
                "truncated": truncated,
                "labels_included": self._include_labels,
                "screen_origin_x": screen_left,
                "screen_origin_y": screen_top,
            },
        )
