from __future__ import annotations

import unittest

from uair.adapters.desktop_atspi import LinuxAtSpiDesktopAdapter
from uair.models import ActionRequest, ActionStatus, ObservationKind
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime


class FakeStates:
    def __init__(self, values):
        self.values = set(values)

    def contains(self, value):
        return value in self.values


class FakeAtSpiModule:
    STATE_SHOWING = "showing"
    STATE_VISIBLE = "visible"
    STATE_ENABLED = "enabled"


class FakeAccessible:
    def __init__(self, name, role, children=(), states=("showing", "visible", "enabled")):
        self._name = name
        self._role = role
        self._children = list(children)
        self.childCount = len(self._children)
        self._states = FakeStates(states)

    def getRoleName(self):
        return self._role

    def getName(self):
        return self._name

    def getState(self):
        return self._states

    def getChildAtIndex(self, index):
        return self._children[index]


def build_runtime(adapter):
    registry = AdapterRegistry()
    registry.register(adapter)
    return EnvironmentRuntime(
        registry=registry,
        policy=PermissionPolicy(allowed_capabilities=frozenset({"desktop.read"})),
    )


class LinuxAtSpiDesktopAdapterTests(unittest.TestCase):
    def test_reads_accessible_application_tree_without_text_values(self):
        button = FakeAccessible("Save", "push button")
        secret = FakeAccessible("private text content", "text")
        entry = FakeAccessible("typed secret", "entry")
        window = FakeAccessible("Settings", "frame", [button, secret, entry])
        app = FakeAccessible("Example App", "application", [window])
        adapter = LinuxAtSpiDesktopAdapter(
            desktop_root=FakeAccessible("", "desktop", [app]),
            pyatspi_module=FakeAtSpiModule,
        )

        observation = build_runtime(adapter).observe("linux-desktop")[0]
        application = observation.data["applications"][0]
        window_data = application["children"][0]
        controls = window_data["children"]

        self.assertEqual(observation.kind, ObservationKind.STRUCTURED_STATE)
        self.assertEqual(application["name"], "Example App")
        self.assertEqual(window_data["name"], "Settings")
        self.assertEqual(controls[0]["name"], "Save")
        self.assertNotIn("name", controls[1])
        self.assertNotIn("name", controls[2])
        self.assertFalse(observation.data["control_values_read"])

    def test_tree_node_limit_is_enforced(self):
        leaf = FakeAccessible("Button", "push button")
        parent = FakeAccessible("Dialog", "dialog", [leaf])
        app = FakeAccessible("Application", "application", [parent])
        adapter = LinuxAtSpiDesktopAdapter(
            desktop_root=FakeAccessible("", "desktop", [app]),
            pyatspi_module=FakeAtSpiModule,
            max_nodes=2,
            max_depth=3,
        )
        observation = build_runtime(adapter).observe("linux-desktop")[0]
        self.assertLessEqual(observation.data["nodes_visited"], 2)

    def test_actions_are_never_executed(self):
        adapter = LinuxAtSpiDesktopAdapter(
            desktop_root=FakeAccessible("", "desktop"),
            pyatspi_module=FakeAtSpiModule,
        )
        result = build_runtime(adapter).perform(
            ActionRequest("linux-desktop", "desktop.click", "desktop.click"),
            approved=True,
        )
        self.assertEqual(result.status, ActionStatus.BLOCKED)

    def test_invalid_limits_are_rejected(self):
        with self.assertRaises(ValueError):
            LinuxAtSpiDesktopAdapter(
                desktop_root=FakeAccessible("", "desktop"),
                pyatspi_module=FakeAtSpiModule,
                max_nodes=0,
            )


if __name__ == "__main__":
    unittest.main()
