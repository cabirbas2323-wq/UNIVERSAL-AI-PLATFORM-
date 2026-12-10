from __future__ import annotations

import unittest

from uair.adapters.desktop_macos import MacOSAccessibilityDesktopAdapter
from uair.models import ActionRequest, ActionStatus, ObservationKind
from uair.policy import PermissionPolicy
from uair.registry import AdapterRegistry
from uair.runtime import EnvironmentRuntime


class FakeApplication:
    def __init__(self, pid, name, terminated=False):
        self._pid = pid
        self._name = name
        self._terminated = terminated

    def processIdentifier(self):
        return self._pid

    def localizedName(self):
        return self._name

    def isTerminated(self):
        return self._terminated


class FakeAXAPI:
    kAXErrorSuccess = 0

    def __init__(self, tree, trusted=True):
        self.tree = tree
        self.trusted = trusted
        self.requested_attributes = []

    def AXIsProcessTrusted(self):
        return self.trusted

    def AXUIElementCreateApplication(self, pid):
        return self.tree[pid]

    def AXUIElementCopyAttributeValue(self, element, attribute, _):
        self.requested_attributes.append(attribute)
        if attribute not in element:
            return (1, None)
        return (0, element[attribute])


def build_runtime(adapter):
    registry = AdapterRegistry()
    registry.register(adapter)
    return EnvironmentRuntime(
        registry=registry,
        policy=PermissionPolicy(allowed_capabilities=frozenset({"desktop.read"})),
    )


class MacOSAccessibilityDesktopAdapterTests(unittest.TestCase):
    def test_reads_ax_application_tree_without_requesting_value(self):
        tree = {
            42: {"AXWindows": [{
                "AXRole": "AXWindow",
                "AXTitle": "Settings",
                "AXChildren": [{
                    "AXRole": "AXButton",
                    "AXTitle": "Save",
                    "AXEnabled": True,
                    "AXFocused": False,
                }, {
                    "AXRole": "AXTextField",
                    "AXTitle": "private typed text",
                    "AXValue": "secret",
                }],
            }]}
        }
        api = FakeAXAPI(tree)
        adapter = MacOSAccessibilityDesktopAdapter(
            ax_api=api,
            applications=[FakeApplication(42, "Test App")],
        )

        observation = build_runtime(adapter).observe("macos-desktop")[0]
        app = observation.data["applications"][0]
        controls = app["windows"][0]["children"]

        self.assertEqual(observation.kind, ObservationKind.STRUCTURED_STATE)
        self.assertEqual(app["application_name"], "Test App")
        self.assertEqual(app["windows"][0]["title"], "Settings")
        self.assertEqual(controls[0]["title"], "Save")
        self.assertNotIn("title", controls[1])
        self.assertNotIn("AXValue", api.requested_attributes)
        self.assertFalse(observation.data["ax_value_requested"])

    def test_refuses_when_accessibility_permission_is_not_granted(self):
        with self.assertRaises(PermissionError):
            MacOSAccessibilityDesktopAdapter(
                ax_api=FakeAXAPI({}, trusted=False),
                applications=[],
            )

    def test_application_and_node_limits_are_enforced(self):
        tree = {
            42: {"AXWindows": [
                {"AXRole": "AXWindow", "AXChildren": [
                    {"AXRole": "AXButton", "AXTitle": "One"},
                    {"AXRole": "AXButton", "AXTitle": "Two"},
                ]}
            ]},
            43: {"AXWindows": [{"AXRole": "AXWindow", "AXTitle": "Second"}]},
        }
        api = FakeAXAPI(tree)
        adapter = MacOSAccessibilityDesktopAdapter(
            ax_api=api,
            applications=[FakeApplication(42, "First"), FakeApplication(43, "Second")],
            max_applications=1,
            max_nodes_per_application=2,
        )
        observation = build_runtime(adapter).observe("macos-desktop")[0]

        self.assertEqual(observation.data["application_count_returned"], 1)
        self.assertTrue(observation.data["applications_truncated"])
        self.assertLessEqual(observation.data["nodes_visited"], 2)

    def test_actions_are_never_executed(self):
        adapter = MacOSAccessibilityDesktopAdapter(
            ax_api=FakeAXAPI({}, trusted=True),
            applications=[],
        )
        result = build_runtime(adapter).perform(
            ActionRequest("macos-desktop", "desktop.click", "desktop.click"),
            approved=True,
        )
        self.assertEqual(result.status, ActionStatus.BLOCKED)


if __name__ == "__main__":
    unittest.main()
