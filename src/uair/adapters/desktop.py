"""Windows UI Automation adapter backed by pywinauto's UIA backend.

This adapter is deliberately read-only. It reads accessible window/control
structure, not text-field values or screenshots.
"""
from __future__ import annotations

import sys
from collections.abc import Iterable
from typing import Any

from uair.adapter import EnvironmentAdapter
from uair.models import (
    ActionExecution, ActionRequest, Capability, EnvironmentDescriptor,
    Observation, ObservationKind, VerificationResult,
)

_PRIVATE_VALUE_CONTROL_TYPES = frozenset(
    {"edit", "document", "text", "listitem", "dataitem", "cell"}
)


def _read_attribute(source: Any, name: str, default: Any = None) -> Any:
    try:
        value = getattr(source, name)
    except Exception:
        return default
    return default if callable(value) else value


def _call_boolean(source: Any, name: str) -> bool | None:
    method = getattr(source, name, None)
    if not callable(method):
        return None
    try:
        return bool(method())
    except Exception:
        return None


class PywinautoDesktopAdapter(EnvironmentAdapter):
    """Observe accessible Windows desktop controls using the UIA backend.

    The desktop argument can be injected for tests. In normal use pywinauto
    is imported lazily and a Desktop(backend="uia") object is created.
    """

    def __init__(
        self,
        desktop: Any | None = None,
        environment_id: str = "desktop",
        backend: str = "uia",
        max_windows: int = 25,
        max_controls_per_window: int = 100,
    ) -> None:
        if max_windows < 1 or max_controls_per_window < 1:
            raise ValueError("Desktop observation limits must be positive.")
        if desktop is None:
            if sys.platform != "win32":
                raise OSError(
                    "The pywinauto 0.6.x desktop adapter currently requires Windows."
                )
            try:
                from pywinauto import Desktop
            except ImportError as exc:
                raise RuntimeError(
                    "Install the optional Windows desktop dependency with "
                    "pip install -e '.[desktop]'."
                ) from exc
            desktop = Desktop(backend=backend)

        self._desktop = desktop
        self._backend = backend
        self._max_windows = max_windows
        self._max_controls_per_window = max_controls_per_window
        self._descriptor = EnvironmentDescriptor(
            environment_id=environment_id,
            name="Windows desktop accessibility tree",
            adapter_name="pywinauto.desktop",
            capabilities=(
                Capability(
                    "desktop.read",
                    "Read visible top-level windows and bounded UI Automation metadata.",
                ),
            ),
            read_capability="desktop.read",
            metadata={
                "platform": "windows",
                "backend": backend,
                "mode": "read_only",
                "values_read": False,
            },
        )

    @property
    def descriptor(self) -> EnvironmentDescriptor:
        return self._descriptor

    def _control_snapshot(self, wrapper: Any, index: int) -> dict[str, Any]:
        info = getattr(wrapper, "element_info", wrapper)
        control_type = str(_read_attribute(info, "control_type", "unknown") or "unknown")
        result: dict[str, Any] = {
            "index": index,
            "control_type": control_type,
            "automation_id": _read_attribute(info, "automation_id"),
            "class_name": _read_attribute(info, "class_name"),
            "enabled": _call_boolean(wrapper, "is_enabled"),
            "visible": _call_boolean(wrapper, "is_visible"),
        }
        if control_type.casefold() not in _PRIVATE_VALUE_CONTROL_TYPES:
            result["accessible_name"] = _read_attribute(info, "name")
        return result

    def _window_snapshot(self, wrapper: Any, index: int) -> dict[str, Any]:
        info = getattr(wrapper, "element_info", wrapper)
        try:
            descendants = list(wrapper.descendants())
        except Exception:
            descendants = []
        controls = [
            self._control_snapshot(control, control_index)
            for control_index, control in enumerate(descendants[: self._max_controls_per_window])
        ]
        return {
            "index": index,
            "title": _read_attribute(info, "name"),
            "process_id": _read_attribute(info, "process_id"),
            "class_name": _read_attribute(info, "class_name"),
            "controls": controls,
            "controls_truncated": len(descendants) > self._max_controls_per_window,
        }

    def observe(self) -> Iterable[Observation]:
        windows = list(self._desktop.windows(visible_only=True))
        selected = windows[: self._max_windows]
        snapshots = [
            self._window_snapshot(window, index)
            for index, window in enumerate(selected)
        ]
        return (
            Observation(
                environment_id=self.descriptor.environment_id,
                adapter_name=self.descriptor.adapter_name,
                kind=ObservationKind.STRUCTURED_STATE,
                data={
                    "windows": snapshots,
                    "window_count_returned": len(snapshots),
                    "windows_truncated": len(windows) > self._max_windows,
                    "backend": self._backend,
                    "evidence_source": "windows_uia",
                    "control_values_read": False,
                },
                source_reference="uia://desktop/windows",
                visible_to_user=None,
            ),
        )

    def execute(self, action: ActionRequest) -> ActionExecution:
        return ActionExecution(
            False,
            message="The desktop accessibility adapter is read-only; no action was attempted.",
        )

    def verify(
        self, action: ActionRequest, execution: ActionExecution
    ) -> VerificationResult:
        return VerificationResult(False, note="The read-only desktop adapter cannot verify actions.")
