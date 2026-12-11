import unittest

from uap_environment import ObservationRequest
from uap_environment.coordinates import CoordinateSpace
from uap_playwright import PlaywrightBrowserAdapter


class FakePage:
    url = "https://example.test/private/path?access_token=must-not-leak"

    async def evaluate(self, script, argument):
        self.script = script
        self.argument = argument
        return {
            "viewport": {"width": 1280, "height": 720, "scrollX": 12, "scrollY": 34},
            "devicePixelRatio": 2,
            "origin": "https://example.test",
            "title": "Private dashboard title",
            "readyState": "complete",
            "elements": [
                {
                    "tag": "button",
                    "index": 0,
                    "role": "button",
                    "label": "Save",
                    "bounds": {"x": 100, "y": 200, "width": 80, "height": 32},
                    "enabled": True,
                    "inputType": None,
                },
                {
                    "tag": "input",
                    "index": 1,
                    "role": "textbox",
                    "label": "Email address",
                    "bounds": {"x": 10, "y": 20, "width": 300, "height": 40},
                    "enabled": True,
                    "inputType": "email",
                },
            ],
        }


class PlaywrightBrowserAdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_observation_maps_dom_elements_to_viewport_frame(self):
        page = FakePage()
        adapter = PlaywrightBrowserAdapter(page, environment_id="browser-1")

        observation = await adapter.observe(
            ObservationRequest(environment_id="browser-1", requested_by="user-1")
        )

        self.assertEqual(observation.environment_id, "browser-1")
        self.assertEqual(observation.adapter_id, "playwright-browser")
        self.assertEqual(len(observation.elements), 2)
        self.assertEqual(observation.frames[0].space, CoordinateSpace.VIEWPORT)
        self.assertEqual(observation.frames[0].width, 1280)
        self.assertEqual(observation.elements[0].label, "Save")
        self.assertEqual(observation.elements[0].frame_id, observation.frames[0].frame_id)
        self.assertEqual(observation.elements[0].bounds.x, 100)
        self.assertEqual(observation.elements[1].role, "textbox")
        self.assertEqual(observation.metadata["scroll_y"], 34)
        self.assertEqual(observation.metadata["device_pixel_ratio"], 2)

    async def test_viewport_coordinates_are_not_misrepresented_as_screen_pixels(self):
        adapter = PlaywrightBrowserAdapter(FakePage(), environment_id="browser-1")
        observation = await adapter.observe(
            ObservationRequest(environment_id="browser-1", requested_by="user-1")
        )
        with self.assertRaisesRegex(ValueError, "screen offset is unknown"):
            observation.frames[0].to_screen_point(observation.elements[0].bounds)

    async def test_private_page_title_is_not_collected_by_default(self):
        adapter = PlaywrightBrowserAdapter(FakePage(), environment_id="browser-1")
        observation = await adapter.observe(
            ObservationRequest(environment_id="browser-1", requested_by="user-1")
        )
        self.assertNotIn("page_title", observation.metadata)
        self.assertEqual(observation.metadata["page_origin"], "https://example.test")

    async def test_sensitive_query_parameters_and_paths_are_not_forwarded(self):
        adapter = PlaywrightBrowserAdapter(FakePage(), environment_id="browser-1")
        observation = await adapter.observe(
            ObservationRequest(environment_id="browser-1", requested_by="user-1")
        )
        rendered = repr(observation)
        self.assertNotIn("access_token", rendered)
        self.assertNotIn("must-not-leak", rendered)
        self.assertNotIn("/private/path", rendered)

    async def test_title_can_be_enabled_explicitly(self):
        adapter = PlaywrightBrowserAdapter(
            FakePage(), environment_id="browser-1", include_page_title=True
        )
        observation = await adapter.observe(
            ObservationRequest(environment_id="browser-1", requested_by="user-1")
        )
        self.assertEqual(observation.metadata["page_title"], "Private dashboard title")

    async def test_request_must_target_this_adapter_environment(self):
        adapter = PlaywrightBrowserAdapter(FakePage(), environment_id="browser-1")
        with self.assertRaisesRegex(ValueError, "does not match"):
            await adapter.observe(
                ObservationRequest(environment_id="browser-2", requested_by="user-1")
            )

    async def test_password_fields_are_never_collected(self):
        page = FakePage()

        async def password_field_fixture(script, argument):
            return {
                "viewport": {"width": 800, "height": 600, "scrollX": 0, "scrollY": 0},
                "devicePixelRatio": 1,
                "origin": "https://example.test",
                "title": "Login",
                "readyState": "complete",
                "elements": [
                    {
                        "tag": "input",
                        "index": 0,
                        "role": "textbox",
                        "label": "Password",
                        "bounds": {"x": 0, "y": 0, "width": 200, "height": 32},
                        "enabled": True,
                        "inputType": "password",
                    }
                ],
            }
        page.evaluate = password_field_fixture
        adapter = PlaywrightBrowserAdapter(page, environment_id="browser-1")
        observation = await adapter.observe(
            ObservationRequest(environment_id="browser-1", requested_by="user-1")
        )
        self.assertEqual(len(observation.elements), 0)

    async def test_adapter_declares_read_only_capabilities(self):
        adapter = PlaywrightBrowserAdapter(FakePage(), environment_id="browser-1")
        descriptor = adapter.descriptor
        self.assertIn(CoordinateSpace.VIEWPORT, descriptor.supported_spaces)
        self.assertNotIn("execute", descriptor.capabilities)
        self.assertEqual(descriptor.metadata["access_mode"], "read_only")

    async def test_visual_requests_are_rejected_instead_of_ignored(self):
        adapter = PlaywrightBrowserAdapter(FakePage(), environment_id="browser-1")
        with self.assertRaisesRegex(NotImplementedError, "visual evidence"):
            await adapter.observe(
                ObservationRequest(
                    environment_id="browser-1",
                    requested_by="user-1",
                    include_visual_evidence=True,
                )
            )

    async def test_incremental_event_requests_are_rejected_until_supported(self):
        adapter = PlaywrightBrowserAdapter(FakePage(), environment_id="browser-1")
        with self.assertRaisesRegex(NotImplementedError, "event subscriptions"):
            await adapter.observe(
                ObservationRequest(
                    environment_id="browser-1",
                    requested_by="user-1",
                    since_event_id="event-123",
                )
            )


if __name__ == "__main__":
    unittest.main()
