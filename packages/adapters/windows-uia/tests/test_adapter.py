import os
import unittest

from uap_environment import ObservationRequest, Point2D
from uap_windows_uia import WindowsUIAAdapter, WindowsUIAUnavailableError


class FakeRect:
    def __init__(self, left, top, right, bottom):
        self.left = left
        self.top = top
        self.right = right
        self.bottom = bottom


class FakeElementInfo:
    def __init__(
        self,
        *,
        name="",
        control_type="Pane",
        rectangle=None,
        visible=True,
        enabled=True,
    ):
        self.name = name
        self.control_type = control_type
        self.rectangle = rectangle or FakeRect(0, 0, 10, 10)
        self.is_visible = visible
        self.is_enabled = enabled


class FakeWrapper:
    def __init__(self, info, children=()):
        self.element_info = info
        self._children = list(children)

    def descendants(self):
        return list(self._children)


class FakeDesktop:
    def __init__(self, windows):
        self._windows = list(windows)

    def windows(self):
        return list(self._windows)


class WindowsUIAAdapterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        child = FakeWrapper(
            FakeElementInfo(
                name="Private account name",
                control_type="Button",
                rectangle=FakeRect(-90, 20, 10, 50),
                visible=True,
                enabled=False,
            )
        )
        window = FakeWrapper(
            FakeElementInfo(
                name="Private document title",
                control_type="Window",
                rectangle=FakeRect(-100, 0, 900, 700),
            ),
            children=(child,),
        )
        self.desktop = FakeDesktop((window,))
        self.geometry = lambda: (-100, 0, 2000, 1080)

    def make_adapter(self, **kwargs):
        return WindowsUIAAdapter(
            desktop_factory=lambda: self.desktop,
            screen_geometry_provider=self.geometry,
            **kwargs,
        )

    async def test_observes_windows_and_controls_without_exposing_labels(self):
        adapter = self.make_adapter()
        observation = await adapter.observe(
            ObservationRequest(environment_id="windows.local", requested_by="test-user")
        )

        self.assertEqual(observation.adapter_id, "windows.uia")
        self.assertEqual(len(observation.frames), 1)
        self.assertEqual(observation.frames[0].screen_offset_x, -100.0)
        self.assertEqual(len(observation.elements), 2)
        self.assertEqual(observation.elements[0].role, "Window")
        self.assertEqual(observation.elements[1].role, "Button")
        self.assertIsNone(observation.elements[0].label)
        self.assertIsNone(observation.elements[1].label)
        self.assertFalse(observation.elements[1].enabled)
        self.assertFalse(observation.metadata["labels_included"])

    async def test_virtual_screen_rectangles_convert_without_guessing_offsets(self):
        observation = await self.make_adapter().observe(
            ObservationRequest(environment_id="windows.local", requested_by="test-user")
        )
        child = observation.elements[1]
        self.assertEqual(child.bounds.x, 10.0)
        self.assertEqual(child.bounds.y, 20.0)
        screen_point = observation.frames[0].to_screen_point(
            Point2D(child.bounds.x, child.bounds.y)
        )
        self.assertEqual(screen_point.x, -90.0)
        self.assertEqual(screen_point.y, 20.0)

    async def test_labels_are_only_included_when_explicitly_enabled(self):
        observation = await self.make_adapter(include_labels=True).observe(
            ObservationRequest(environment_id="windows.local", requested_by="test-user")
        )
        self.assertEqual(observation.elements[0].label, "Private document title")
        self.assertEqual(observation.elements[1].label, "Private account name")

    async def test_element_limit_is_enforced_and_reported(self):
        observation = await self.make_adapter(max_elements=1).observe(
            ObservationRequest(environment_id="windows.local", requested_by="test-user")
        )
        self.assertEqual(len(observation.elements), 1)
        self.assertTrue(observation.metadata["truncated"])

    def test_invalid_element_limit_is_rejected(self):
        with self.assertRaises(ValueError):
            self.make_adapter(max_elements=0)

    def test_real_uia_backend_requires_windows(self):
        if os.name == "nt":
            self.skipTest("The Windows host provides the native UIA backend.")
        adapter = WindowsUIAAdapter()
        with self.assertRaises(WindowsUIAUnavailableError):
            adapter._desktop_factory()


if __name__ == "__main__":
    unittest.main()
