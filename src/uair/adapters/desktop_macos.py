"""Read-only macOS desktop adapter using Apple's Accessibility API."""
from __future__ import annotations

import sys
from collections.abc import Iterable
from typing import Any

from uair.adapter import EnvironmentAdapter
from uair.models import (
    ActionExecution, ActionRequest, Capability, EnvironmentDescriptor,
    Observation, ObservationKind, VerificationResult,
)

_LABEL_ROLES = frozenset({
    "AXButton", "AXCheckBox", "AXRadioButton", "AXLink", "AXMenuItem",
    "AXMenuBarItem", "AXTab", "AXToolbarButton", "AXDisclosureTriangle",
})


def _read_property(source: Any, name: str, default: Any = None) -> Any:
    try:
        value = getattr(source, name)
    except Exception:
        return default
    if callable(value):
        try:
            return value()
        except Exception:
            return default
    return value


class MacOSAccessibilityDesktopAdapter(EnvironmentAdapter):
    """Observe app-scoped AXUIElement trees with bounded node and depth limits.

    The host process must be granted Accessibility permission in macOS
    Privacy & Security settings. The adapter never performs actions.
    """

    def __init__(
        self,
        ax_api: Any | None = None,
        applications: Iterable[Any] | None = None,
        environment_id: str = "macos-desktop",
        max_applications: int = 20,
        max_nodes_per_application: int = 250,
        max_depth: int = 7,
    ) -> None:
        if max_applications < 1 or max_nodes_per_application < 1 or max_depth < 1:
            raise ValueError("macOS desktop observation limits must be positive.")

        if ax_api is None or applications is None:
            if sys.platform != "darwin":
                raise OSError("MacOSAccessibilityDesktopAdapter requires macOS.")
            try:
                import ApplicationServices as ax_api
                from AppKit import NSWorkspace
            except ImportError as exc:
                raise RuntimeError(
                    "Install the optional macOS dependency with "
                    "'python -m pip install -e \".[macos-desktop]'."
                ) from exc
            if applications is None:
                applications = NSWorkspace.sharedWorkspace().runningApplications()

        if ax_api is None:
            raise RuntimeError("An ApplicationServices AX API provider is required.")
        trusted = getattr(ax_api, "AXIsProcessTrusted", None)
        if callable(trusted):
            try:
                is_trusted = bool(trusted())
            except Exception as exc:
                raise PermissionError(
                    "Could not check macOS Accessibility permission for this process."
                ) from exc
            if not is_trusted:
                raise PermissionError(
                    "Grant this Python host Accessibility access in "
                    "System Settings > Privacy & Security > Accessibility."
                )

        self._ax = ax_api
        self._applications = tuple(applications or ())
        self._max_applications = max_applications
        self._max_nodes = max_nodes_per_application
        self._max_depth = max_depth
        self._descriptor = EnvironmentDescriptor(
            environment_id=environment_id,
            name="macOS desktop accessibility tree",
            adapter_name="axui.desktop",
            capabilities=(Capability(
                "desktop.read",
                "Read bounded macOS AXUIElement application/control metadata.",
            ),),
            read_capability="desktop.read",
            metadata={
                "platform": "macos",
                "backend": "Apple Accessibility API (AXUIElement)",
                "mode": "read_only",
                "control_values_read": False,
                "max_nodes_per_application": max_nodes_per_application,
                "max_depth": max_depth,
            },
        )

    @property
    def descriptor(self) -> EnvironmentDescriptor:
        return self._descriptor

    def _copy_attribute(self, element: Any, attribute: str) -> tuple[Any, str | None]:
        try:
            result = self._ax.AXUIElementCopyAttributeValue(element, attribute, None)
        except Exception as exc:
            return None, type(exc).__name__
        if isinstance(result, tuple) and len(result) == 2:
            error, value = result
            success = getattr(self._ax, "kAXErrorSuccess", 0)
            if error != success:
                return None, f"ax_error_{error}"
            return value, None
        return result, None

    def _string_attribute(self, element: Any, attribute: str) -> str | None:
        value, error = self._copy_attribute(element, attribute)
        if error is not None or not isinstance(value, str) or not value:
            return None
        return value[:240]

    def _node(self, element: Any, depth: int, budget: list[int]) -> dict[str, Any]:
        budget[0] += 1
        role = self._string_attribute(element, "AXRole") or "unknown"
        node: dict[str, Any] = {"role": role, "depth": depth}
        subrole = self._string_attribute(element, "AXSubrole")
        if subrole:
            node["subrole"] = subrole
        if role in _LABEL_ROLES or role in {"AXApplication", "AXWindow", "AXSheet"}:
            title = self._string_attribute(element, "AXTitle")
            if title:
                node["title"] = title

        for source, target in (("AXEnabled", "enabled"), ("AXFocused", "focused")):
            value, error = self._copy_attribute(element, source)
            if error is None and isinstance(value, (bool, int)):
                node[target] = bool(value)

        node["child_count"] = 0
        node["children"] = []
        if depth >= self._max_depth or budget[0] >= self._max_nodes:
            node["children_truncated"] = True
            return node

        children, error = self._copy_attribute(element, "AXChildren")
        if error is not None or not isinstance(children, (list, tuple)):
            node["children_error"] = error or "unsupported"
            node["children_truncated"] = False
            return node

        node["child_count"] = len(children)
        selected = []
        for child in children:
            if budget[0] >= self._max_nodes:
                break
            selected.append(self._node(child, depth + 1, budget))
        node["children"] = selected
        node["children_truncated"] = len(selected) < len(children)
        return node

    def observe(self) -> Iterable[Observation]:
        apps = []
        errors = []
        total_nodes = 0

        for application in self._applications[: self._max_applications]:
            pid = _read_property(application, "processIdentifier")
            name = _read_property(application, "localizedName")
            terminated = _read_property(application, "isTerminated", False)
            if not isinstance(pid, int) or pid <= 0 or terminated:
                continue
            try:
                root = self._ax.AXUIElementCreateApplication(pid)
            except Exception as exc:
                errors.append({"application": str(name or pid)[:120], "error": type(exc).__name__})
                continue

            budget = [0]
            windows, error = self._copy_attribute(root, "AXWindows")
            if error is not None:
                errors.append({"application": str(name or pid)[:120], "error": error})
                continue
            if not isinstance(windows, (list, tuple)):
                windows = []

            window_nodes = []
            for window in windows:
                if budget[0] >= self._max_nodes:
                    break
                window_nodes.append(self._node(window, 0, budget))
            total_nodes += budget[0]
            apps.append({
                "process_id": pid,
                "application_name": str(name)[:240] if isinstance(name, str) else None,
                "windows": window_nodes,
                "window_count": len(windows),
                "windows_truncated": len(window_nodes) < len(windows),
                "nodes_visited": budget[0],
            })

        yield Observation(
            environment_id=self.descriptor.environment_id,
            adapter_name=self.descriptor.adapter_name,
            kind=ObservationKind.STRUCTURED_STATE,
            data={
                "applications": apps,
                "application_count_returned": len(apps),
                "applications_truncated": (
                    len(self._applications) > self._max_applications
                    or len(apps) < len(self._applications[: self._max_applications])
                ),
                "nodes_visited": total_nodes,
                "errors": errors,
                "evidence_source": "macos_axuielement_accessibility",
                "control_values_read": False,
                "ax_value_requested": False,
            },
            source_reference="axui://desktop/applications",
            visible_to_user=None,
        )

    def execute(self, action: ActionRequest) -> ActionExecution:
        return ActionExecution(
            False,
            message="The macOS Accessibility desktop adapter is read-only; no action was attempted.",
        )

    def verify(self, action: ActionRequest, execution: ActionExecution) -> VerificationResult:
        return VerificationResult(False, note="The read-only macOS desktop adapter cannot verify actions.")
