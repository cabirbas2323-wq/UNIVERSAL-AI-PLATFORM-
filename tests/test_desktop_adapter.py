from __future__ import annotations

import unittest

from uair.adapters.desktop import PywinautoDesktopAdapter
from uair.models import ActionRequest, ActionStatus, ObservationKind
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime


class FakeInfo:
    def __init__(self, name, control_type, automation_id="", class_name=""):
        self.name = name
        self.control_type = control_type
        self.automation_id = automation_id
        self.class_name = class_name
        self.process_id = 1234


class FakeControl:
    def __init__(self, info, visible=True, enabled=True):
        self.element_info = info
        self._visible = visible
        self._enabled = enabled

    def is_visible(self):
        return self._visible

    def is_enabled(self):
        return self._enabled


class FakeWindow(FakeControl):
    def __init__(self, title, controls):
        super().__init__(FakeInfo(title, "Window", class_name="FakeWindow"))
        self._controls = controls

    def descendants(self):
        return self._controls


class FakeDesktop:
    def __init__(self, windows):
        self._windows = windows
        self.visible_only = None

    def windows(self, visible_only=False):
        self.visible_only = visible_only
        return self._windows


def build_runtime(adapter, allowed=("desktop.read",)):
    registry = AdapterRegistry()
    registry.register(adapter)
    return EnvironmentRuntime(
        registry=registry,
        policy=PermissionPolicy(allowed_capabilities=frozenset(allowed)),
    )


class DesktopAdapterTests(unittest.TestCase):
    def test_reads_window_and_accessible_control_metadata(self):
        button = FakeControl(FakeInfo("Save", "Button", "saveButton", "Button"))
        edit = FakeControl(FakeInfo("private-user-value", "Edit", "userName", "Edit"))
        window = FakeWindow("Settings", [button, edit])
        desktop = FakeDesktop([window])
        adapter = PywinautoDesktopAdapter(desktop=desktop, environment_id="desktop-test")

        observation = build_runtime(adapter).observe("desktop-test")[0]

        self.assertEqual(observation.kind, ObservationKind.STRUCTURED_STATE)
        self.assertTrue(desktop.visible_only)
        controls = observation.data["windows"][0]["controls"]
        self.assertEqual(controls[0]["accessible_name"], "Save")
        self.assertNotIn("accessible_name", controls[1])
        self.assertEqual(controls[1]["control_type"], "Edit")
        self.assertFalse(observation.data["control_values_read"])

    def test_desktop_adapter_is_read_only(self):
        adapter = PywinautoDesktopAdapter(desktop=FakeDesktop([]))
        result = build_runtime(adapter, allowed=("desktop.read",)).perform(
            ActionRequest(
                environment_id="desktop",
                operation="desktop.click",
                required_capability="desktop.click",
            ),
            approved=True,
        )
        self.assertEqual(result.status, ActionStatus.BLOCKED)

    def test_observation_limits_are_enforced(self):
        controls = [
            FakeControl(FakeInfo(f"Button {index}", "Button"))
            for index in range(4)
        ]
        windows = [FakeWindow(f"Window {index}", controls) for index in range(3)]
        adapter = PywinautoDesktopAdapter(
            desktop=FakeDesktop(windows),
            max_windows=2,
            max_controls_per_window=2,
        )
        observation = build_runtime(adapter).observe("desktop")[0]

        self.assertEqual(observation.data["window_count_returned"], 2)
        self.assertTrue(observation.data["windows_truncated"])
        self.assertTrue(observation.data["windows"][0]["controls_truncated"])
        self.assertEqual(len(observation.data["windows"][0]["controls"]), 2)

    def test_injected_desktop_does_not_require_optional_dependency(self):
        adapter = PywinautoDesktopAdapter(desktop=FakeDesktop([]))
        self.assertEqual(adapter.descriptor.metadata["backend"], "uia")


if __name__ == "__main__":
    unittest.main()
