"""Read-only Linux desktop adapter using the AT-SPI accessibility bus."""
from __future__ import annotations

import sys
from collections.abc import Iterable
from typing import Any

from uair.adapter import EnvironmentAdapter
from uair.models import (
    ActionExecution, ActionRequest, Capability, EnvironmentDescriptor,
    Observation, ObservationKind, VerificationResult,
)

_PRIVATE_ROLES = frozenset({
    "text", "entry", "password text", "document text", "terminal",
    "paragraph", "list item", "table cell", "tree item",
})
_LABEL_ROLES = frozenset({
    "push button", "toggle button", "check box", "radio button",
    "link", "menu item", "page tab", "tab", "heading", "label",
})


def _call(source: Any, name: str, default: Any = None) -> Any:
    method = getattr(source, name, None)
    if not callable(method):
        return default
    try:
        return method()
    except Exception:
        return default


def _state_contains(state_set: Any, state: Any) -> bool | None:
    contains = getattr(state_set, "contains", None)
    if not callable(contains):
        return None
    try:
        return bool(contains(state))
    except Exception:
        return None


class LinuxAtSpiDesktopAdapter(EnvironmentAdapter):
    """Read a bounded Linux AT-SPI application/control tree.

    Install distro-provided bindings (for example python3-pyatspi and
    at-spi2-core on Debian/Ubuntu); this is not a PyPI dependency.
    """

    def __init__(
        self,
        desktop_root: Any | None = None,
        pyatspi_module: Any | None = None,
        environment_id: str = "linux-desktop",
        max_applications: int = 20,
        max_nodes: int = 500,
        max_depth: int = 8,
    ) -> None:
        if max_applications < 1 or max_nodes < 1 or max_depth < 1:
            raise ValueError("Linux desktop observation limits must be positive.")
        if desktop_root is None:
            if sys.platform != "linux":
                raise OSError("LinuxAtSpiDesktopAdapter requires Linux.")
            try:
                import pyatspi as pyatspi_module
            except ImportError as exc:
                raise RuntimeError(
                    "Install AT-SPI bindings and the accessibility bus, e.g. "
                    "'sudo apt install python3-pyatspi at-spi2-core'."
                ) from exc
            try:
                desktop_root = pyatspi_module.Registry.getDesktop(0)
            except Exception as exc:
                raise RuntimeError(
                    "Could not connect to the AT-SPI desktop registry. "
                    "Check that a graphical session and at-spi2-core are running."
                ) from exc

        self._root = desktop_root
        self._pyatspi = pyatspi_module
        self._max_applications = max_applications
        self._max_nodes = max_nodes
        self._max_depth = max_depth
        self._descriptor = EnvironmentDescriptor(
            environment_id=environment_id,
            name="Linux desktop accessibility tree",
            adapter_name="atspi.desktop",
            capabilities=(Capability(
                "desktop.read",
                "Read bounded Linux AT-SPI application and control metadata.",
            ),),
            read_capability="desktop.read",
            metadata={
                "platform": "linux",
                "backend": "AT-SPI",
                "mode": "read_only",
                "control_values_read": False,
                "max_nodes": max_nodes,
                "max_depth": max_depth,
            },
        )

    @property
    def descriptor(self) -> EnvironmentDescriptor:
        return self._descriptor

    def _state(self, accessible: Any, name: str) -> bool | None:
        state_set = _call(accessible, "getState")
        if state_set is None:
            return None
        constant_name = {
            "showing": "STATE_SHOWING",
            "visible": "STATE_VISIBLE",
            "enabled": "STATE_ENABLED",
        }[name]
        state_value = getattr(self._pyatspi, constant_name, name) if self._pyatspi else name
        return _state_contains(state_set, state_value)

    def _node(self, accessible: Any, depth: int, budget: list[int]) -> dict[str, Any]:
        budget[0] += 1
        role_value = _call(accessible, "getRoleName", "unknown")
        role = str(role_value or "unknown").strip().casefold()
        node: dict[str, Any] = {
            "role": role,
            "depth": depth,
            "showing": self._state(accessible, "showing"),
            "visible": self._state(accessible, "visible"),
            "enabled": self._state(accessible, "enabled"),
        }
        if role not in _PRIVATE_ROLES and (
            role in _LABEL_ROLES or role in {"application", "frame", "window", "dialog"}
        ):
            name = _call(accessible, "getName")
            if isinstance(name, str) and name:
                node["name"] = name[:240]

        child_count = getattr(accessible, "childCount", 0)
        if not isinstance(child_count, int) or child_count < 0:
            child_count = 0
        node["child_count"] = child_count
        children: list[dict[str, Any]] = []
        getter = getattr(accessible, "getChildAtIndex", None)
        if depth < self._max_depth and budget[0] < self._max_nodes and callable(getter):
            for index in range(child_count):
                if budget[0] >= self._max_nodes:
                    break
                try:
                    child = getter(index)
                except Exception:
                    continue
                if child is not None:
                    children.append(self._node(child, depth + 1, budget))
        node["children"] = children
        node["children_truncated"] = len(children) < child_count
        return node

    def observe(self) -> Iterable[Observation]:
        root_count = getattr(self._root, "childCount", 0)
        root_count = root_count if isinstance(root_count, int) and root_count > 0 else 0
        applications: list[dict[str, Any]] = []
        budget = [0]
        getter = getattr(self._root, "getChildAtIndex", None)
        if callable(getter):
            for index in range(min(root_count, self._max_applications)):
                if budget[0] >= self._max_nodes:
                    break
                try:
                    application = getter(index)
                except Exception:
                    continue
                if application is not None:
                    applications.append(self._node(application, 0, budget))

        yield Observation(
            environment_id=self.descriptor.environment_id,
            adapter_name=self.descriptor.adapter_name,
            kind=ObservationKind.STRUCTURED_STATE,
            data={
                "applications": applications,
                "application_count_returned": len(applications),
                "applications_truncated": len(applications) < root_count,
                "nodes_visited": budget[0],
                "node_limit": self._max_nodes,
                "evidence_source": "linux_atspi_accessibility",
                "control_values_read": False,
            },
            source_reference="atspi://desktop/applications",
            visible_to_user=None,
        )

    def execute(self, action: ActionRequest) -> ActionExecution:
        return ActionExecution(
            False,
            message="The Linux AT-SPI desktop adapter is read-only; no action was attempted.",
        )

    def verify(self, action: ActionRequest, execution: ActionExecution) -> VerificationResult:
        return VerificationResult(False, note="The read-only Linux desktop adapter cannot verify actions.")
